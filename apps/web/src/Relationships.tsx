import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowLeftRight, ArrowUpRight, Search } from 'lucide-react';
import { bracketed } from './daxQueries';
import { ReadStatus, useObject, type ReadProps } from './modelRead';
import { tablePath, type Detail, type ModelObject, type Reference } from './session';
import type { Values } from './properties';
import './relationships.css';

type Relationship = ModelObject & {
    fromColumn: string;
    toColumn: string;
    fromCardinality: string;
    toCardinality: string;
    crossFilteringBehavior: string;
    isActive: boolean;
};

function Endpoint({ label, selected }: { label: string; selected?: string }) {
    const start = label.indexOf('[');
    return <span className="column-endpoint" aria-current={label === selected || undefined}>
        {start > 0 && <small>{label.slice(0, start)}</small>}
        <strong>{start > 0 ? label.slice(start + 1, -1) : label}</strong>
    </span>;
}


function filterDirection(row: Relationship) {
    return row.crossFilteringBehavior === 'BothDirections' ? 'Both directions' :
        row.crossFilteringBehavior === 'Automatic' ? 'Automatic' : 'Single direction';
}

function Direction({ row }: { row: Relationship }) {
    const Arrow = row.crossFilteringBehavior === 'BothDirections' ? ArrowLeftRight : ArrowLeft;
    return <span className={'column-direction' + (row.isActive ? '' : ' inactive')} aria-hidden="true">
        <b>{row.fromCardinality === 'Many' ? '∗' : '1'}</b>
        {row.crossFilteringBehavior === 'Automatic' ? <span>Auto</span> : <Arrow size={17} />}
        <b>{row.toCardinality === 'Many' ? '∗' : '1'}</b>
    </span>;
}

export function RelationshipRows({ references, selected, select, ...read }: ReadProps & {
    references: Reference[];
    selected: string;
    select(object: ModelObject): void;
}) {
    // One listing covers both ends of a date dimension even with hundreds of relationships.
    const { data, error } = useObject<Relationship[]>(read, 'Relationships');
    if (!data) return <ReadStatus error={error} />;
    const byPath = new Map(data.map(row => [row.path, row]));
    return <div className="column-relations">{references.map(ref => {
        const row = byPath.get(ref.path);
        if (!row) return <p key={ref.path} className="hint">{ref.objectName} · Details unavailable</p>;
        return <LinkRow key={row.path} row={row} selected={selected} select={select} />;
    })}</div>;
}

function LinkRow({ row, selected, select }: { row: Relationship; selected?: string; select(o: ModelObject): void }) {
    return <button className="column-relationship" onClick={() => select(row)} aria-label={'Open relationship ' + row.name}>
        <span className="column-link">
            <Endpoint label={row.fromColumn} selected={selected} />
            <Direction row={row} />
            <Endpoint label={row.toColumn} selected={selected} />
        </span>
        <span className="column-caption">
            {row.isActive ? 'Active' : 'Inactive'} · {row.fromCardinality} to {row.toCardinality.toLowerCase()} · {' '}
            {filterDirection(row)}
            <ArrowUpRight size={14} />
        </span>
    </button>;
}

type Navigation = { select(object: ModelObject): void; objects: ModelObject[] };
export function RelationshipList({ select, table, skip, objects, ...read }: Navigation & ReadProps & {
    table?: ModelObject; skip?: string;
}) {
    const [query, setQuery] = useState('');
    const [state, setState] = useState('');
    const [limit, setLimit] = useState(60);
    const { data, error } = useObject<Relationship[]>(read, 'Relationships');
    const scoped = useMemo(() => {
        if (!data) return [];
        const prefix = table && table.name + '[';
        return data.filter(r => r.path !== skip && (!prefix || r.fromColumn.startsWith(prefix) || r.toColumn.startsWith(prefix)));
    }, [data, table, skip]);
    const targets = useMemo(() => new Map(objects.filter(o => o.type === 'Relationship').map(o => [o.path, o])), [objects]);
    if (!data) return <ReadStatus error={error} />;
    if (!scoped.length) return <p className="hint">No relationships found.</p>;
    const terms = query.toLowerCase().trim().split(/\s+/);
    const matches = scoped.filter(row => {
        if (state && (state === 'active') !== row.isActive) return false;
        const text = [row.fromColumn, row.toColumn, row.path, filterDirection(row)].join(' ').toLowerCase();
        return terms.every(term => text.includes(term));
    });
    function open(row: ModelObject) {
        const target = targets.get(row.path);
        if (target) select(target);
    }
    return <div className="relationship-list">
        <div className="relations-tools">
            <div className="search"><Search size={14} />
                <input type="search" aria-label="Filter relationships" placeholder="Filter by table, column or name"
                    value={query} onChange={event => { setQuery(event.target.value); setLimit(60); }} />
            </div>
            <select aria-label="Relationship state" value={state} onChange={event => { setState(event.target.value); setLimit(60); }}>
                <option value="">All states</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
            </select>
            <span className="hint" role="status">{matches.length} of {scoped.length}</span>
        </div>
        <div className="column-relations" key={query + state}>
            {!matches.length && <p className="hint">No matching relationships</p>}
            {matches.slice(0, limit).map(row => <LinkRow key={row.path} row={row} select={open} />)}
            {matches.length > limit && <button onClick={() => setLimit(limit + 60)}>Show more relationships</button>}
        </div>
    </div>;
}

export function RelationshipDetail({ selected, detail, values, objects, select, ...read }: Navigation & ReadProps & {
    selected: ModelObject; detail: Detail; values?: Values;
}) {
    const props = { ...detail.properties, ...values };
    const row: Relationship = {
        ...selected, fromColumn: String(props.fromColumn), toColumn: String(props.toColumn),
        fromCardinality: String(props.fromCardinality), toCardinality: String(props.toCardinality),
        crossFilteringBehavior: String(props.crossFilteringBehavior), isActive: String(props.isActive) === 'true',
    };
    const tables = new Map(objects.filter(o => o.type === 'Table').map(o => [o.path, o]));
    const columns = objects.filter(o => o.type === 'Column' || o.type === 'CalculatedColumn');
    const lookup = (endpoint: string) => columns.find(c =>
        tables.get(tablePath(c.path))?.name + bracketed(c.name) === endpoint);
    const from = lookup(row.fromColumn);
    const to = lookup(row.toColumn);
    const table = from && tables.get(tablePath(from.path));
    function navigate(label: string, object?: ModelObject) {
        return object ? <button className="endpoint-link" aria-label={'Go to ' + label} onClick={() => select(object)}>
            <Endpoint label={label} /><ArrowUpRight size={14} />
        </button> : <Endpoint label={label} />;
    }
    return <section aria-label="Relationship details" className="relationship-detail">
        <div className="column-link">
            {navigate(row.fromColumn, from)}
            <Direction row={row} />
            {navigate(row.toColumn, to)}
        </div>
        <div className="column-meta">
            <span>{row.isActive ? 'Active' : 'Inactive'}</span>
            <span>{row.fromCardinality} to {row.toCardinality.toLowerCase()}</span>
            <span>{filterDirection(row)}</span>
        </div>
        {table && <><h2>Other relationships for {table.name}</h2>
            <RelationshipList {...read} skip={selected.path} table={table} objects={objects} select={select} />
        </>}
    </section>;
}
