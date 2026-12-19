import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Upload } from 'lucide-react';
import { Modal } from './Inspector';
import { DeployConsequences, deploymentError, WorkspaceProgress } from './DeploymentFeedback';
import { DeploymentDialog } from './DeploymentDialog';
import type { DataTarget, LiveSession, Status } from './session';

export function DeployModel({ session, status, disabled, pending, capabilities, onNotice, onWarning }: {
    session: LiveSession | null; status?: Status; disabled: boolean; pending: boolean; capabilities: string[]; onNotice(message: string): void;
    onWarning(message: string): void;
}) {
    const [review, setReview] = useState<{ source: string; target: DataTarget; session: LiveSession }>();
    const [destination, setDestination] = useState<{ source: string; session: LiveSession }>();
    const supportsDirect = capabilities.includes('deploy.preview') && capabilities.includes('deploy.apply');
    const supportsMirror = !!status?.workspace && capabilities.includes('workspace.deploy');
    const [started, setStarted] = useState<number>();
    const [stage, setStage] = useState('');
    const [error, setError] = useState('');
    const running = useRef(false);
    const current = review && session === review.session && status?.model === review.source &&
        review.target.server === status.workspace?.server && review.target.database === status.workspace?.database;

    function show() {
        if (!session || !status?.canReload || disabled || running.current) return;
        setError('');
        if (supportsMirror && status.workspace) setReview({ source: status.model, target: status.workspace, session });
        else if (supportsDirect) setDestination({ source: status.model, session });
    }

    async function deploy() {
        if (!current || disabled || running.current) return;
        running.current = true;
        setStarted(Date.now());
        setStage('Deploying the saved primary to the mirror…');
        setError('');
        try {
            const result = await review.session.call<DataTarget & { warning?: string }>('workspace.deploy',
                { expectedWorkspace: review.target }, { onProgress: message => setStage(message) });
            setReview(undefined);
            onWarning(result.warning ? `Deployed to ${result.database} with a warning. ${result.warning}` : '');
            onNotice(`Deployed the saved primary to ${result.database} on ${result.server}.`);
        } catch (reason) {
            setError(deploymentError(reason));
        } finally {
            running.current = false;
            setStarted(undefined);
        }
    }

    function close() {
        if (!running.current) setReview(undefined);
    }
    return <>
        <button role="menuitem" disabled={!session || !status?.canReload || !(supportsMirror || supportsDirect) || disabled || started !== undefined}
            title={!status?.canReload ? 'Open a local model to deploy its saved definition.'
                : supportsMirror ? 'Deploy the saved primary to its workspace mirror'
                : supportsDirect ? 'Deploy the saved model to a workspace or XMLA server'
                : 'Reopen this model with the updated Tomix session host to deploy it directly.'}
            aria-label="Deploy…" onClick={show}>
            <Upload size={15} /><span>Deploy…</span>
        </button>
        {review && createPortal(<Modal title="Deploy to workspace mirror?" close={close}>
            <dl className="refresh-target">
                <dt>Saved primary</dt><dd>{review.source}</dd>
                <dt>Mirror server</dt><dd>{review.target.server}</dd>
                <dt>Mirror database</dt><dd>{review.target.database}</dd>
            </dl>
            <DeployConsequences pending={pending} />
            {capabilities.includes('workspace.parameters') && <p>Any saved parameter overrides apply to this mirror.</p>}
            {started !== undefined && <WorkspaceProgress started={started} target={review.target} message={stage} />}
            {error && <p className="banner error" role="alert">{error}</p>}
            {!current && started === undefined && <p role="status">The connection changed. Close this dialog and review the current mirror.</p>}
            <div className="dialog-actions">
                {supportsDirect && <button className="deploy-other" disabled={!current || disabled || started !== undefined}
                    onClick={() => {
                        setDestination({ source: review.source, session: review.session });
                        setReview(undefined);
                    }}>Choose another destination…</button>}
                <button disabled={started !== undefined} onClick={close}>Cancel</button>
                <button className="primary" disabled={!current || disabled || started !== undefined}
                    onClick={() => void deploy()}>{started !== undefined ? 'Deploying…' : 'Deploy'}</button>
            </div>
        </Modal>, document.body)}
        {destination && createPortal(<DeploymentDialog session={destination.session} source={destination.source}
            capabilities={capabilities} pending={pending}
            current={destination.session === session && destination.source === status?.model}
            disabled={disabled || !supportsDirect} onNotice={onNotice} onWarning={onWarning}
            close={() => setDestination(undefined)} />, document.body)}
    </>;
}
