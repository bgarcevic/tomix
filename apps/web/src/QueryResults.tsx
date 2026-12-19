import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { Columns2, Copy, Download, Layers3, Pin, PinOff, Search, SquareArrowOutUpRight } from 'lucide-react';
import { copyQuery, exportCsv } from './queryFiles';
import { CompareResults } from './CompareResults';
import { ResultTable } from './ResultTable';
import { TimingSummary } from './QueryTiming';
import { cellValue, displayRows, origin, serializeRows, type GridView, type GridViews } from './queryData';
import { serverLabel, type DataTarget, type QueryGrid, type QueryRun } from './session';

export function ResultGrid({ grid }: { grid: QueryGrid }) {
    return (
        <div className="results">
            <table>
                <thead><tr>
                    {grid.columns.map((column, i) => <th key={i} scope="col">{column.name}</th>)}
                </tr></thead>
                <tbody>{grid.rows.map((row, i) => (
                    <tr key={i}>
                        {row.map((value, j) => <td key={j}>{cellValue(value)}</td>)}
                    </tr>
                ))}</tbody>
            </table>
        </div>
    );
}

function ResultView({ run, children, openQuery, status, views, actions }: {
    actions: React.ReactNode;
    views: GridViews;
    status?: string;
    run: QueryRun;
    children: React.ReactNode;
    openQuery(query: string): void;
}) {
    const [view, setView] = useState<GridView>(() => views.get(run) ??
        { filter: '', sizes: {}, page: 0, scroll: origin() });
    useLayoutEffect(() => { views.set(run, view); }, [view, views, run]);
    const { filter, sort } = view;
    const [feedback, setFeedback] = useState('');
    const grid = run.result;
    const search = filter.trim().toLocaleLowerCase();
    const updateView = useCallback((patch: Partial<GridView>) => {
        setFeedback('');
        setView(old => ({ ...old, ...patch }));
    }, []);
    const rows = useMemo(() => displayRows(grid, search, sort), [grid, search, sort]);

    const copy = useCallback(async (text: string, notice: string) => {
        try {
            await copyQuery(text);
            setFeedback(notice);
        } catch (error) {
            setFeedback(error instanceof Error ? error.message : String(error));
        }
    }, []);

    async function saveResults() {
        try {
            if (await exportCsv(serializeRows(grid, rows, 'csv')))
                setFeedback(`Exported ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`);
        } catch (error) {
            setFeedback(error instanceof Error ? error.message : String(error));
        }
    }

    return <>
        <div className="section-title">
            <Layers3 size={16} /><h2>Results</h2>
            <span className="count" aria-live="polite">
                {search ? `${rows.length} of ` : ''}{grid.rows.length} {grid.rows.length === 1 ? 'row' : 'rows'}{grid.truncated && ' · truncated'}
            </span>
            <div className="grid-actions">
                {actions}
                <label className="result-filter">
                    <Search size={14} />
                    <input type="search" aria-label="Filter results" placeholder="Filter results"
                        value={filter} onChange={event => updateView({ filter: event.target.value, page: 0, scroll: origin() })} />
                </label>
                <button disabled={!rows.length} aria-label="Copy rows" title="Copy visible rows with column headers"
                    onClick={() => void copy(serializeRows(grid, rows, 'tsv'), 'Copied with headers')}><Copy size={14} /><span>Copy rows</span></button>
                <button disabled={!rows.length} aria-label="Export CSV" title="Export filtered rows with headers, in display order"
                    onClick={() => void saveResults()}><Download size={14} /><span>Export CSV</span></button>
            </div>
        </div>
        <div className="query-result-meta">
            <strong>Run by {run.client}</strong>
            {status && <span className="old-results" role="status">{status}</span>}
            <span className="result-target" title={[grid.server, grid.database].filter(Boolean).join(' / ')}>{[serverLabel(grid.server), grid.database].filter(Boolean).join(' / ')}</span>
            {grid.durationMs != null && <span>{grid.timings && 'Client '}{grid.durationMs} ms</span>}
            {feedback && <span role="status">{feedback}</span>}
            {children}
        </div>
        {grid.timings && <TimingSummary timings={grid.timings} />}
        {run.timingWarning && <p className="timing-unavailable" role="status">Server timings unavailable. {run.timingWarning}</p>}
        <details className="executed-query">
            <summary>Executed query</summary>
            <button onClick={() => openQuery(run.query)}><SquareArrowOutUpRight size={13} />Open in new tab</button>
            <pre>{run.query}</pre>
        </details>
        <ResultTable grid={grid} rows={rows} view={view} update={updateView}
            onCopy={copy} />
        {!rows.length && <p className="query-feedback">{search ? 'No matching rows' : 'No rows returned'}</p>}
    </>;
}

