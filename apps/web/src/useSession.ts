import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveSession, type Change, type CompletedQuery, type DataTarget, type HistoryStep, type QueryRun, type QueryLogItem, type Snapshot, type Status } from './session';

// A reconnect refetches the snapshot and the journal; it never replays a pending write.
export function useSession() {
    const [session, setSession] = useState<LiveSession | null>(null);
    const refreshNow = useRef<() => Promise<void>>(async () => {});
    const [model, setModel] = useState<Snapshot>({ name: '', objects: [] });
    const [status, setStatus] = useState<Status>();
    const updateMirror = useCallback((workspace?: DataTarget) => {
        setStatus(previous => previous?.canReload ? { ...previous, workspace, dataTarget: workspace } : previous);
    }, []);
    const [history, setHistory] = useState<HistoryStep[]>([]);
    const [events, setEvents] = useState<Record<string, Change[]>>({});
    const [capabilities, setCapabilities] = useState<string[]>([]);
    const [connection, setConnection] = useState('Connecting');
    const [error, setError] = useState('');
    const [queryRuns, setQueryRuns] = useState<QueryRun[]>([]);
    const [queryLog, setQueryLog] = useState<QueryLogItem[]>([]);
    const sequence = useRef(0);
    const recordQuery = useCallback((completed: CompletedQuery, tabId?: number) => {
        const run = { ...completed, id: ++sequence.current, tabId };
        setQueryRuns(previous => [run, ...previous].slice(0, 10));
        const { query, client, result } = completed;
        const entry: QueryLogItem = { id: run.id, query, client, time: Date.now(), database: result.database, durationMs: result.durationMs,
            rows: result.rows.length, truncated: result.truncated };
        // Query text can contain sensitive data. Keep the searchable log only in
        // this window, with a separate bounded budget from the ten recent grids.
        setQueryLog(previous => {
            const next = [entry];
            let length = entry.query.length;
            for (const item of previous) {
                length += item.query.length;
                if (length > 1_000_000 || next.length === 100) break;
                next.push(item);
            }
            return next;
        });
        return run;
    }, []);
    useEffect(() => {
        let stopped = false;
        let current: LiveSession;
        let connected: LiveSession | undefined;
        let retry: ReturnType<typeof setTimeout>;
        let refreshTimer: ReturnType<typeof setTimeout>;
        let ticket = 0;
        const refresh = async (client: LiveSession) => {
            const n = ++ticket;
            try {
                const [snapshot, state, log] = await Promise.all([
                    client.call<Snapshot>('session.snapshot', { includeMetadata: true }),
                    client.call<Status>('session.status'),
                    client.call<{ steps: HistoryStep[] }>('session.history'),
                ]);
                if (stopped || n !== ticket || current !== client) return;
                setModel(snapshot);
                setStatus(state);
                setHistory(log.steps);
            } catch (e) {
                if (!stopped && current === client) setError(String(e));
            }
        };
        refreshNow.current = async () => {
            clearTimeout(refreshTimer);
            if (!stopped && connected) await refresh(connected);
        };
        const connect = () => {
            current = new LiveSession(
                (method, event) => {
                    if (method === 'model.changed' && event.transaction && event.changes) {
                        const { transaction, changes } = event;
                        setEvents((all) => ({ ...all, [transaction]: changes }));
                    }
                    if (
                        [
                            'model.changed',
                            'session.saved',
                            'workspace.changed',
                            'session.state',
                            'transaction.closed',
                            'transaction.opened',
                        ].includes(method)
                    ) {
                        clearTimeout(refreshTimer);
                        refreshTimer = setTimeout(() => refresh(current), 40);
                    }
                },
                () => {
                    if (stopped) return;
                    ++ticket;
                    connected = undefined;
                    setSession(null);
                    setConnection('Disconnected');
                    retry = setTimeout(connect, 1500);
                },
                recordQuery,
            );
            const client = current;
            client.ready
                .then(async (init) => {
                    if (stopped || client !== current) return;
                    connected = client;
                    setConnection('Connected');
                    setCapabilities(init.capabilities.methods);
                    setError('');
                    setSession(client);
                    await refresh(client);
                })
                .catch((e) => {
                    if (!stopped) setError(e.message);
                });
        };
        // A terminal can change the active workspace while this window is in the background.
        const refreshStatus = async () => {
            const client = connected;
            const started = ticket;
            if (!client) return;
            try {
                const state = await client.call<Status>('session.status');
                if (!stopped && connected === client && started === ticket) setStatus(state);
            } catch {
                // A disconnected socket already schedules the full refresh above.
            }
        };
        connect();
        window.addEventListener('focus', refreshStatus);
        return () => {
            stopped = true;
            window.removeEventListener('focus', refreshStatus);
            clearTimeout(retry);
            clearTimeout(refreshTimer);
            current.close();
        };
    }, [recordQuery]);
    return { session, refreshSession: () => refreshNow.current(), model, status, updateMirror, history, events, queryRuns, queryLog, recordQuery, capabilities, connection, error, setError };
}
