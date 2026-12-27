import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link2 } from 'lucide-react';
import { Modal } from './Inspector';
import { ParameterOverrides, useParameterOverrides } from './ParameterOverrides';
import { DeploymentTargetFields } from './DeploymentTargetFields';
import { DeployConsequences, deploymentError, errorMessage, WorkspaceProgress } from './DeploymentFeedback';
import type { DataTarget, LiveSession, Status } from './session';
import './workspace-mode.css';

// Older session hosts may leave a connection probe pending indefinitely.
const configureTimeoutMs = 105_000;
const statusTimeoutMs = 10_000;
type Attempt = {
    session: LiveSession;
    controller: AbortController;
    before?: DataTarget;
    target?: DataTarget;
    started: number;
    deploy: boolean;
};

function reachedTarget(target?: DataTarget, current?: DataTarget) {
    if (!target || !current) return !target && !current;
    if (target.database.toLowerCase() !== current.database.toLowerCase()) return false;
    if (target.server === current.server) return true;
    if (target.server.includes('://')) return false;
    // The host unescapes a pasted workspace name before adding the Power BI endpoint prefix.
    const workspace = target.server.replace(/(?:%[0-9a-f]{2})+/gi, encoded => {
        try { return decodeURIComponent(encoded); } catch { return encoded; }
    });
    return `powerbi://api.powerbi.com/v1.0/myorg/${workspace}` === current.server;
}

