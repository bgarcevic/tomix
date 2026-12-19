import { useEffect, useRef, useState } from 'react';
import { DeploymentTargetFields } from './DeploymentTargetFields';
import { deploymentError, errorMessage, WorkspaceProgress } from './DeploymentFeedback';
import { Modal } from './Inspector';
import { ParameterOverrides, useParameterOverrides } from './ParameterOverrides';
import type { DataTarget, LiveSession } from './session';

interface DeployChange {
    action: string;
    objectType: string;
    path: string;
    oldValue?: unknown;
    newValue?: unknown;
}
interface DeployPreview extends DataTarget {
    previewId: string;
    createsDatabase?: boolean;
    diffError?: string;
    parameterOverrides?: Record<string, string>;
    diff?: {
        hasChanges: boolean;
        summary: { added: number; modified: number; removed: number };
        changes: DeployChange[];
    };
    warning?: string;
}

function discardPreview(session: LiveSession, previewId?: string) {
    if (previewId) void session.call('deploy.discard', { previewId }).catch(() => {
        // The host also releases the snapshot when this connection closes or a new preview replaces it.
    });
}

function ChangeRow({ change }: { change: DeployChange }) {
    const [expanded, setExpanded] = useState(false);
    const label = <><span className="deploy-change-action">{change.action}</span> {change.objectType} · {change.path}</>;
    if (change.oldValue === undefined && change.newValue === undefined) return <li>{label}</li>;
    const format = (value: unknown) => value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    return <li><details onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>{label}</summary>
        {expanded && <dl className="deploy-values">
            <dt>Before</dt><dd><code>{format(change.oldValue)}</code></dd>
            <dt>After</dt><dd><code>{format(change.newValue)}</code></dd>
        </dl>}
    </details></li>;
}

function DeploymentChanges({ preview }: { preview: DeployPreview }) {
    const [limit, setLimit] = useState(25);
    const { diff } = preview;
    if (preview.createsDatabase)
        return <p>Deployment will create <strong>{preview.database}</strong> with the full saved model.</p>;
    if (!diff)
        return <p className="deploy-consequences">Tomix could not compare the destination. {preview.diffError}
            {' '}Deploying will write the saved model to the destination shown above.</p>;
    return <>
        <p>The destination keeps its connections and security roles, including members. Retained query tables keep
            their partitions. Shared expressions keep their destination values unless a parameter override applies.</p>
        {diff.hasChanges ? <section className="deployment-changes" aria-label="Deployment changes">
            <p><strong>{diff.summary.added} added · {diff.summary.modified} modified · {diff.summary.removed} removed</strong></p>
            <ul>{diff.changes.slice(0, limit).map((change, index) => <ChangeRow key={index} change={change} />)}</ul>
            {limit < diff.changes.length &&
                <button type="button" onClick={() => setLimit(count => count + 25)}>Show more changes</button>}
        </section> : <p>No model differences found.</p>}
    </>;
}

