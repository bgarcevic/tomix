import { useEffect, useRef, useState } from 'react';
import { type LucideIcon, ChevronRight, GitBranch, ListTree, RotateCcw, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { DependencyGraph, DependencyScope } from './DependencyGraph';
import { ObjectIcon } from './Explorer';
import { canRemove, objectLabel } from './CreateObject';
import { expressionField, propertyLabel, type Values } from './properties';
import { tablePath } from './session';
import type { Dependencies, Detail, ModelObject, Reference } from './session';

const relationshipOptions: Record<string, string[]> = {
    fromCardinality: ['Many', 'One'],
    toCardinality: ['One', 'Many'],
    crossFilteringBehavior: ['OneDirection', 'BothDirections', 'Automatic'],
    securityFilteringBehavior: ['OneDirection', 'BothDirections', 'None'],
    joinOnDateBehavior: ['DateAndTime', 'DatePartOnly'],
};
// Older hosts lack choice metadata. Offer the common model defaults plus the stored value.
const legacyModelOptions: Record<string, string[]> = {
    defaultMode: ['Import', 'DirectQuery'],
    defaultDataView: ['Full', 'Sample'],
};
const columnFormats: Record<string, string[]> = {
    DateTime: ['dd-mm-yyyy', 'yyyy-mm-dd', 'mm/dd/yyyy', 'dd mmm yyyy', 'yyyy-mm-dd hh:nn:ss'],
    Int64: ['0', '#,##0', '0%'],
    Double: ['#,##0.00', '0.00', '0.0%', '0.00%'],
    Decimal: ['#,##0.00', '0.00', '0.0%', '0.00%'],
};

function PropertyInput({
    field,
    detail,
    value,
    edit,
    disabled,
}: {
    field: string;
    detail: Detail;
    value: string;
    edit(field: string, value: string): void;
    disabled: boolean;
}) {
    const name = propertyLabel(field);
    const raw = detail.properties[field];
    const choices = detail.propertyChoices ?? (detail.type === 'Relationship' ? relationshipOptions :
        detail.type === 'Model' ? legacyModelOptions : undefined);
    const options = choices?.[field];
    const formats = field === 'formatString' && (detail.type === 'Column' || detail.type === 'CalculatedColumn')
        ? columnFormats[String(detail.properties.dataType)] : undefined;
    if (typeof raw === 'boolean')
        return (
            <label className="boolean-field">
                <input
                    type="checkbox"
                    disabled={disabled}
                    checked={value === 'true'}
                    onChange={(e) => edit(field, String(e.target.checked))}
                />
                {name}
            </label>
        );
    const props = {
        value,
        'aria-label': name,
        disabled,
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
            edit(field, e.target.value),
    };
    return (
        <label>
            {name}
            {formats ? (
                <>
                    <input {...props} className="mono" list="column-formats" placeholder="Default" />
                    <datalist id="column-formats">
                        {formats.map(format => <option key={format} value={format} />)}
                    </datalist>
                </>
            ) : options ? (
                <select {...props}>
                    {[...new Set([...options, String(raw ?? ''), value])].map((o) => (
                        <option key={o} value={o}>
                            {o || 'Unspecified'}
                        </option>
                    ))}
                </select>
            ) : field === 'description' ||
              field.toLowerCase().endsWith('expression') ||
              value.includes('\n') ? (
                <textarea {...props} rows={4} />
            ) : (
                <input
                    {...props}
                    type={typeof raw === 'number' ? 'number' : 'text'}
                    className={field === 'formatString' ? 'mono' : undefined}
                />
            )}
        </label>
    );
}

export function Inspector({
    dockHandle,
    focus,
    onFocused,
    selected,
    detail,
    values,
    changed,
    revert,
    edit,
    remove,
    disabled,
}: {
    dockHandle?: React.ReactNode;
    focus?: 'name' | 'filter';
    onFocused?(): void;
    selected?: ModelObject;
    detail?: Detail;
    values?: Values;
    changed: string[];
    revert(field: string): void;
    edit(field: string, value: string): void;
    remove?(): void;
    disabled: boolean;
}) {
    const [filter, setFilter] = useState('');
    const container = useRef<HTMLElement>(null);
    const search = useRef<HTMLInputElement>(null);
    const term = filter.trim().toLowerCase();
    const matches = (key: string) => !term || propertyLabel(key).toLowerCase().includes(term) || key.toLowerCase().includes(term);
    useEffect(() => { setFilter(''); }, [selected?.id]);
    useEffect(() => {
        if (!focus || !detail || selected?.id !== detail.id) return;
        if (focus === 'name' && filter) {
            setFilter('');
            return;
        }
        const input = focus === 'name' ? container.current?.querySelector<HTMLInputElement>('input[aria-label="Name"]') : search.current;
        (input ?? search.current)?.focus();
        input?.select();
        onFocused?.();
    }, [focus, detail, selected?.id, filter, onFocused]);
    const type = selected?.type;
    const writable = detail?.writableProperties ?? [];
    const centerField = detail && expressionField(detail);
    const isModel = type === 'Model';
    const isColumn = type === 'Column' || type === 'CalculatedColumn';
    const primary = (isModel ? [
        'compatibilityLevel', 'defaultMode', 'culture', 'sourceQueryCulture', 'collation', 'defaultDataView', 'description',
    ] : [
        'name',
        'displayFolder',
        'formatString',
        'description',
        ...(type === 'Relationship'
            ? [
                  'isActive',
                  'crossFilteringBehavior',
                  'fromCardinality',
                  'toCardinality',
                  'securityFilteringBehavior',
              ]
            : type === 'Expression'
              ? ['kind', 'remoteParameterName']
              : ['dataType', 'sourceColumn', 'mode', 'isHidden']),
    ]).filter((k) => writable.includes(k) && matches(k));
    const more = writable.filter((key) => key !== centerField && matches(key) && !primary.includes(key));
    const sourceFields: string[] = isColumn ? primary.filter(key => key === 'dataType' || key === 'sourceColumn') : [];
    const readOnly = detail
        ? Object.entries(detail.properties).filter(
              ([key, value]) => matches(key) && !writable.includes(key) && !(isModel && key === 'isHidden')
                  && ((value !== '' && value != null) || (isModel && ['culture', 'collation'].includes(key))),
          )
        : [];
    function field(key: string) {
        if (!detail || !values) return null;
        const modified = changed.includes(key);
        return <div key={key} className="property-field" data-modified={modified || undefined}>
            <PropertyInput field={key} detail={detail} value={values[key] ?? ''} edit={edit} disabled={disabled}/>
            {modified && <button className="revert-field" disabled={disabled} aria-label={'Revert ' + propertyLabel(key)}
                title="Restore the session value for this property"
                onClick={event => {
                    event.currentTarget.parentElement?.querySelector<HTMLElement>('input, textarea, select')?.focus();
                    revert(key);
                }}><RotateCcw size={13}/></button>}
        </div>;
    }
    return (
        <aside ref={container} className={'inspector' + (isModel ? ' model-properties' : '')} aria-label={isModel ? 'Model settings' : 'Object properties'}>
            {!isModel && <div className="inspector-title">
                {dockHandle ?? <SlidersHorizontal size={17} />}
                <h2>Properties</h2>
            </div>}
            {selected && detail && <div className="search property-search">
                <Search size={14} />
                <input ref={search} aria-label="Filter properties" placeholder="Filter properties" value={filter}
                    onChange={event => setFilter(event.target.value)} onKeyDown={event => {
                        if (event.key === 'Escape') {
                            event.preventDefault();
                            setFilter('');
                            event.currentTarget.blur();
                        }
                    }} />
                {filter ? <button aria-label="Clear property filter" onClick={() => { setFilter(''); search.current?.focus(); }}>
                    <X size={14} /></button> : <kbd>F4</kbd>}
            </div>}
            {selected && detail && (
                <div className={'inspector-body' + (isColumn ? ' column-properties' : '')} key={selected.id}>
                    {term && !primary.length && !more.length && !readOnly.length && !(type === 'Measure' && matches('homeTable')) &&
                        <p className="hint">No matching properties</p>}
                    {!term && !isModel && !isColumn && <div className="kind">
                        <ObjectIcon type={selected.type} size={14} />
                        {type === 'Expression' ? 'Shared expression' : selected.type}
                    </div>}
                    {primary.includes('name') && field('name')}
                    {type === 'Measure' && matches('homeTable') && (
                        <label>
                            Home table
                            <output>
                                <ObjectIcon type="Table" />
                                {tablePath(selected.path)}
                            </output>
                        </label>
                    )}
                    {primary.filter(key => key !== 'name' && !sourceFields.includes(key)).map(field)}
                    {sourceFields.length > 0 && <details className="inspector-group" open>
                        <summary>Data source</summary>
                        {sourceFields.map(field)}
                    </details>}
                    {more.length > 0 && (
                        <details className="inspector-group" key={term ? 'more-search' : 'more'} open={!!term || primary.length === 0 || undefined}>
                            <summary>More properties</summary>
                            {more.map(field)}
                        </details>
                    )}
                    {readOnly.length > 0 && (
                        <details className="inspector-group" key={term ? 'read-only-search' : 'read-only'} open={!!term || writable.length === 0 || undefined}>
                            <summary>Read-only properties</summary>
                            <dl className="props-list">
                                {readOnly.map(([key, value]) => (
                                    <div key={key}>
                                        <dt>{propertyLabel(key)}</dt>
                                        <dd>
                                            {value == null || value === '' ? 'Server default' :
                                                typeof value === 'object' ? JSON.stringify(value) : String(value)}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        </details>
                    )}
                    {!term && type && canRemove(type) && (
                        <button className="delete" onClick={remove} disabled={disabled}>
                            <Trash2 size={14} />
                            Delete {objectLabel(type).toLowerCase()}…
                        </button>
                    )}
                </div>
            )}
        </aside>
    );
}

export function DependencyPanel({
    name,
    deps,
    hasDrafts,
    select,
    error,
}: {
    name: string;
    deps?: Dependencies;
    hasDrafts: boolean;
    select(path: string): void;
    error: string;
}) {
    const [graphOpen, setGraphOpen] = useState(false);
    const list = (title: string, rows: Reference[] | undefined) => (
        <section>
            <div className="ref-title">
                {title}
                <span>{rows?.length ?? '–'}</span>
            </div>
            {rows?.length ? (
                rows.map((r, i) => (
                    <button
                        key={`${r.path}:${i}`}
                        className="reference"
                        onClick={() => select(r.path)}
                        title={r.path}
                    >
                        <ObjectIcon type={r.objectType} />
                        <span>{r.objectName}</span>
                        <ChevronRight size={13} />
                    </button>
                ))
            ) : (
                <div className="no-refs">{rows ? 'None' : 'Loading…'}</div>
            )}
        </section>
    );
    return (
        <div className="dependencies">
            <div className="section-title">
                <GitBranch size={16} />
                <h2>Dependencies</h2>
                {hasDrafts && <DependencyScope />}
                <button
                    className="graph-trigger"
                    disabled={!deps || !!error}
                    onClick={() => setGraphOpen(true)}
                >
                    View graph
                </button>
            </div>
            {error ? (
                <div className="hint" role="status">
                    {error}
                </div>
            ) : (
                <div className="dep-grid">
                    {list('Uses', deps?.upstream)}
                    {list('Used by', deps?.downstream)}
                </div>
            )}
            {graphOpen && deps && (
                <Modal title="Dependency graph" close={() => setGraphOpen(false)}>
                    <DependencyGraph
                        name={name}
                        deps={deps}
                        hasDrafts={hasDrafts}
                        inspect={(path) => {
                            setGraphOpen(false);
                            select(path);
                        }}
                    />
                    <div className="dialog-actions">
                        <button autoFocus onClick={() => setGraphOpen(false)}>
                            Close
                        </button>
                    </div>
                </Modal>
            )}
        </div>
    );
}

export function Modal({
    icon: Icon = ListTree,
    title,
    children,
    close,
}: {
    title: string;
    icon?: LucideIcon;
    children: React.ReactNode;
    close(): void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return (
        <dialog
            ref={ref}
            onCancel={(e) => {
                e.preventDefault();
                close();
            }}
            aria-label={title}
        >
            <div className="dialog-title">
                <Icon size={19} />
                <h2>{title}</h2>
            </div>
            {children}
        </dialog>
    );
}
