import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Database, HardDrive, LoaderCircle, Search } from 'lucide-react';
import { Modal } from './Inspector';
import { bytes, dimensions, headings, printMetric, storageRows, type Dimension, type StorageRow, type StorageStats } from './storageRows';
import type { DataTarget, LiveSession, ModelObject } from './session';
import './storage-metrics.css';

const number = new Intl.NumberFormat();
const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function cell(row: StorageRow, column: number) {
    return column === 0 ? row.name : column === 1 ? row.size : row.values[column - 2];
}

function MetricsReport({ stats, objects, select }: {
    stats: StorageStats; objects: ModelObject[]; select(object: ModelObject): void;
}) {
    const [group, setGroup] = useState<Dimension>('Tables');
    const [filter, setFilter] = useState('');
    const [limit, setLimit] = useState(100);
    const [sort, setSort] = useState({ column: 1, desc: true });
    const data = useMemo(() => storageRows(stats, group, objects), [stats, group, objects]);
    const rows = useMemo(() => {
        const words = filter.toLowerCase().trim().split(/\s+/);
        const matches = data.filter(row => {
            const text = [row.table, row.name, ...row.values].join(' ').toLowerCase();
            return words.every(word => text.includes(word));
        });
        return matches.sort((a, b) => {
            const x = cell(a, sort.column), y = cell(b, sort.column);
            const order = typeof x === 'number' && typeof y === 'number' ? x - y : compare.compare(String(x), String(y));
            return sort.desc ? -order : order;
        });
    }, [data, filter, sort]);
    const headers = headings[group];
    return <>
        <div className="storage-summary">
            <HardDrive size={19} /><strong>{bytes(stats.totalSize)}</strong>
            <span>{number.format(stats.tableCount)} tables</span>
            <span>{number.format(stats.columnCount)} columns</span>
            <span>{number.format(stats.relationships.length)} relationships</span>
        </div>
        <div className="metric-options">
            <nav aria-label="Storage views">
                {dimensions.map(name => <button key={name}
                    aria-pressed={name === group} onClick={() => {
                        setGroup(name);
                        setSort({ column: 1, desc: true });
                        setFilter('');
                        setLimit(100);
                    }}>{name}</button>)}
            </nav>
            <div className="search"><Search size={14} />
                <input type="search" aria-label="Filter metrics" placeholder="Filter metrics" value={filter}
                    onChange={event => { setFilter(event.target.value); setLimit(100); }} />
            </div>
        </div>
        <div className="storage-grid" key={group + filter + sort.column + sort.desc}>
            <table aria-label={group + ' by storage'}>
                <thead><tr>{headers.map((header, i) => <th scope="col" key={header}
                    aria-sort={sort.column === i ? sort.desc ? 'descending' : 'ascending' : 'none'}>
                    <button aria-label={'Sort by ' + header}
                        onClick={() => setSort({ column: i, desc: sort.column === i ? !sort.desc : i !== 0 })}>
                        {header}{sort.column === i && (sort.desc ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}
                    </button>
                </th>)}</tr></thead>
                <tbody>{rows.slice(0, limit).map((row, i) => {
                    const share = stats.totalSize ? row.size / stats.totalSize : 0;
                    return <tr key={i}>
                        <td>{row.table && <small>{row.table}</small>}
                            {row.object ? <button className="storage-object" aria-label={'Inspect ' + row.object.path}
                                onClick={() => select(row.object!)}>{row.name}</button> : row.name}
                        </td>
                        <td title={number.format(row.size) + ' bytes'}>
                            <div className="metric-size">
                                <meter min="0" max="1" value={share} aria-label="Share of model" />
                                <strong>{bytes(row.size)}</strong><small>{percentage.format(share)}</small>
                            </div>
                        </td>
                        {row.values.map((value, j) => <td key={j}>{printMetric(headers[j + 2], value)}</td>)}
                    </tr>;
                })}</tbody>
            </table>
            {!rows.length && <p className="hint">{filter ? 'No matching objects' : 'No storage data for this view'}</p>}
            {rows.length > limit && <button onClick={() => setLimit(n => n + 100)}>Show more</button>}
        </div>
    </>;
}

function Analyzing() {
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        const start = Date.now();
        const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
        return () => clearInterval(timer);
    }, []);
    return <p className="analyzing" role="status"><LoaderCircle size={16} />Reading storage statistics… {seconds}s</p>;
}

export function StorageMetrics({ open, session, target, mirror, disabled, objects, close, select }: {
    open: boolean; session: LiveSession; target: DataTarget; mirror: boolean; disabled: boolean; objects: ModelObject[];
    close(): void; select(object: ModelObject): void;
}) {
    const [report, setReport] = useState<{ stats: StorageStats; time: Date }>();
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), [session]);
    if (!open) return null;
    async function analyze() {
        if (request.current || disabled) return;
        const controller = new AbortController();
        request.current = controller;
        setLoading(true);
        setError('');
        try {
            const data = await session.call<{ stats: StorageStats; target: DataTarget }>('model.metrics',
                { expectedTarget: target }, { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (data.target.server !== target.server || data.target.database !== target.database)
                throw new Error('The model destination changed. Review the current target and try again.');
            setReport({ stats: data.stats, time: new Date() });
        } catch (reason) {
            if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            if (request.current === controller) {
                request.current = null;
                setLoading(false);
            }
        }
    }
    function dismiss() {
        request.current?.abort();
        request.current = null;
        setLoading(false);
        close();
    }
    return <Modal title="Storage metrics" close={dismiss}>
        <div className="metrics-target"><Database size={16} />
            <strong>{mirror ? 'Workspace mirror' : 'Primary server'}</strong>
            <span>{target.server} / {target.database}</span>
        </div>
        {!report && <p>Analyze the saved model to see which tables, columns, relationships and partitions use the most memory.
            Unsaved edits are excluded.</p>}
        {loading && <Analyzing />}
        {error && <div role="alert" className="banner error">{error}</div>}
        {report && <MetricsReport objects={objects} stats={report.stats} select={object => { dismiss(); select(object); }} />}
        <div className="dialog-actions">
            {report && <span className="hint">Captured {report.time.toLocaleTimeString()}</span>}
            <button onClick={dismiss}>{loading ? 'Stop waiting' : 'Close'}</button>
            <button disabled={disabled || loading} onClick={() => void analyze()} className={report ? '' : 'primary'}>
                {report ? 'Analyze again' : 'Analyze'}
            </button>
        </div>
    </Modal>;
}