export function WorkspaceMode({ session, status, disabled, pending, capabilities, onMirror, onNotice, onWarning, onBusyChange }: {
    session: LiveSession;
    status: Status;
    disabled: boolean;
    pending: boolean;
    capabilities: string[];
    onMirror(target?: DataTarget): void;
    onNotice(message: string): void;
    onWarning(message: string): void;
    onBusyChange(working: boolean): void;
}) {
    const [open, setOpen] = useState(false);
    const [server, setServer] = useState('');
    const [database, setDatabase] = useState('');
    const [overwrite, setOverwrite] = useState(false);
    const [phase, setPhase] = useState<'idle' | 'configure' | 'deploy' | 'status' | 'unknown'>('idle');
    const [canCancelCheck, setCanCancelCheck] = useState(false);
    const [stage, setStage] = useState('');
    const [info, setInfo] = useState('');
    const configuration = useRef<Attempt | undefined>(undefined);
    const statusCheck = useRef<AbortController | undefined>(undefined);
    const working = phase !== 'idle';
    useEffect(() => {
        onBusyChange(working);
        return () => onBusyChange(false);
    }, [working, onBusyChange]);
    const [error, setError] = useState('');
    const mirror = status.workspace;
    const canDeploy = capabilities.includes('workspace.deploy');
    const canOverride = canDeploy && capabilities.includes('workspace.parameters');
    const parameters = useParameterOverrides(session, status.model, 'mirror');
    useEffect(() => () => {
        if (configuration.current?.session === session) {
            const attempt = configuration.current;
            configuration.current = undefined;
            attempt.controller.abort();
            statusCheck.current?.abort();
        }
    }, [session]);

    // A changed target published by the host can arrive before the configure reply.
    useEffect(() => {
        const attempt = configuration.current;
        if (attempt?.session === session && !attempt.deploy && !reachedTarget(attempt.target, attempt.before) &&
            reachedTarget(attempt.target, mirror)) finish(attempt, mirror);
    }, [session, mirror]);

    function show() {
        if (!configuration.current) {
            parameters.clear();
            setServer(mirror?.server || '');
            setDatabase(mirror?.database || '');
            setOverwrite(false);
            setError('');
            setInfo('');
        }
        setOpen(true);
    }
    function close() {
        if (phase === 'deploy' || (phase === 'configure' && !canCancelCheck)) return;
        configuration.current?.controller.abort();
        parameters.clear();
        setOpen(false);
    }

    function changeServer(value: string) {
        parameters.clear();
        setServer(value);
        setDatabase('');
        setOverwrite(false);
        setError('');
        setInfo('');
    }
    function changeDatabase(value: string) {
        if (value.trim() !== database.trim()) parameters.clear();
        setDatabase(value);
        setOverwrite(false);
        setError('');
        setInfo('');
    }
    function finish(attempt: Attempt, target?: DataTarget, deployed = false, warning?: string) {
        if (configuration.current !== attempt) return;
        configuration.current = undefined;
        statusCheck.current?.abort();
        attempt.controller.abort();
        setOpen(false);
        setPhase('idle');
        onMirror(target);
        onWarning(target && warning ? `Deployed to ${target.database} with a warning. ${warning}` : '');
        onNotice(target ? deployed ? `Workspace mode enabled. Deployed the saved primary to ${target.database}.`
            : `Workspace mode enabled for ${target.database}.` : 'Workspace mode disabled.');
    }

    // Requests on this connection run in order. A status read after cancellation sees any
    // settings that were already saved even if the configure reply was lost.
    async function checkStatus(attempt: Attempt) {
        if (statusCheck.current || configuration.current !== attempt) return;
        const check = new AbortController();
        statusCheck.current = check;
        setPhase('status');
        setStage('Checking the current mirror…');
        const timer = window.setTimeout(() => check.abort(), statusTimeoutMs);
        try {
            const current = await session.call<Status>('session.status', {}, { signal: check.signal });
            if (configuration.current !== attempt) return;
            if (!attempt.deploy && !reachedTarget(attempt.target, attempt.before) && reachedTarget(attempt.target, current.workspace)) {
                finish(attempt, current.workspace);
                return;
            }
            const active = current.workspace;
            onMirror(active);
            setInfo(active ? `${active.database} on ${active.server} is the current mirror.` : 'Workspace mode is off.');
            setPhase('idle');
            configuration.current = undefined;
        } catch {
            if (configuration.current !== attempt) return;
            setPhase('unknown');
            setInfo('The session has not confirmed the current mirror. Check its status before trying again.');
        } finally {
            window.clearTimeout(timer);
            if (statusCheck.current === check) statusCheck.current = undefined;
        }
    }

    async function configure(enabled: boolean) {
        if (configuration.current || disabled || (enabled && parameters.loading)) return;
        const controller = new AbortController();
        const target = enabled ? { server: server.trim(), database: database.trim() } : undefined;
        const deploy = enabled && canDeploy;
        const attempt = { controller, session, before: mirror, target, started: Date.now(), deploy };
        configuration.current = attempt;
        setPhase('configure');
        setCanCancelCheck(!deploy);
        setStage(enabled ? 'Connecting to the workspace mirror…' : 'Disabling workspace mode…');
        setError('');
        setInfo('');
        // The current host bounds its probe. An accepted XMLA deployment can take much longer.
        const timer = deploy ? undefined : window.setTimeout(() => controller.abort('timeout'), configureTimeoutMs);
        try {
            const result = await session.call<{ workspace?: DataTarget; deployed?: boolean; warning?: string }>('workspace.configure',
                target ? { enabled, ...target, overwrite: deploy || overwrite,
                    ...(deploy ? { deploy: true, expectedWorkspace: mirror ?? null, ...(canOverride && parameters.mirrorUpdate) } : {}) } : { enabled },
                {
                    signal: controller.signal,
                    onProgress: (message, _, stage) => {
                        if (configuration.current !== attempt || controller.signal.aborted) return;
                        setStage(message);
                        if (deploy) {
                            if (stage === 'deploying') setPhase('deploy');
                            else setCanCancelCheck(true);
                        }
                    },
                });
            if (deploy && (!result.deployed || !result.workspace)) {
                setError('The session did not confirm deployment. Check the mirror before deploying again.');
                await checkStatus(attempt);
            } else finish(attempt, result.workspace ?? undefined, result.deployed, result.warning);
        } catch (reason) {
            if (configuration.current !== attempt) return;
            if (controller.signal.aborted) {
                if (controller.signal.reason === 'timeout') setError('The workspace connection check timed out.');
                else if (deploy) setError('Setup was interrupted. Check the destination before deploying again.');
                else setInfo('Connection check canceled.');
                await checkStatus(attempt);
            } else {
                setError(deploy ? deploymentError(reason) : errorMessage(reason, enabled));
                configuration.current = undefined;
                setPhase('idle');
            }
        } finally {
            window.clearTimeout(timer);
        }
    }

    const dialog = open && (
        <Modal title="Workspace mode" close={close}>
            <div className="workspace-mode">
                <p>{canDeploy ? 'Enabling workspace mode deploys the saved primary to the selected mirror. Future saves sync to this mirror, and DAX queries run against it.'
                    : 'This session host configures the mirror for the next Save & sync. Queries run against the saved mirror.'}
                    {' '}This model becomes the active Tomix connection.</p>
                <div className="workspace-source">
                    <strong>{canDeploy ? 'Saved primary' : 'Local model'}</strong>
                    <span>{status.model}</span>
                    {mirror && <><strong>Current mirror</strong><span>{mirror.database} on {mirror.server}</span></>}
                </div>
                <form onSubmit={event => {
                    event.preventDefault();
                    if (phase === 'unknown' && configuration.current) void checkStatus(configuration.current);
                    else if (!working) void configure(true);
                }}>
                    <DeploymentTargetFields session={session} capabilities={capabilities} server={server} database={database}
                        databaseLabel="Mirror database" disabled={working} onServerChange={changeServer} onDatabaseChange={changeDatabase} />
                    {canOverride && server.trim() && database.trim() && <ParameterOverrides
                        key={JSON.stringify([status.model, server.trim(), database.trim()])}
                        editor={parameters} target={{ server: server.trim(), database: database.trim() }} disabled={working} />}
                    {canDeploy ? <DeployConsequences pending={pending} /> : <label className="workspace-confirm">
                        <input type="checkbox" checked={overwrite} disabled={working}
                            onChange={event => setOverwrite(event.target.checked)} />
                        <span>Allow saves to replace an existing mirror database.</span>
                    </label>}
                    {(phase === 'configure' || phase === 'deploy' || phase === 'status') && configuration.current &&
                        <WorkspaceProgress started={configuration.current.started} target={configuration.current.target} message={stage} />}
                    {error && <p role="alert" className="banner error">{error}</p>}
                    {error && parameters.mirrorUpdate && <button type="button" disabled={working || parameters.loading}
                        onClick={() => { setError(''); void parameters.load({ server: server.trim(), database: database.trim() }); }}>
                        Reload saved parameter values
                    </button>}
                    {info && <p role="status" className="workspace-feedback">{info}</p>}
                    <div className="dialog-actions">
                        {mirror && <button type="button" disabled={working} onClick={() => void configure(false)}>
                            Disable mirroring
                        </button>}
                        {phase === 'configure' && canCancelCheck
                            ? <button type="button" onClick={() => configuration.current?.controller.abort()}>Cancel check</button>
                            : <button type="button" disabled={phase === 'configure' || phase === 'deploy'} onClick={close}>Cancel</button>}
                        <button className="primary" disabled={disabled || (phase !== 'unknown' && (working || parameters.loading || !server.trim() || !database.trim()))}>
                            {phase === 'unknown' ? 'Check mirror status' : phase === 'status' ? 'Checking status…'
                                : phase === 'deploy' ? 'Deploying…'
                                : phase === 'configure' ? (configuration.current?.target ? 'Checking connection…' : 'Disabling…')
                                : canDeploy ? (mirror ? 'Update and deploy' : 'Enable and deploy')
                                : mirror ? 'Update mirror' : 'Enable workspace mode'}
                        </button>
                    </div>
                </form>
            </div>
        </Modal>
    );

    return (
        <>
            <button className="workspace-toggle" onClick={show} disabled={disabled} title={mirror ? `Workspace mode · ${mirror.database}` : 'Workspace mode'}
                aria-label={mirror ? `Workspace mode · ${mirror.database}` : 'Workspace mode'} data-active={!!mirror}>
                <Link2 size={14} /><span>{mirror ? `Workspace mode · ${mirror.database}` : 'Workspace mode'}</span>
            </button>
            {dialog && createPortal(dialog, document.body)}
        </>
    );
}