export function QueryResults({ views, runs, batch = [], selectedId, onSelect, running, openQuery, edited, previous, target, pinned, pin }: {
    pinned?: QueryRun;
    pin(run?: QueryRun): void;
    target?: DataTarget;
    previous?: boolean;
    views: GridViews;
    edited?: boolean;
    runs: QueryRun[];
    batch?: QueryRun[];
    selectedId?: number;
    onSelect(id?: number): void;
    running: boolean;
    openQuery(query: string): void;
}) {
    // Freeze both sides while a comparison is open, including when an agent finishes a query.
    const [comparing, setComparing] = useState<QueryRun>();
    const multiple = batch.length > 1;
    const recent = multiple ? runs.filter(entry => !batch.includes(entry)) : runs;
    const history = pinned && !recent.includes(pinned) && !batch.includes(pinned) ? [pinned, ...recent] : recent;
    const showHistory = batch.length ? history.some(entry => entry !== batch[0]) : history.length > 1;
    const selected = history.find(entry => entry.id === selectedId);
    const run = selected ?? batch.find(entry => entry.id === selectedId) ?? batch[0] ?? runs[0];
    const fromTab = batch.includes(run);
    const changedTarget = run && target && run.result.database && (target.database !== run.result.database ||
        (run.result.server && run.result.server !== target.server));
    const status = changedTarget ? 'Different connection' : fromTab && previous ? 'Previous results' :
        fromTab && edited ? 'Query edited since run' : selected && !fromTab ? 'From history' : undefined;
    return (
        <section className="query-results-pane" aria-label="Query results">
            {multiple && <div className="batch-results" role="group" aria-label="Script results">
                {batch.map((entry, index) => (
                    <button key={entry.id} aria-pressed={entry === run} title={entry.query}
                        onClick={() => onSelect(entry.id)}>Result {index + 1}</button>
                ))}
            </div>}
            {run ? (
                <ResultView key={run.id} views={views} run={run} status={status} openQuery={openQuery}
                    actions={pinned ? <div className="result-pin">
                        {pinned !== run && <button aria-label="Compare results" title={'Compare all returned rows with pinned result #' + pinned.id}
                            onClick={() => setComparing(run)}><Columns2 size={14}/>Compare #{pinned.id}</button>}
                        <button aria-label="Unpin result" title={'Unpin result #' + pinned.id + ' from this window'}
                            onClick={() => pin(undefined)}><PinOff size={14}/>{pinned === run && 'Pinned #' + pinned.id}</button>
                    </div> : <button aria-label="Pin result" title="Keep this result in memory to compare with other runs in this window"
                        onClick={() => pin(run)}><Pin size={14}/>Pin</button>}>
                    {showHistory && (
                        <select aria-label="Recent query results" value={selected?.id ?? ''}
                            onChange={event => onSelect(Number(event.target.value) || undefined)}>
                            <option value="">{multiple ? 'Current script' : batch.length ? 'This tab’s result' : 'Latest result'}</option>
                            {history.map(entry => (
                                <option key={entry.id} value={entry.id}>
                                    {entry === pinned && 'Pinned '}#{entry.id} · {entry.client} · {entry.query.trim().replace(/\s+/g, ' ').slice(0, 70)}
                                </option>
                            ))}
                        </select>
                    )}
                </ResultView>
            ) : (
                <>
                    <div className="result-placeholder">
                        <Layers3 size={15}/><h2>Results</h2>
                        {pinned && !running ? <button className="show-pinned" onClick={() => onSelect(pinned.id)}>
                            <Pin size={13}/>Show pinned result #{pinned.id}
                        </button> : <span>{running ? 'Running query…' : 'Separate queries with a semicolon. Results from agents appear here too.'}</span>}
                    </div>
                </>
            )}
            {pinned && comparing && <CompareResults pinned={pinned} run={comparing}
                close={() => setComparing(undefined)} replace={() => { pin(comparing); setComparing(undefined); }} />}
        </section>
    );
}
