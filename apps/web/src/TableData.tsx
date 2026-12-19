import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Database, Table2 } from 'lucide-react';
import { RefreshButton, sameTarget, type DataRefresh } from './DataRefresh';
import { ResultGrid } from './QueryResults';
import { previewLimit, previewQuery, type PreviewColumn } from './daxQueries';
import { Modal } from './Inspector';
import type { LiveSession, QueryGrid, Status } from './session';
import './table-data.css';

function tableOperation(table: string, refresh: DataRefresh, status?: Status) {
    const operation = refresh.operation;
    return operation && sameTarget(operation.target, status?.dataTarget) &&
        (operation.scope.kind === 'model' || operation.scope.table === table) ? operation : undefined;
}

export function canPreviewTable(table: string, session: LiveSession | null, status: Status | undefined,
    capabilities: string[], disabled: boolean, refresh: DataRefresh) {
    return !!session && !disabled && !status?.sourceUnavailable && capabilities.includes('query.run') &&
        (!!status?.dataTarget || !!status?.workspace || status?.canReload === false) &&
        tableOperation(table, refresh, status)?.state !== 'running';
}

export function TableData({ table, column, session, status, capabilities, disabled, refresh, closePreview, openQuery }: {
    table: string;
    column?: PreviewColumn;
    session: LiveSession | null;
    status?: Status;
    capabilities: string[];
    disabled: boolean;
    refresh: DataRefresh;
    closePreview?(): void;
    openQuery?(): void;
}) {
    const [grid, setGrid] = useState<QueryGrid>();
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const previewRequest = useRef<AbortController | undefined>(undefined);
    const target = status?.dataTarget;
    const remote = !!target || !!status?.workspace || status?.canReload === false;
    const canPreview = canPreviewTable(table, session, status, capabilities, disabled, refresh);
    const targetLabel = target ?? status?.workspace;
    const relevant = tableOperation(table, refresh, status);
    const query = previewQuery(table, column);

    useEffect(() => {
        setGrid(undefined);
        setError('');
        setLoading(false);
        return () => {
            previewRequest.current?.abort();
            previewRequest.current = undefined;
        };
    }, [session]);

    useEffect(() => {
        if (!relevant) return;
        previewRequest.current?.abort();
        previewRequest.current = undefined;
        setLoading(false);
        setGrid(undefined);
        setError('');
    }, [relevant]);

    async function preview() {
        if (!session || !canPreview || previewRequest.current) return;
        const request = new AbortController();
        previewRequest.current = request;
        setLoading(true);
        setError('');
        setGrid(undefined);
        try {
            const result = await session.call<QueryGrid>('query.run', {
                query,
                maxRows: previewLimit,
                ...(capabilities.includes('workspace.configure') ? { expectedWorkspace: status?.workspace ?? null } : {}),
            }, { signal: request.signal });
            if (!request.signal.aborted) setGrid(column ? {
                ...result, columns: [{ name: 'Stored value' }, { name: 'Displayed as' }],
            } : result);
        } catch (reason) {
            if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            if (previewRequest.current === request) {
                previewRequest.current = undefined;
                setLoading(false);
            }
        }
    }

    const previewOnOpen = useEffectEvent(() => {
        if (closePreview) void preview();
    });
    useEffect(() => { previewOnOpen(); }, []);

    const previewColumn = useEffectEvent(() => void preview());
    useEffect(() => {
        if (!column) return;
        setGrid(undefined);
        setError('');
        setLoading(false);
        if (!canPreview) return;
        // Wait for typing to settle before sending a new format to the server.
        const timer = window.setTimeout(previewColumn, 350);
        return () => {
            clearTimeout(timer);
            previewRequest.current?.abort();
            previewRequest.current = undefined;
        };
    }, [query, session, canPreview, !!column, status?.version]);

    const destination = remote && <div className="target">
        <Database size={14} />
        <span>{status?.workspace ? 'Workspace mirror' : 'Server model'} · {targetLabel ?
            `${targetLabel.server} / ${targetLabel.database}` : status?.database || 'Connected server'}</span>
    </div>;
    const result = <>
        {error && <p className="banner error" role="alert">{error}</p>}
        {grid && <>
            <p className="table-data-count" role="status">{grid.rows.length ? `Previewing ${grid.rows.length} ${grid.rows.length === 1 ? 'row' : 'rows'}` : 'No rows returned'}</p>
            <ResultGrid grid={grid} />
        </>}
    </>;

    if (closePreview) return <Modal title={`Preview data · ${table}`} close={closePreview}>
        <div className="table-preview">
            {destination}
            {loading && <p role="status">Loading rows…</p>}
            {result}
            <div className="dialog-actions">
                {error && <button disabled={!canPreview} onClick={() => void preview()}>Retry</button>}
                {openQuery && <button disabled={disabled} onClick={openQuery}>Open in DAX editor</button>}
                <button autoFocus onClick={closePreview}>Close</button>
            </div>
        </div>
    </Modal>;

    return (
        <section className="table-data" aria-label={column ? 'Column data' : 'Table data'}>
            {!column && <div className="section-title"><Table2 size={16} /><h2>Table data</h2></div>}
            {destination}
            <div className="action-row">
                <button disabled={!canPreview || loading} onClick={() => void preview()}>
                    <Table2 size={14} />{loading ? 'Loading rows…' : 'Preview rows'}
                </button>
                {openQuery && <button disabled={disabled} onClick={openQuery}>Open in DAX editor</button>}
                {!column && <RefreshButton scope={{ kind: 'table', table }} refresh={refresh} session={session}
                    status={status} capabilities={capabilities} disabled={disabled || loading} />}
            </div>
            {!remote ? <p className="hint">Open a server model or enable workspace mode to preview and refresh data.</p>
                : column ? <p className="hint">{status?.sourceUnavailable ? 'The model server is unreachable.'
                    : !capabilities.includes('query.run') ? 'This session does not support queries.'
                    : relevant?.state === 'running' ? 'Preview will resume after refresh.'
                    : 'Up to 100 saved values. Displayed values use the current format string.'}</p>
                : !capabilities.includes('data.refresh') && <p className="hint">Reopen the model with the latest Tomix session host to enable refresh.</p>}
            {result}
        </section>
    );
}
