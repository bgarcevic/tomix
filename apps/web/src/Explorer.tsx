import { displayPaths, displayTree, searchObjects, type DisplayGroup } from './modelSearch';
import { tablePath } from './session';
import { daxDragType, canInsertReference } from './daxQueries';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Calculator,
    ChevronDown,
    ChevronRight,
    Columns3,
    EyeOff,
    FileCode2,
    ListFilter,
    ChevronsDownUp,
    FolderClosed,
    GitFork,
    ListTree,
    MoreHorizontal,
    Plus,
    Search,
    Settings2,
    Table2,
    X,
} from 'lucide-react';
import type { ModelObject } from './session';
import { ExplorerMenu, type TableAction, type TableActionAvailability, type MenuAnchor, type ObjectAction } from './ExplorerMenu';
export type { TableAction } from './ExplorerMenu';

const modelGroup: Record<string, string> = {
    Relationship: 'Relationships',
    Expression: 'Shared expressions',
    Role: 'Roles',
    RoleMember: 'Roles',
    TablePermission: 'Roles',
    Function: 'Functions',
    DataSource: 'Data sources',
    Perspective: 'Perspectives',
    Culture: 'Cultures',
};

const tableGroup: Record<string, string> = {
    Measure: 'Measures',
    Column: 'Columns',
    CalculatedColumn: 'Columns',
    Partition: 'Partitions',
    Hierarchy: 'Hierarchies',
    Level: 'Hierarchies',
    Kpi: 'KPIs',
    CalculationItem: 'Calculation items',
    Calendar: 'Calendars',
    RefreshPolicy: 'Refresh policy',
};

const icons: Record<string, typeof Calculator> = {
    Model: Settings2,
    Measure: Calculator,
    Table: Table2,
    Column: Columns3,
    CalculatedColumn: Columns3,
    Relationship: GitFork,
    Expression: FileCode2,
    Function: FileCode2,
};

export function ObjectIcon({ type, size = 15 }: { type: string; size?: number }) {
    const Icon = icons[type] ?? ListTree;
    return <Icon size={size} strokeWidth={1.6} aria-hidden />;
}

