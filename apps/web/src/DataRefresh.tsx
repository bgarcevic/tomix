import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Modal } from './Inspector';
import type { DataTarget, LiveSession, ModelObject, Status } from './session';

import { RefreshActivity, refreshInProgress, type RefreshResult, type RefreshRun, type RefreshScope as Scope } from './refreshActivity';

interface Review {
    scope: Scope;
    tableId?: string;
    target: DataTarget;
    mirror: boolean;
    session: LiveSession;
}
export function sameTarget(a: DataTarget, b?: DataTarget) {
    return a.server === b?.server && a.database === b.database;
}

// Model and table refreshes share a single in-flight action across tabs and selections.
export function useDataRefresh(objects: ModelObject[]) {
    const [runs, setRuns] = useState<RefreshRun[]>([]);
    const [logOpen, setLogOpen] = useState(false);
    const [selectedId, setSelectedId] = useState<number>();
    const nextId = useRef(0);
    const [review, setReview] = useState<Review>();
    const active = useRef<{ id: number; controller: AbortController; activity: RefreshActivity } | null>(null);

    function requestReview(scope: Scope, session: LiveSession | null, status?: Status) {
        if (!session || !status?.dataTarget || active.current) return;
        const tableId = scope.kind === 'table'
            ? objects.find(o => o.type === 'Table' && o.name === scope.table)?.id : undefined;
        if (scope.kind === 'table' && (!tableId || status.unsavedTables?.includes(scope.table))) return;
        setReview({ scope, tableId, session, target: status.dataTarget, mirror: !!status.workspace });
    }

    function cancel(id: number) {
        const request = active.current;
        if (!request || request.id !== id || request.controller.signal.aborted) return;
        request.activity.report('Cancellation requested');
        setRuns(history => history.map(run => run.id === id ? { ...run, state: 'canceling' } : run));
        request.controller.abort();
    }

    async function run({ session, scope, target, mirror, tableId }: Review) {
        if (active.current) return;
        const activity = new RefreshActivity();
        const id = ++nextId.current;
        const controller = new AbortController();
        active.current = { id, controller, activity };
        const request: RefreshRun = { id, scope, target, mirror, state: 'running', canCancel: session.supportsRefreshCancellation, activity };
        setRuns(history => [request, ...history].slice(0, 20));
        setSelectedId(id);
        setLogOpen(true);
        function finish(outcome: Pick<RefreshRun, 'state' | 'result' | 'error'>) {
            const finishedAt = Date.now();
            setRuns(history => history.map(run => run.id === id ? { ...run, ...outcome, finishedAt } : run));
        }
        try {
            const options = { signal: controller.signal, onProgress: activity.report, waitForCancelReply: true };
            const result = scope.kind === 'model'
                ? await session.call<RefreshResult>('model.refresh', { expectedTarget: target }, options)
                : await session.call<RefreshResult>('data.refresh', { table: scope.table, expectedTableId: tableId, expectedTarget: target }, options);
            finish({ state: 'done', result });
        } catch (reason) {
            if (reason instanceof DOMException && reason.name === 'AbortError') finish({ state: 'canceled' });
            else if (reason instanceof Error && 'code' in reason && reason.code === 'TOMIX_SESSION_DISCONNECTED')
                finish({ state: 'unknown', error: 'The connection closed before the server reported the refresh outcome.' });
            else finish({ state: 'failed', error: reason instanceof Error ? reason.message : String(reason) });
        } finally {
            active.current = null;
        }
    }

    return { operation: runs[0], busy: refreshInProgress(runs[0]?.state), runs, logOpen, setLogOpen, selectedId, setSelectedId, cancel,
        review, requestReview, cancelReview: () => setReview(undefined), run };
}

export type DataRefresh = ReturnType<typeof useDataRefresh>;

interface RefreshProps {
    refresh: DataRefresh;
    session: LiveSession | null;
    status?: Status;
    capabilities: string[];
    disabled: boolean;
}

export function canRefresh(scope: Scope, refresh: DataRefresh, session: LiveSession | null,
    status: Status | undefined, capabilities: string[], disabled: boolean) {
    return !!session && !!status?.dataTarget && !status.sourceUnavailable && !disabled &&
        (scope.kind === 'model' || !status.unsavedTables?.includes(scope.table)) &&
        capabilities.includes(scope.kind === 'model' ? 'model.refresh' : 'data.refresh') && !refresh.busy;
}

export function RefreshButton({ scope, refresh, session, status, capabilities, disabled }: RefreshProps & { scope: Scope }) {
    const mirror = !!status?.workspace;
    const model = scope.kind === 'model';
    const action = model ? 'Refresh model' : 'Refresh table';
    const method = model ? 'model.refresh' : 'data.refresh';
    const remote = !!status?.dataTarget || mirror || status?.canReload === false;
    const hint = !remote ? 'Open a server model or enable workspace mode to refresh data.'
        : !capabilities.includes(method) ? 'Reopen the model with the latest Tomix session host to enable refresh.'
        : !model && status?.unsavedTables?.includes(scope.table)
            ? `Save${mirror ? ' and sync' : ''} this table before refreshing it.`
        : `${action} data on the ${mirror ? 'workspace mirror' : 'primary server'}`;
    return <button role={model ? 'menuitem' : undefined} title={hint} aria-label={`${action}…`}
        disabled={!canRefresh(scope, refresh, session, status, capabilities, disabled)}
        onClick={() => refresh.requestReview(scope, session, status)}>
        <RefreshCw size={15} /><span>{action}…</span>
    </button>;
}

export function RefreshReview({ refresh, session, status, capabilities, disabled, objects }: RefreshProps & { objects: ModelObject[] }) {
    const { review, cancelReview } = refresh;
    const table = review?.scope.kind === 'table' ? review.scope.table : undefined;
    const validReview = review && review.session === session && review.mirror === !!status?.workspace &&
        sameTarget(review.target, status?.dataTarget) &&
        (table === undefined || (!status?.unsavedTables?.includes(table) &&
            objects.some(object => object.type === 'Table' && object.name === table && object.id === review.tableId)));
    useEffect(() => {
        if (review && !validReview) cancelReview();
    }, [review, validReview, cancelReview]);

    if (!validReview) return null;
    const { scope } = review;
    const model = scope.kind === 'model';
    const action = model ? 'Refresh model' : 'Refresh table';
    const available = canRefresh(scope, refresh, session, status, capabilities, disabled);
    return <Modal title={`${action} data?`} close={cancelReview}>
        <p>{model ? 'Refresh all tables in the saved model using their configured refresh policies.'
            : 'Run a full data refresh of the saved table on the server.'}</p>
        <dl className="refresh-target">
            {scope.kind === 'table' && <><dt>Table</dt><dd>{scope.table}</dd></>}
            <dt>Database</dt><dd>{review.target.database}</dd>
            <dt>{review.mirror ? 'Mirror server' : model ? 'Primary server' : 'Server'}</dt><dd>{review.target.server}</dd>
        </dl>
        <div className="dialog-actions">
            <button autoFocus onClick={cancelReview}>Cancel</button>
            <button className="primary" disabled={!available} onClick={() => {
                if (!available) return;
                cancelReview();
                void refresh.run(review);
            }}>{action}</button>
        </div>
    </Modal>;
}
