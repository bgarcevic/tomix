import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { ArrowLeft, ArrowLeftRight, ArrowUpRight, ChevronRight, EyeOff, LoaderCircle } from 'lucide-react';
import { ObjectIcon } from './Explorer';
import { bracketed } from './daxQueries';
import { TableData } from './TableData';
import type { Values } from './properties';
import type { Dependencies, Detail, LiveSession, ModelObject, Reference } from './session';
import './column-workspace.css';

type ColumnProps = Omit<ComponentProps<typeof TableData>, 'table' | 'column' | 'closePreview'> & {
    table: ModelObject;
    column: ModelObject;
    objects: ModelObject[];
    detail?: Detail;
    values?: Values;
    deps?: Dependencies;
    error: string;
    select(object: ModelObject): void;
};
type Relationship = ModelObject & {
    fromColumn: string;
    toColumn: string;
    fromCardinality: string;
    toCardinality: string;
    crossFilteringBehavior: string;
    isActive: boolean;
};
type ColumnRow = ModelObject & { dataType: string; isHidden: boolean };
type ReadProps = { session: LiveSession | null; version?: number };

function useObject<T>({ session, version }: ReadProps, path: string, type?: string) {
    const [result, setResult] = useState<{ data?: T; error?: string }>({});
    useEffect(() => {
        setResult({});
        if (!session) return;
        const request = new AbortController();
        const signal = request.signal;
        session.call<T>('object.get', { path, type }, { signal }).then(data => {
            if (!signal.aborted) setResult({ data });
        }).catch(reason => {
            if (!signal.aborted) setResult({ error: reason instanceof Error ? reason.message : String(reason) });
        });
        return () => request.abort();
    }, [session, version, path, type]);
    return result;
}

function ReadStatus({ error }: { error?: string }) {
    return error ? <p className="hint" role="alert">{error}</p> :
        <span className="column-loading" role="status"><LoaderCircle size={14} />Loading…</span>;
}

export function ColumnMetadata({ detail, values }: Pick<ColumnProps, 'detail' | 'values'>) {
    const dataType = values?.dataType ?? String(detail?.properties.dataType ?? '');
    const format = values?.formatString ?? String(detail?.properties.formatString ?? '');
    const hidden = (values?.isHidden ?? String(detail?.properties.isHidden)) === 'true';
    return <div className="column-meta">
        {dataType && <span>{dataType}</span>}
        {format && <span className="mono">{format}</span>}
        <span>{hidden && <EyeOff size={13} />}{hidden ? 'Hidden' : 'Visible'}</span>
    </div>;
}

function Endpoint({ label, selected }: { label: string; selected: string }) {
    const start = label.indexOf('[');
    return <span className="column-endpoint" aria-current={label === selected || undefined}>
        {start > 0 && <small>{label.slice(0, start)}</small>}
        <strong>{start > 0 ? label.slice(start + 1, -1) : label}</strong>
    </span>;
}

function RelationshipRows({ references, selected, select, ...read }: ReadProps & {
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
        const both = row.crossFilteringBehavior === 'BothDirections';
        const automatic = row.crossFilteringBehavior === 'Automatic';
        const Direction = both ? ArrowLeftRight : ArrowLeft;
        return <button key={row.path} className="column-relationship" onClick={() => select(row)}
            aria-label={'Open relationship ' + row.name}>
            <span className="column-link">
                <Endpoint label={row.fromColumn} selected={selected} />
                <span className={'column-direction' + (row.isActive ? '' : ' inactive')} aria-hidden="true">
                    <b>{row.fromCardinality === 'Many' ? '∗' : '1'}</b>
                    {automatic ? <span>Auto</span> : <Direction size={17} />}
                    <b>{row.toCardinality === 'Many' ? '∗' : '1'}</b>
                </span>
                <Endpoint label={row.toColumn} selected={selected} />
            </span>
            <span className="column-caption">
                {row.isActive ? 'Active' : 'Inactive'} · {row.fromCardinality} to {row.toCardinality.toLowerCase()} · {' '}
                {both ? 'Both directions' : automatic ? 'Automatic' : 'Single direction'}
                <ArrowUpRight size={14} />
            </span>
        </button>;
    })}</div>;
}

function ExpressionPreview({ object, column, ...read }: ReadProps & { object: ModelObject; column: ModelObject }) {
    const { data, error } = useObject<Detail>(read, object.path, object.type);
    if (!data) return <ReadStatus error={error} />;
    const expression = String(data.properties.expression ?? data.properties.filterExpression ?? '');
    if (!expression) return <p className="hint">No expression available for this reference.</p>;
    const token = bracketed(column.name).toLowerCase();
    return <pre>{expression.split(/(\[(?:[^\]]|\]\])*\])/g).map((part, i) =>
        part.toLowerCase() === token ? <mark key={i}>{part}</mark> : part)}</pre>;
}