export function Explorer({
    dockHandle,
    root,
    objects,
    selected,
    select,
    tableActions,
    onTableAction,
    onObjectAction,
    drafts,
    kept,
    newObject,
    disabled,
    bulkIds,
    toggleMeasure,
    insertReference,
}: {
    dockHandle?: React.ReactNode;
    root?: ModelObject;
    objects: ModelObject[];
    selected?: ModelObject;
    select(o: ModelObject): void;
    tableActions(table: ModelObject): TableActionAvailability;
    kept(id: string): boolean;
    drafts: ReadonlyMap<string, unknown>;
    onObjectAction(action: ObjectAction, object: ModelObject): void;
    onTableAction(action: TableAction, table: ModelObject): void;
    newObject(): void;
    disabled: boolean;
    bulkIds?: Set<string>;
    toggleMeasure?(o: ModelObject): void;
    insertReference?(o: ModelObject): void;
}) {
    const [search, setSearch] = useState('');
    const [type, setType] = useState('');
    const [visibility, setVisibility] = useState('');
    const [folders, setFolders] = useState(false);
    const [types, setTypes] = useState(false);
    const [limit, setLimit] = useState(200);
    const tree = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [menu, setMenu] = useState<MenuAnchor | null>(null);
    const closeMenu = useCallback(() => setMenu(null), []);
    const input = useRef<HTMLInputElement>(null);
    const lastSelected = useRef<string | undefined>(undefined);
    const tables = useMemo(
        () => objects.filter((n) => n.type === 'Table').sort((a, b) => a.name.localeCompare(b.name)),
        [objects],
    );
    const menuObject = menu && objects.find(item => item.id === menu.id);
    const metadata = objects.some(o => o.isHidden !== undefined);
    const typeLabels = useMemo(() => new Map(objects.map(o => [o.type, modelGroup[o.type] ?? tableGroup[o.type] ?? (o.type === 'Table' ? 'Tables' : o.type)])), [objects]);
    useEffect(() => {
        if (menu && (!menu.opener.isConnected || !menuObject || disabled)) closeMenu();
    }, [menu, menuObject, search, disabled, closeMenu]);
    const groups = useMemo(() => {
        const children = new Map<string, Map<string, ModelObject[]>>(
            tables.map((table) => [table.path, new Map()]),
        );
        const model = new Map<string, ModelObject[]>([
            ['Relationships', []],
            ['Shared expressions', []],
        ]);
        for (const object of objects) {
            if (object.type === 'Table') continue;
            const category = modelGroup[object.type];
            const owner = !category && children.get(tablePath(object.path));
            const container = owner || model;
            const title = category || tableGroup[object.type] || object.type;
            const list = container.get(title);
            if (list) list.push(object);
            else container.set(title, [object]);
        }
        return { children, model };
    }, [tables, objects]);
    useEffect(() => {
        const prior = lastSelected.current;
        lastSelected.current = selected?.id;
        if (!selected || selected.type === 'Model') return;
        const category = modelGroup[selected.type];
        const table = tablePath(selected.path);
        const children = tableGroup[selected.type] || selected.type;
        const ancestors = category ? [`model:${category}`] : [table, `${table}/${children}`];
        if (folders && !category) {
            for (const path of displayPaths(selected)) {
                let key = ancestors[1];
                for (const name of path) {
                    key += '/' + name;
                    ancestors.push(key);
                }
            }
        }
        setOpen((old) => new Set([...old, ...ancestors]));
        // Navigation from a dependency, a check or history should reveal the target
        // even if the previous selection was made from a different filtered list.
        if (prior && prior !== selected.id && document.activeElement !== input.current &&
            filtering && !matches.slice(0, limit).some(item => item.id === selected.id)) resetFilters();
        const frame = requestAnimationFrame(() => {
            tree.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
        });
        return () => cancelAnimationFrame(frame);
    }, [selected?.id, selected?.path, selected?.displayFolder, folders]);
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (document.querySelector('dialog[open]')) return;
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                input.current?.focus();
                input.current?.select();
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);
    const toggle = (id: string) =>
        setOpen((old) => {
            const next = new Set(old);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    const filtering = !!(search.trim() || type || visibility);
    const matches = useMemo(() => {
        if (!filtering) return [];
        const filtered = objects.filter(o =>
            (!type || typeLabels.get(o.type) === type) && (!visibility || o.isHidden === (visibility === 'hidden')));
        if (root && !type && !visibility) filtered.unshift(root);
        return searchObjects(filtered, search);
    }, [objects, root, filtering, type, typeLabels, visibility, search]);
    function resetFilters() {
        setSearch('');
        setVisibility('');
        setType('');
    }
    useEffect(() => {
        setLimit(200);
        if (tree.current) tree.current.scrollTop = 0;
        // A selected search result can be far down the tree once filtering ends.
        // Wait for the expanded ancestors to render before restoring its position.
        if (!filtering) {
            const frame = requestAnimationFrame(() => tree.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' }));
            return () => cancelAnimationFrame(frame);
        }
    }, [search, visibility, type, filtering]);

    function moveFocus(event: React.KeyboardEvent, fromInput = false) {
        if (event.defaultPrevented || !tree.current || event.altKey || event.metaKey || event.ctrlKey) return;
        const key = event.key;
        if (key === 'Escape') {
            resetFilters();
            input.current?.focus();
            return;
        }
        if (fromInput && key === 'Enter' && filtering) {
            if (matches[0] && !disabled) select(matches[0]);
            return;
        }
        if (fromInput && key !== 'ArrowDown') return;
        if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
        const buttons = Array.from(tree.current.querySelectorAll<HTMLButtonElement>('.table-name, .folder, .object-row'));
        const current = event.target as HTMLButtonElement;
        const index = buttons.indexOf(current);
        if (!fromInput && index < 0) return;
        event.preventDefault();
        let next = index;
        if (key === 'Home') next = 0;
        if (key === 'End') next = buttons.length - 1;
        if (key === 'ArrowUp' && index === 0) return input.current?.focus();
        if (key === 'ArrowDown' || key === 'ArrowUp') next += key === 'ArrowDown' ? 1 : -1;
        if (key === 'ArrowLeft' || key === 'ArrowRight') {
            const toggle = current.matches('.folder') ? current :
                current.parentElement?.querySelector<HTMLButtonElement>('.expander');
            const expand = key === 'ArrowRight';
            if (toggle && toggle.getAttribute('aria-expanded') !== String(expand)) return toggle.click();
            if (!expand) {
                const parent = current.closest('.tree-leaves')?.previousElementSibling ??
                    current.parentElement?.closest('.tree-group')?.parentElement?.querySelector('.table-name');
                if (parent instanceof HTMLButtonElement) parent.focus();
                return;
            }
            if (toggle) next++;
        }
        buttons[next]?.focus();
    }
    const modifier = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
    function queryProps(object: ModelObject) {
        if (!insertReference || disabled || !canInsertReference(object)) return {};
        return {
            draggable: true,
            'aria-keyshortcuts': 'Alt+Enter',
            title: object.path + ' · Drag into the query or press ' + (modifier === '⌘' ? '⌥Enter' : 'Alt+Enter') + ' to insert',
            onDragStart(event: React.DragEvent<HTMLButtonElement>) {
                event.dataTransfer.effectAllowed = 'copy';
                event.dataTransfer.setData(daxDragType, object.id);
            },
            onKeyDownCapture(event: React.KeyboardEvent<HTMLButtonElement>) {
                if (event.altKey && event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    insertReference!(object);
                }
            },
        };
    }
    function row(o: ModelObject, inSearch = false) {
        const table = o.type === 'Table';
        const selectable = o.type === 'Measure' && !!toggleMeasure;
        const active = bulkIds?.size ? bulkIds.has(o.id) : selected?.id === o.id;
        const isRoot = o.type === 'Model';
        const title = isRoot ? 'Properties' : selectable ? o.path + ' · ' + modifier + '-click to select multiple measures' : o.path;
        const hasMenu = menu?.id === o.id;
        const actionsLabel = 'Actions for ' + o.path;
        const expanded = table && open.has(o.path);
        function openAtButton(opener: HTMLButtonElement) {
            const rect = opener.getBoundingClientRect();
            setMenu({ id: o.id, opener, x: rect.left, y: rect.bottom + 3, above: rect.top - 3 });
        }
        return <div key={o.id} className={(table ? 'table-row' : 'leaf-row') + (active ? ' selected' : '')}
            onContextMenu={event => {
                if (isRoot) return;
                event.preventDefault();
                const opener = event.target instanceof Element && event.target.closest('button');
                if (opener && !disabled) setMenu({ id: o.id, opener, x: event.clientX, y: event.clientY, above: event.clientY });
            }}
            onKeyDown={event => {
                if (isRoot || disabled || event.defaultPrevented) return;
                if (event.key === 'F2' && canInsertReference(o)) {
                    event.preventDefault();
                    onObjectAction('rename', o);
                } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                    event.preventDefault();
                    if (event.target instanceof HTMLButtonElement) openAtButton(event.target);
                }
            }}>
            {table && !inSearch && <button className="expander" onClick={() => toggle(o.path)}
                aria-label={(expanded ? 'Collapse ' : 'Expand ') + o.name} aria-expanded={expanded}>
                {expanded ? <ChevronDown /> : <ChevronRight />}
            </button>}
            <button title={title} {...queryProps(o)}
                aria-pressed={selectable ? active : undefined}
                aria-current={!selectable && active ? 'true' : undefined}
                disabled={disabled}
                className={table && !inSearch ? 'table-name' : 'object-row' + (isRoot && !inSearch ? ' model-properties-link' : '')}
                onKeyDown={event => {
                    if (selectable && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                        event.preventDefault();
                        toggleMeasure(o);
                    }
                }}
                onClick={event => {
                    if (selectable && (event.metaKey || event.ctrlKey)) toggleMeasure(o);
                    else if (event.detail === 2) onObjectAction('keep', o);
                    else select(o);
                }}>
                <ObjectIcon type={o.type} size={table ? 16 : 15} />
                <span>{isRoot ? 'Properties' : o.name}
                    {inSearch && <small>{isRoot ? 'Model' : o.path}</small>}
                </span>
                {types && o.dataType && <small className="field-type" aria-hidden="true">{o.dataType}</small>}
                {o.isHidden && <EyeOff size={13} className="field-hidden" aria-hidden="true"><title>Hidden</title></EyeOff>}
                {drafts.has(o.id) && <i className="pending-dot" aria-hidden="true" title="Unapplied draft" />}
            </button>
            {!isRoot && <button className="table-action-trigger" disabled={disabled} aria-label={actionsLabel} title={actionsLabel}
                aria-haspopup="menu" aria-expanded={hasMenu} aria-controls={hasMenu ? 'explorer-table-actions' : undefined}
                onClick={event => { if (hasMenu) closeMenu(); else openAtButton(event.currentTarget); }}>
                <MoreHorizontal size={16} aria-hidden="true" />
            </button>}
        </div>;
    }

    function branch(key: string, label: string, count: number, children: () => React.ReactNode, kind?: string) {
        const expanded = open.has(key);
        return <div key={key} className={kind ? 'model-group' : 'tree-group'}>
            <button className="folder" onClick={() => toggle(key)} aria-expanded={expanded} title={label}>
                {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {kind ? <ObjectIcon type={kind} /> : <FolderClosed size={14} />}
                <span>{label}</span><small>{count}</small>
            </button>
            {expanded && <div className="tree-leaves">{children()}</div>}
        </div>;
    }
    function renderFolders(group: DisplayGroup, prefix: string): React.ReactNode {
        return <>
            {[...group.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
                const key = prefix + '/' + name;
                return branch(key, name, child.count, () => renderFolders(child, key));
            })}
            {group.members.map(o => row(o))}
        </>;
    }
    return (
        <aside className="explorer">
            <div className="explorer-head">
                <div className="title-row">
                    {dockHandle}<h2>Model explorer</h2>
                    <button className="collapse-tree" aria-label="Collapse all" title="Collapse all"
                        onClick={() => { resetFilters(); setOpen(new Set()); }}><ChevronsDownUp size={15} /></button>
                    <span className="explorer-add">
                        <button
                            className="side-icon"
                            aria-label="New object"
                            title="New object"
                            onClick={newObject}
                            disabled={disabled}
                        >
                            <Plus size={16} />
                            <span>New object</span>
                        </button>
                    </span>
                </div>
                <div className="search">
                    <Search size={16} />
                    <input
                        aria-label="Search objects"
                        ref={input}
                        onKeyDown={event => moveFocus(event, true)}
                        placeholder="Search objects"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    {search ? (
                        <button aria-label="Clear search" onClick={() => setSearch('')}>
                            <X size={14} />
                        </button>
                    ) : (
                        <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd>
                    )}
                    <button popoverTarget="explorer-options" className="filter-trigger" aria-label="Explorer options"
                        title="Explorer options" data-filtered={!!(type || visibility)}><ListFilter size={16} /></button>
                </div>
                <div id="explorer-options" popover="auto" className="explorer-options">
                    <label>Object type
                        <select value={type} onChange={event => setType(event.target.value)}>
                            <option value="">All objects</option>
                            {[...new Set(typeLabels.values())].sort().map(label => <option key={label}>{label}</option>)}
                        </select>
                    </label>
                    {metadata && <>
                        <label>Visibility filter
                            <select value={visibility} onChange={event => setVisibility(event.target.value)}>
                                <option value="">All objects</option>
                                <option value="visible">Visible only</option>
                                <option value="hidden">Hidden only</option>
                            </select>
                        </label>
                        <label><input type="checkbox" checked={folders} onChange={event => setFolders(event.target.checked)} />
                            Group by display folder</label>
                        <label><input type="checkbox" checked={types} onChange={event => setTypes(event.target.checked)} />
                            Show data types</label>
                    </>}
                </div>
                {(type || visibility) && <div className="filter-summary">
                    <span>{[type, visibility === 'hidden' ? 'Hidden' : visibility === 'visible' ? 'Visible' : ''].filter(Boolean).join(' · ')}</span>
                    <button title="Clear filters" aria-label="Clear filters" onClick={resetFilters}><X size={14}/></button>
                </div>}
            </div>
            <div className="tree-scroll" ref={tree} onKeyDown={event => moveFocus(event)}>
                {filtering ? (
                    <>
                        <div className="tree-section">
                            <span>Search results</span>
                            <span>{matches.length}</span>
                        </div>
                        {matches.slice(0, limit).map(o => row(o, true))}
                        {!matches.length && <p className="tree-empty">No matching objects</p>}
                        {matches.length > limit && <button className="next-matches" onClick={() => setLimit(limit + 200)}>
                            Show {Math.min(200, matches.length - limit)} more</button>}
                    </>
                ) : (
                    <>
                        <div className="tree-section">Model</div>
                        {root && row(root)}
                        {Array.from(groups.model, ([category, items]) =>
                            branch('model:' + category, category, items.length, () => items.length
                                ? items.map(o => row(o))
                                : <p className="tree-empty">No {category.toLowerCase()} in this model.</p>,
                            items[0]?.type ?? (category === 'Relationships' ? 'Relationship' : 'Expression')))}
                        <div className="tree-section">
                            <span>Tables</span>
                            <span>{tables.length}</span>
                        </div>
                        {tables.map(t => <div key={t.id} className="table-node">
                            {row(t)}
                            {open.has(t.path) && Array.from(groups.children.get(t.path)!, ([group, list]) => {
                                const key = t.path + '/' + group;
                                return branch(key, group, list.length, () =>
                                    folders ? renderFolders(displayTree(list), key) : list.map(o => row(o)));
                            })}
                        </div>)}
                    </>
                )}
            </div>
            {menu && menuObject && !disabled && <ExplorerMenu anchor={menu} kept={kept(menuObject.id)} object={menuObject} hasDraft={drafts.has(menuObject.id)}
                available={menuObject.type === 'Table' ? tableActions(menuObject) : undefined}
                query={!!insertReference} onObjectAction={onObjectAction} close={closeMenu} perform={onTableAction} />}
        </aside>
    );
}
