import { useMemo, useState } from 'react';
import { Copy, Layers3, Search, SquareArrowOutUpRight } from 'lucide-react';
import { copyQuery } from './queryFiles';
import type { QueryGrid, QueryRun } from './session';

function cellValue(value: unknown) {
    return value === null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function ResultGrid({ grid, rowNumbers = false }: { grid: QueryGrid; rowNumbers?: boolean }) {
    return (
        <div className="results">
            <table>
                <thead><tr>
                    {rowNumbers && <th className="row-number" scope="col" aria-label="Row number">#</th>}
                    {grid.columns.map((column, i) => <th key={i} scope="col">{column.name}</th>)}
                </tr></thead>
                <tbody>{grid.rows.map((row, i) => (
                    <tr key={i}>
                        {rowNumbers && <th className="row-number" scope="row">{i + 1}</th>}
                        {row.map((value, j) => <td key={j}>{cellValue(value)}</td>)}
                    </tr>
                ))}</tbody>
            </table>
        </div>
    );
}

function clipboardCell(value: unknown) {
    const text = value == null ? '' : cellValue(value);
    return /[\t\r\n"]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function ResultView({ run, children, openQuery }: {
    run: QueryRun;
    children: React.ReactNode;
    openQuery(query: string): void;
}) {
    const [filter, setFilter] = useState('');
    const [feedback, setFeedback] = useState('');
    const grid = run.result;
    const search = filter.trim().toLocaleLowerCase();
    const visible = useMemo(() => search ? {
        ...grid,
        rows: grid.rows.filter(row => row.some(value => cellValue(value).toLocaleLowerCase().includes(search))),
    } : grid, [grid, search]);

    async function copyRows() {
        const rows = [grid.columns.map(column => column.name), ...visible.rows];
        try {
            await copyQuery(rows.map(row => row.map(clipboardCell).join('\t')).join('\n'));
            setFeedback('Copied with headers');
        } catch (error) {
            setFeedback(error instanceof Error ? error.message : String(error));
        }
    }

    return <>
        <div className="section-title">
            <Layers3 size={16} /><h2>Results</h2>
            <span className="count" aria-live="polite">
                {search ? `${visible.rows.length} of ` : ''}{grid.rows.length} {grid.rows.length === 1 ? 'row' : 'rows'}{grid.truncated && ' · truncated'}
            </span>
            <div className="grid-actions">
                <label className="result-filter">
                    <Search size={14} />
                    <input type="search" aria-label="Filter results" placeholder="Filter results"
                        value={filter} onChange={event => { setFilter(event.target.value); setFeedback(''); }} />
                </label>
                <button disabled={!visible.rows.length} title="Copy visible rows with column headers"
                    onClick={() => void copyRows()}><Copy size={14} />Copy rows</button>
            </div>
        </div>
        <div className="query-result-meta">
            <strong>Run by {run.client}</strong>
            <span>{[grid.server, grid.database].filter(Boolean).join(' / ')}</span>
            {grid.durationMs != null && <span>{grid.durationMs} ms</span>}
            {feedback && <span role="status">{feedback}</span>}
            {children}
        </div>
        <details className="executed-query">
            <summary>Executed query</summary>
            <button onClick={() => openQuery(run.query)}><SquareArrowOutUpRight size={13} />Open in new tab</button>
            <pre>{run.query}</pre>
        </details>
        <ResultGrid grid={visible} rowNumbers />
        {!visible.rows.length && <p className="query-feedback">{search ? 'No matching rows' : 'No rows returned'}</p>}
    </>;
}

export function QueryResults({ runs, batch = [], selectedId, onSelect, running, openQuery }: {
    runs: QueryRun[];
    batch?: QueryRun[];
    selectedId?: number;
    onSelect(id?: number): void;
    running: boolean;
    openQuery(query: string): void;
}) {
    const multiple = batch.length > 1;
    const history = multiple ? runs.filter(entry => !batch.includes(entry)) : runs;
    const showHistory = batch.length ? history.some(entry => entry !== batch[0]) : history.length > 1;
    const selected = history.find(entry => entry.id === selectedId);
    const run = selected ?? batch.find(entry => entry.id === selectedId) ?? batch[0] ?? runs[0];
    return (
        <section className="query-results-pane" aria-label="Query results">
            {multiple && <div className="batch-results" role="group" aria-label="Script results">
                {batch.map((entry, index) => (
                    <button key={entry.id} aria-pressed={entry === run} title={entry.query}
                        onClick={() => onSelect(entry.id)}>Result {index + 1}</button>
                ))}
            </div>}
            {run ? (
                <ResultView key={run.id} run={run} openQuery={openQuery}>
                    {showHistory && (
                        <select aria-label="Recent query results" value={selected?.id ?? ''}
                            onChange={event => onSelect(Number(event.target.value) || undefined)}>
                            <option value="">{multiple ? 'Current script' : batch.length ? 'This tab’s result' : 'Latest result'}</option>
                            {history.map(entry => (
                                <option key={entry.id} value={entry.id}>
                                    #{entry.id} · {entry.client} · {entry.query.trim().replace(/\s+/g, ' ').slice(0, 70)}
                                </option>
                            ))}
                        </select>
                    )}
                </ResultView>
            ) : (
                <>
                    <div className="section-title"><Layers3 size={16} /><h2>Results</h2></div>
                    <div className="empty-message">
                        {running ? 'Running query…' : 'Use a semicolon (;) between queries to run them together. Results from connected agents also appear here.'}
                    </div>
                </>
            )}
        </section>
    );
}