const expressionTypes = new Set(['Measure', 'CalculatedColumn', 'CalculationItem', 'TablePermission', 'Function']);

function References({ label, references, column, rowObjects, select, ...read }: ReadProps &
    Pick<ColumnProps, 'select' | 'column'> & { label: string; references: Reference[]; rowObjects: Map<string, ModelObject> }) {
    const [expanded, setExpanded] = useState(() => {
        const first = references.find(ref => expressionTypes.has(ref.objectType));
        return first && first.objectType + '/' + first.path;
    });
    return <>
        <h2>{label} <small>{references.length}</small></h2>
        {!references.length && <p className="hint">No direct references found.</p>}
        {references.map(ref => {
            const key = ref.objectType + '/' + ref.path;
            const object = rowObjects.get(key);
            const open = expanded === key;
            const hasExpression = object && expressionTypes.has(object.type);
            const typeLabel = ref.objectType === 'CalculatedColumn' ? 'Calculated column' : ref.objectType;
            return <div className="column-reference" key={key}>
                <div>
                    <button className="column-reference-name" disabled={!object}
                        aria-expanded={hasExpression ? open : undefined}
                        onClick={() => hasExpression ? setExpanded(open ? undefined : key) : object && select(object)}>
                        <ObjectIcon type={ref.objectType} />
                        <span>{ref.objectName}</span><small>{typeLabel}</small>
                        {hasExpression && <ChevronRight size={14} />}
                    </button>
                    {hasExpression && <button aria-label={'Open ' + ref.objectName} title={'Open ' + ref.objectName}
                        onClick={() => select(object)}><ArrowUpRight size={15} /></button>}
                </div>
                {open && object && <ExpressionPreview object={object} column={column} {...read} />}
            </div>;
        })}
    </>;
}

function TableColumns({ table, column, values, select, ...read }: ReadProps &
    Pick<ColumnProps, 'table' | 'column' | 'values' | 'select'>) {
    const { data, error } = useObject<ColumnRow[]>(read, table.path + '/Columns');
    if (!data) return <ReadStatus error={error} />;
    return <>
        <h2>{table.name} <small>{data.length} columns</small></h2>
        <div className="column-grid"><table aria-label="Table columns">
            <thead><tr><th>Column</th><th>Data type</th><th>Visibility</th></tr></thead>
            <tbody>{data.map(row => {
                const active = row.id === column.id;
                const hidden = active && values?.isHidden != null ? values.isHidden === 'true' : row.isHidden;
                return <tr key={row.id} aria-current={active || undefined}>
                    <td><button onClick={() => select(row)}>
                        <ObjectIcon type={row.type} />{row.name}
                    </button></td>
                    <td>{active ? values?.dataType ?? row.dataType : row.dataType}</td>
                    <td>{hidden ? 'Hidden' : 'Visible'}</td>
                </tr>;
            })}</tbody>
        </table></div>
    </>;
}

const views = ['Usage', 'Data preview', 'Table columns'] as const;

export function ColumnWorkspace({ table, column, session, status, capabilities, refresh, disabled,
    detail, values, deps, error, select, objects }: ColumnProps) {
    const [view, setView] = useState<typeof views[number]>('Usage');
    const rowObjects = useMemo(() => new Map(objects.map(o => [o.type + '/' + o.path, o])), [objects]);
    const read = { session, version: status?.version };
    const relationships = deps?.downstream.filter(ref => ref.objectType === 'Relationship') ?? [];
    const usedBy = deps?.downstream.filter(ref => ref.objectType !== 'Relationship') ?? [];
    return <section className="column-workspace" aria-label="Column workspace">
        <nav aria-label="Column views">{views.map(name =>
            <button key={name} onClick={() => setView(name)} aria-pressed={name === view}>{name}</button>)}</nav>
        {view === 'Usage' && (!deps ? <ReadStatus error={error} /> : <>
            <h2>Relationships <small>{relationships.length}</small></h2>
            {relationships.length ? <RelationshipRows references={relationships} selected={table.name + bracketed(column.name)}
                select={select} {...read} /> :
                <p className="hint">This column is not part of a relationship.</p>}
            {deps.upstream.length > 0 && <References label="Uses" references={deps.upstream}
                rowObjects={rowObjects} column={column} select={select} {...read} />}
            <References label="Used by" references={usedBy} rowObjects={rowObjects} column={column} select={select} {...read} />
        </>)}
        {view === 'Data preview' && detail && <TableData table={table.name} session={session} status={status}
            capabilities={capabilities} disabled={disabled} refresh={refresh}
            column={{ name: column.name, format: values?.formatString ?? String(detail.properties.formatString ?? '') }} />}
        {view === 'Table columns' && <TableColumns table={table} column={column} values={values} select={select} {...read} />}
    </section>;
}
