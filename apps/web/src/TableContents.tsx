import { useMemo, useState } from 'react';
import { EyeOff, Search } from 'lucide-react';
import { ObjectIcon } from './Explorer';
import { RelationshipList } from './Relationships';
import { searchObjects } from './modelSearch';
import type { ReadProps } from './modelRead';
import type { ModelObject } from './session';

export function TableContents({ table, objects, select, ...read }: ReadProps & {
    table: ModelObject; objects: ModelObject[]; select(object: ModelObject): void;
}) {
    const [relationships, setRelationships] = useState(false);
    const [query, setQuery] = useState('');
    const [kind, setKind] = useState('');
    const [limit, setLimit] = useState(100);
    const children = useMemo(() => objects.filter(o => o.path.startsWith(table.path + '/')), [objects, table]);
    const shown = useMemo(() => searchObjects(children.filter(o => !kind || o.type === kind), query), [children, kind, query]);
    return <section className="column-workspace table-contents" aria-label="Table contents">
        <nav aria-label="Table views">
            <button aria-pressed={!relationships} onClick={() => setRelationships(false)}>Fields</button>
            <button aria-pressed={relationships} onClick={() => setRelationships(true)}>Relationships</button>
        </nav>
        {relationships ? <RelationshipList {...read} table={table} objects={objects} select={select} /> : <>
            <div className="relations-tools">
                <div className="search"><Search size={14} />
                    <input type="search" aria-label="Filter table fields" placeholder="Filter fields"
                        value={query} onChange={event => { setQuery(event.target.value); setLimit(100); }} />
                </div>
                <select aria-label="Field type" value={kind} onChange={event => { setKind(event.target.value); setLimit(100); }}>
                    <option value="">All types</option>
                    {[...new Set(children.map(c => c.type))].sort().map(type =>
                        <option key={type} value={type}>{type === 'CalculatedColumn' ? 'Calculated column' : type}</option>)}
                </select>
                <span className="hint" role="status">{shown.length} of {children.length}</span>
            </div>
            {!shown.length ? <p className="hint">{children.length ? 'No matching fields' : 'No fields in this table'}</p> :
                <div className="column-grid"><table>
                    <thead><tr><th>Name</th><th>Type</th><th>Display folder</th></tr></thead>
                    <tbody>{shown.slice(0, limit).map(object =>
                        <tr key={object.id}>
                            <td><button onClick={() => select(object)} title={'Inspect ' + object.path}>
                                <ObjectIcon type={object.type} />{object.name}
                                {object.isHidden && <EyeOff size={13} aria-label="Hidden" />}
                            </button></td>
                            <td>{object.dataType || object.type}</td>
                            <td>{object.displayFolder || '—'}</td>
                        </tr>)}</tbody>
                </table></div>}
            {shown.length > limit && <button onClick={() => setLimit(n => n + 100)}>Show more fields</button>}
        </>}
    </section>;
}
