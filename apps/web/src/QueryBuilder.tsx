import { useMemo, useState } from 'react';
import { Check, Filter, Plus, Search, X } from 'lucide-react';
import { buildDax, emptySpec, fieldKind, fieldsFor, type Field, type Operator, type Predicate, type QuerySpec } from './buildDax';
import { ObjectIcon } from './Explorer';
import { Modal } from './Inspector';
import { searchObjects } from './modelSearch';
import type { ModelObject } from './session';
import './query-builder.css';

function FilterRow({ field, filter, change, remove }: {
    field?: Field; filter: Predicate; change(edit: Partial<Predicate>): void; remove(): void;
}) {
    const kind = field && fieldKind(field);
    const label = field?.path ?? 'Removed field';
    const value = {
        'aria-label': 'Value for ' + label,
        value: filter.value,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => change({ value: event.target.value }),
    };
    return <div className="builder-condition">
        <span title={label}>{label}</span>
        {field && <>
            <select aria-label={'Operator for ' + label} value={filter.op}
                onChange={event => change({ op: event.target.value as Operator })}>
                <option value="==">Equals</option>
                <option value="<>">Does not equal</option>
                {kind === 'text' && <option value="contains">Contains</option>}
                {kind !== 'boolean' && <>
                    <option value=">">Greater than</option>
                    <option value=">=">At least</option>
                    <option value="<">Less than</option>
                    <option value="<=">At most</option>
                </>}
                <option value="blank">Is blank</option>
                <option value="set">Is not blank</option>
            </select>
            {filter.op !== 'blank' && filter.op !== 'set' && (kind === 'boolean'
                ? <select {...value}><option value="">Choose…</option><option value="true">True</option><option value="false">False</option></select>
                : <input {...value} type={kind === 'date' ? 'date' : 'text'} placeholder={kind === 'number' ? 'Number' : 'Value'} />)}
        </>}
        <button aria-label={'Remove filter on ' + label} onClick={remove}><X size={14} /></button>
    </div>;
}

export function QueryBuilder({ objects, initial, close, open }: {
    objects: ModelObject[]; initial?: QuerySpec; close(): void; open(query: string, spec: QuerySpec): void;
}) {
    const [spec, setSpec] = useState(initial ?? emptySpec);
    const [search, setSearch] = useState('');
    const [limit, setLimit] = useState(100);
    const fields = useMemo(() => fieldsFor(objects), [objects]);
    const byId = useMemo(() => new Map(fields.map(field => [field.id, field])), [fields]);
    const matches = useMemo(() => searchObjects(fields, search), [fields, search]);
    const generated = useMemo(() => buildDax(spec, byId), [spec, byId]);
    const groups = spec.fields.filter(id => byId.get(id)?.type !== 'Measure');
    const measures = spec.fields.filter(id => byId.get(id)?.type === 'Measure');
    const patch = (change: Partial<QuerySpec>) => setSpec({ ...spec, ...change });

    function toggleField(id: string) {
        if (spec.fields.includes(id)) {
            patch({ fields: spec.fields.filter(f => f !== id), sort: spec.sort === id ? '' : spec.sort });
        } else patch({ fields: [...spec.fields, id] });
    }
    function chips(label: string, ids: string[]) {
        if (!ids.length) return null;
        return <div className="builder-chips">
            <h3>{label}</h3>
            {ids.map(id => {
                const f = byId.get(id);
                const name = f?.path ?? 'Removed field';
                return <button key={id} onClick={() => toggleField(id)} title={'Remove ' + name} aria-label={'Remove ' + name}>
                    <span>{f?.ref ?? name}</span><X size={13} />
                </button>;
            })}
        </div>;
    }
    return <Modal title="Query builder" close={close}>
        <div className="builder-body">
            <section aria-label="Available fields" className="builder-fields">
                <div className="search">
                    <Search size={14} />
                    <input autoFocus aria-label="Search fields" placeholder="Search fields" value={search}
                        onChange={e => { setSearch(e.target.value); setLimit(100); }}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && matches[0]) toggleField(matches[0].id);
                            if (e.key === 'Escape' && search) { e.preventDefault(); setSearch(''); }
                        }} />
                    {search && <button aria-label="Clear field search" onClick={() => setSearch('')}><X size={14} /></button>}
                </div>
                <div className="builder-list" key={search}>
                    {matches.slice(0, limit).map(f => {
                        const checked = spec.fields.includes(f.id);
                        const ToggleIcon = checked ? Check : Plus;
                        return <div key={f.id}>
                            <button onClick={() => toggleField(f.id)} aria-pressed={checked}
                                title={f.path} aria-label={(checked ? 'Deselect ' : 'Add ') + f.path}>
                                <ObjectIcon type={f.type} />
                                <span>{f.name}<small>{f.table}{f.isHidden ? ' · Hidden' : ''}</small></span>
                                <ToggleIcon size={15} />
                            </button>
                            {f.type !== 'Measure' && <button aria-label={'Filter by ' + f.path} title={'Filter by ' + f.path}
                                onClick={() => patch({ filters: [...spec.filters, { id: f.id, op: '==', value: '' }] })}>
                                <Filter size={13} />
                            </button>}
                        </div>;
                    })}
                    {matches.length > limit && <button onClick={() => setLimit(limit + 100)}>Show more fields</button>}
                    {!matches.length && <p className="hint">No matching fields</p>}
                </div>
            </section>
            <section className="builder-output" aria-label="Query design">
                {chips('Group by', groups)}
                {chips('Measures', measures)}
                {spec.filters.length > 0 && <div>
                    <h3>Filters</h3>
                    {spec.filters.map((filter, index) => <FilterRow key={index} filter={filter} field={byId.get(filter.id)}
                        change={edit => patch({ filters: spec.filters.map((f, i) => i === index ? { ...f, ...edit } : f) })}
                        remove={() => patch({ filters: spec.filters.filter((_, i) => i !== index) })} />)}
                </div>}
                {groups.length > 0 && <div className="builder-sort">
                    <label>Sort by<select aria-label="Sort by" value={spec.sort || groups[0]} onChange={e => patch({ sort: e.target.value })}>
                        {[...groups, ...measures].map(id => <option value={id} key={id}>
                            {byId.get(id)?.type === 'Measure' ? byId.get(id)?.name : byId.get(id)?.path}
                        </option>)}
                    </select></label>
                    <label>Direction<select aria-label="Direction" value={spec.direction} onChange={e => patch({ direction: e.target.value as QuerySpec['direction'] })}>
                        <option value="ASC">Ascending</option><option value="DESC">Descending</option>
                    </select></label>
                    <label>Rows<input aria-label="Rows" type="number" min={1} max={1000} value={spec.rows} onChange={e => patch({ rows: e.target.value })} /></label>
                </div>}
                <div className="builder-preview">
                    <h3>Generated DAX</h3>
                    {generated.text ? <pre aria-label="Generated DAX">{generated.text}</pre>
                        : <div className="builder-empty" role="status">
                            <p>{generated.problem}</p>
                            {!spec.fields.length && <p>Use the filter next to a column to limit the results.</p>}
                        </div>}
                    {generated.warning && <p className="builder-warning">{generated.warning}</p>}
                </div>
            </section>
        </div>
        <div className="dialog-actions">
            <button onClick={() => { setSpec(emptySpec); setSearch(''); }}>Reset builder</button>
            <button onClick={close}>Cancel</button>
            <button className="primary" disabled={!generated.text} onClick={() => generated.text && open(generated.text, spec)}>
                Open in new tab
            </button>
        </div>
    </Modal>;
}