export function DeploymentDialog({ session, source, capabilities, pending, current, disabled, close, onNotice, onWarning }: {
    session: LiveSession; source: string; capabilities: string[]; pending: boolean; current: boolean; disabled: boolean;
    close(): void; onNotice(message: string): void; onWarning(message: string): void;
}) {
    const [server, setServer] = useState('');
    const [database, setDatabase] = useState('');
    const [preview, setPreview] = useState<DeployPreview>();
    const [error, setError] = useState('');
    const [progress, setProgress] = useState<{ started: number; message: string; applying: boolean }>();
    const request = useRef<AbortController | 'applying' | null>(null);
    const receipt = useRef<string | undefined>(undefined);
    const parameters = useParameterOverrides(session, source, 'deployment');
    const canOverride = capabilities.includes('deploy.parameters');
    const locked = !current || disabled || !!progress;
    const target = { server: server.trim(), database: database.trim() };

    function releaseReview() {
        discardPreview(session, receipt.current);
        receipt.current = undefined;
    }

    useEffect(() => {
        if (!current && request.current !== 'applying') {
            setPreview(undefined);
            setProgress(undefined);
        }
        return () => {
            if (request.current instanceof AbortController) request.current.abort();
            releaseReview();
        };
    }, [session, current]);

    function dismiss() {
        if (request.current === 'applying') return;
        if (request.current) request.current.abort();
        close();
    }
    function onProgress(message: string) {
        setProgress(previous => previous && { ...previous, message });
    }

    async function readPreview() {
        if (locked || parameters.loading || request.current || !target.server || !target.database) return;
        const controller = new AbortController();
        request.current = controller;
        setProgress({ started: Date.now(), message: 'Comparing the saved model with the destination…', applying: false });
        setError('');
        try {
            const selection = canOverride && parameters.review ? { parameterOverrides: parameters.review.values } : {};
            const result = await session.call<DeployPreview>('deploy.preview', { ...target, ...selection },
                { signal: controller.signal, waitForCancelReply: true, onProgress });
            if (controller.signal.aborted) {
                discardPreview(session, result?.previewId);
                return;
            }
            if (!result?.previewId || !result.server || !result.database) {
                discardPreview(session, result?.previewId);
                throw new Error('The session did not return a deployment preview. Preview the destination again.');
            }
            receipt.current = result.previewId;
            setPreview(result);
        } catch (reason) {
            if (!controller.signal.aborted) setError(errorMessage(reason));
        } finally {
            request.current = null;
            if (!controller.signal.aborted) setProgress(undefined);
        }
    }

    async function apply() {
        if (locked || request.current || !preview) return;
        request.current = 'applying';
        receipt.current = undefined; // Apply consumes the receipt.
        setError('');
        setProgress({ started: Date.now(), message: 'Deploying the saved model…', applying: true });
        try {
            const result = await session.call<DataTarget & { warning?: string }>('deploy.apply',
                { server: preview.server, database: preview.database, previewId: preview.previewId }, { onProgress });
            onWarning(result.warning ? `Deployed to ${result.database} with a warning. ${result.warning}` : '');
            onNotice(`Deployed the saved model to ${result.database} on ${result.server}.`);
            close();
        } catch (reason) {
            setPreview(undefined);
            setError(deploymentError(reason));
        } finally {
            request.current = null;
            setProgress(undefined);
        }
    }

    return <Modal title="Deploy model" close={dismiss}>
        <div className="workspace-mode">
            <dl className="refresh-target">
                <dt>Saved primary</dt><dd>{source}</dd>
                {preview && <><dt>Destination server</dt><dd>{preview.server}</dd>
                    <dt>Destination database</dt><dd>{preview.database}</dd></>}
            </dl>
            {pending && <p className="deploy-consequences">Deployment uses the model saved on disk. Save your pending edits to include them.</p>}
            {preview ? <>
                <DeploymentChanges preview={preview} />
                {preview.parameterOverrides && Object.keys(preview.parameterOverrides).length > 0 &&
                    <section className="deploy-parameter-review" aria-label="Deployment parameter overrides">
                        <h3>Parameter overrides</h3>
                        <dl className="deploy-values">{Object.entries(preview.parameterOverrides).map(([name, value]) => (
                            <div key={name}><dt>{name}</dt><dd>{value === '' ? <em>Empty text</em> : <code>{value}</code>}</dd></div>
                        ))}</dl>
                    </section>}
                {preview.warning && <p className="deploy-consequences">{preview.warning}</p>}
            </> : <form id="deploy-preview-form" onSubmit={event => { event.preventDefault(); void readPreview(); }}>
                <DeploymentTargetFields session={session} capabilities={capabilities} server={server} database={database}
                    databaseLabel="Destination database" disabled={locked}
                    onServerChange={value => {
                        if (value.trim() !== target.server) {
                            parameters.clear();
                            setDatabase('');
                        }
                        setServer(value);
                        setError('');
                    }}
                    onDatabaseChange={value => {
                        if (value.trim() !== target.database) parameters.clear();
                        setDatabase(value);
                        setError('');
                    }} />
                {canOverride && target.server && target.database && <ParameterOverrides
                    key={JSON.stringify([source, target.server, target.database])}
                    editor={parameters} target={target} disabled={locked} />}
            </form>}
            {progress && <WorkspaceProgress started={progress.started} target={preview ?? target} message={progress.message} />}
            {error && <p className="banner error" role="alert">{error}</p>}
            {!current && <p role="status">The model connection changed. Close this dialog and reopen Deploy for the current model.</p>}
            <div className="dialog-actions">
                {preview && <button className="deploy-other" disabled={!!progress}
                    onClick={() => { releaseReview(); setPreview(undefined); setError(''); }}>Back</button>}
                <button disabled={progress?.applying} onClick={dismiss}>Cancel</button>
                {preview
                    ? <button className="primary" disabled={locked} onClick={() => void apply()}>
                        {progress?.applying ? 'Deploying…' : 'Deploy'}</button>
                    : <button className="primary" type="submit" form="deploy-preview-form"
                        disabled={locked || parameters.loading || !target.server || !target.database}>
                        {progress ? 'Comparing…' : 'Preview deployment'}</button>}
            </div>
        </div>
    </Modal>;
}
