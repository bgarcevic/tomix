import { useMemo, useState } from 'react';
import { ArrowRight, Columns2, Pin } from 'lucide-react';
import { Modal } from './Inspector';
import { compareGrids, sameCell, type ComparedRow } from './queryComparison';
import { cellValue, numeric } from './queryData';
import { serverLabel, type QueryRun } from './session';
import './compare-results.css';

const signed = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero', maximumSignificantDigits: 12 });
const signedInteger = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });

function difference(a: unknown, b: unknown) {
    if (!numeric(a) || !numeric(b)) return;
    if ((typeof a === 'bigint' || Number.isSafeInteger(a)) && (typeof b === 'bigint' || Number.isSafeInteger(b)))
        return signedInteger.format(BigInt(b) - BigInt(a));
    if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(b - a)) return signed.format(b - a);
}

function display(value: unknown) {
    if (value == null) return <i>Blank</i>;
    if (typeof value === 'string' && (!value.trim() || value === 'Blank' || value === 'null' ||
        value === 'true' || value === 'false' || Number.isFinite(Number(value)))) return JSON.stringify(value);
    return cellValue(value);
}

function valueCell(row: ComparedRow, i: number, j: number) {
    const a = row.before?.[i], b = row.after?.[j];
    if (!row.before || !row.after || sameCell(a, b)) return display(row.after ? b : a);
    const delta = difference(a, b);
    return <div className="compared-value">
        <del aria-label={'Before ' + cellValue(a)}>{display(a)}</del><ArrowRight size={13} aria-hidden />
        <ins aria-label={'After ' + cellValue(b)}>{display(b)}</ins>
        {delta !== undefined && <small title="Change">{delta}</small>}
    </div>;
}

function RunSummary({ run, pinned }: { run: QueryRun; pinned?: boolean }) {
    const { rows, server, database, durationMs } = run.result;
    const target = [database, server].filter(Boolean).join(' · ');
    return <div className="compare-summary">
        <strong>{pinned && <Pin size={13}/>}{pinned ? 'Pinned' : 'Current'} #{run.id}</strong>
        <span>{rows.length.toLocaleString()} {rows.length === 1 ? 'row' : 'rows'}{durationMs != null && ' · ' + durationMs + ' ms'}</span>
        <small title={target}>{[serverLabel(server), database].filter(Boolean).join(' · ') || 'Unknown connection'}</small>
        <details><summary title={run.query}>{run.query.trim().replace(/\s+/g, ' ')}</summary><pre>{run.query}</pre></details>
    </div>;
}

export function CompareResults({ pinned, run, close, replace }: {
    pinned: QueryRun;
    run: QueryRun;
    close(): void;
    replace(): void;
}) {
    const [key, setKey] = useState(-1);
    const [showAll, setShowAll] = useState(false);
    const [page, setPage] = useState(0);
    const before = pinned.result, after = run.result;
    const diff = useMemo(() => compareGrids(before, after, key), [before, after, key]);
    const rows = useMemo(() => typeof diff === 'string' ? [] :
        showAll ? diff.rows : diff.rows.filter(row => row.kind !== 'unchanged'), [diff, showAll]);
    const size = Math.max(1, Math.min(50, Math.floor(2000 / Math.max(before.columns.length, 1))));
    const start = page * size;
    const different = before.server !== after.server || before.database !== after.database;
    const truncated = before.truncated || after.truncated;
    return <Modal title="Compare results" icon={Columns2} close={close}>
        <div className="compare-results">
            <div className="compare-runs">
                <RunSummary run={pinned} pinned/><ArrowRight size={17} aria-hidden/><RunSummary run={run}/>
            </div>
            {different && <p role="status" className="compare-warning">These runs used different connections. Check the two targets above.</p>}
            {truncated && <p role="status" className="compare-warning">At least one result was truncated. Added or removed rows may fall outside the returned sample.</p>}
            <div className="compare-options">
                <label>Match rows by
                    <select aria-label="Match rows by" value={key} onChange={event => {
                        setKey(Number(event.target.value)); setPage(0);
                    }}>
                        <option value={-1}>Row position</option>
                        {before.columns.map((c, i) => <option key={i} value={i}>{c.name}</option>)}
                    </select>
                </label>
                <label><input type="checkbox" checked={showAll} onChange={event => {
                    setShowAll(event.target.checked); setPage(0);
                }}/>Show unchanged rows</label>
            </div>
            <p className="hint">Compares all returned rows before filtering or sorting.{key < 0 && ' Choose a unique column if row order can change.'}</p>
            {typeof diff === 'string' ? <p role="alert" className="compare-warning">{diff}</p> : <>
                <div className="compare-totals" role="status">
                    {(['changed', 'added', 'removed', 'unchanged'] as const).map(kind =>
                        <span className={kind} key={kind}>{diff.totals[kind].toLocaleString()} {kind}</span>)}
                </div>
                {rows.length ? <div className="compare-table" key={key + '-' + page + '-' + showAll}>
                    <table aria-label="Result differences">
                        <thead><tr>
                            <th scope="col">Change</th><th scope="col">{before.columns[key]?.name ?? 'Row'}</th>
                            {before.columns.map((c, i) => i !== key && <th key={i} scope="col">{c.name}</th>)}
                        </tr></thead>
                        <tbody>{rows.slice(start, start + size).map((row, i) => <tr key={i}>
                            <td className={row.kind}>{row.kind}</td>
                            <th scope="row">{display(row.key)}</th>
                            {diff.columns.map((j, i) => i !== key && <td key={i}>{valueCell(row, i, j)}</td>)}
                        </tr>)}</tbody>
                    </table>
                </div> : <p className="compare-empty">{diff.rows.length ? 'No differences in the returned rows.' : 'Both results are empty.'}</p>}
            </>}
            <div className="compare-footer">
                {rows.length > size && <>
                    <button disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
                    <span>{start + 1}–{Math.min(start + size, rows.length)} of {rows.length}</span>
                    <button disabled={start + size >= rows.length} onClick={() => setPage(page + 1)}>Next</button>
                </>}
                <button onClick={replace} title="Replace the pinned result with the current one"><Pin size={13}/>Pin current result</button>
                <button onClick={close}>Close</button>
            </div>
        </div>
    </Modal>;
}
