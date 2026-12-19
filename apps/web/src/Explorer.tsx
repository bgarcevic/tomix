import { tablePath } from './session';
import { daxDragType, canInsertReference } from './daxQueries';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Calculator,
    ChevronDown,
    ChevronRight,
    Columns3,
    FileCode2,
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
import { ExplorerTableMenu, type TableAction, type TableActionAvailability, type TableMenuAnchor } from './ExplorerTableMenu';
export type { TableAction } from './ExplorerTableMenu';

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
    onTableAction(action: TableAction, table: ModelObject): void;
    newObject(): void;
    disabled: boolean;
    bulkIds?: Set<string>;
    toggleMeasure?(o: ModelObject): void;
    insertReference?(o: ModelObject): void;
}) {
    const [search, setSearch] = useState('');
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [menu, setMenu] = useState<TableMenuAnchor | null>(null);
    const closeMenu = useCallback(() => setMenu(null), []);
    const input = useRef<HTMLInputElement>(null);
    const tables = useMemo(
        () => objects.filter((n) => n.type === 'Table').sort((a, b) => a.name.localeCompare(b.name)),
        [objects],
    );
    const menuTable = menu && tables.find(table => table.id === menu.tableId);
    useEffect(() => {
        if (menu && (!menu.opener.isConnected || !menuTable || disabled)) closeMenu();
    }, [menu, menuTable, search, disabled, closeMenu]);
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
        if (!selected || selected.type === 'Model') return;
        const category = modelGroup[selected.type];
        const table = tablePath(selected.path);
        const children = tableGroup[selected.type] || selected.type;
        const ancestors = category ? [`model:${category}`] : [table, `${table}/${children}`];
        setOpen((old) => new Set([...old, ...ancestors]));
    }, [selected?.id, selected?.path]);
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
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
    const needle = search.toLocaleLowerCase().trim();
    const matches = needle
        ? objects.filter(
              (o) =>
                  o.path.toLocaleLowerCase().includes(needle) || o.name.toLocaleLowerCase().includes(needle),
          )
        : [];
    if (root && needle && 'model properties'.includes(needle)) matches.unshift(root);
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
    const tableRow = (table: ModelObject, inSearch = false) => {
        const selectedRow = selected?.id === table.id;
        const hasMenu = menu?.tableId === table.id;
        const actionsLabel = `Actions for ${table.name}`;
        function openAtButton(opener: HTMLButtonElement) {
            const rect = opener.getBoundingClientRect();
            setMenu({ tableId: table.id, opener, x: rect.left, y: rect.bottom + 3, above: rect.top - 3 });
        }
        return <div key={table.id} className={'table-row' + (selectedRow ? ' selected' : '')}
            onContextMenu={event => {
                event.preventDefault();
                if (disabled) return;
                const button = event.target instanceof Element ? event.target.closest('button') : null;
                const opener = button ?? event.currentTarget.querySelector<HTMLButtonElement>('.table-name, .object-row');
                if (!opener) return;
                setMenu({ tableId: table.id, opener, x: event.clientX, y: event.clientY, above: event.clientY });
            }}
            onKeyDown={event => {
                if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
                event.preventDefault();
                if (!disabled && event.target instanceof HTMLButtonElement) openAtButton(event.target);
            }}>
            {!inSearch && <button className="expander" onClick={() => toggle(table.path)}
                aria-label={`${open.has(table.path) ? 'Collapse' : 'Expand'} ${table.name}`}
                aria-expanded={open.has(table.path)}>
                {open.has(table.path) ? <ChevronDown /> : <ChevronRight />}
            </button>}
            <button className={inSearch ? 'object-row' : 'table-name'} disabled={disabled}
                aria-current={selectedRow ? 'true' : undefined} title={table.path} onClick={() => select(table)}
                {...queryProps(table)}>
                <Table2 size={16} /><span>{table.name}{inSearch && <small>{table.path}</small>}</span>
            </button>
            <button className="table-action-trigger" disabled={disabled} aria-label={actionsLabel} title={actionsLabel}
                aria-haspopup="menu" aria-expanded={hasMenu} aria-controls={hasMenu ? 'explorer-table-actions' : undefined}
                onClick={event => { if (hasMenu) closeMenu(); else openAtButton(event.currentTarget); }}>
                <MoreHorizontal size={16} aria-hidden="true" />
            </button>
        </div>;
    };
    const row = (o: ModelObject, inSearch = false) => {
        const selectable = o.type === 'Measure' && !!toggleMeasure;
        const active = bulkIds?.size ? bulkIds.has(o.id) : selected?.id === o.id;
        const isRoot = o.type === 'Model';
        const title = isRoot ? 'Properties' : selectable ? `${o.path} · ${modifier}-click to select multiple measures` : o.path;
        return (
            <button
                key={o.id}
                title={title}
                {...queryProps(o)}
                aria-pressed={selectable ? active : undefined}
                aria-current={!selectable && active ? 'true' : undefined}
                disabled={disabled}
                className={'object-row' + (active ? ' selected' : '') + (isRoot && !inSearch ? ' model-properties-link' : '')}
                onKeyDown={(event) => {
                    if (selectable && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                        event.preventDefault();
                        toggleMeasure(o);
                    }
                }}
                onClick={(event) => {
                    if (selectable && (event.metaKey || event.ctrlKey)) toggleMeasure(o);
                    else select(o);
                }}
            >
                <ObjectIcon type={o.type} />
                <span>
                    {isRoot ? 'Properties' : o.name}
                    {inSearch && <small>{isRoot ? 'Model' : o.path}</small>}
                </span>
            </button>
        );
    };
    return (
        <aside className="explorer">
            <div className="explorer-head">
                <div className="title-row">
                    {dockHandle}<h2>Model explorer</h2>
                    <span className="explorer-add">
                        <button
                            className="side-icon"
                            aria-label="New object"
                            title="New object"
                            onClick={newObject}
                            disabled={disabled}
                        >
                            <Plus size={16} />
                            New object
                        </button>
                    </span>
                </div>
                <label className="search">
                    <Search size={16} />
                    <input
                        aria-label="Search objects"
                        ref={input}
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
                </label>
            </div>
            <div className="tree-scroll">
                {needle ? (
                    <>
                        <div className="tree-section">
                            <span>Search results</span>
                            <span>{matches.length}</span>
                        </div>
                        {matches.slice(0, 200).map((o) => o.type === 'Table' ? tableRow(o, true) : row(o, true))}
                        {matches.length === 0 && <p className="tree-empty">No matching objects</p>}
                        {matches.length > 200 && <p className="tree-empty">Showing the first 200 matches</p>}
                    </>
                ) : (
                    <>
                        <div className="tree-section">Model</div>
                        {root && row(root)}
                        {Array.from(groups.model, ([category, items]) => {
                            const key = `model:${category}`;
                            return (
                                <div key={key}>
                                    <button
                                        className="folder"
                                        onClick={() => toggle(key)}
                                        aria-expanded={open.has(key)}
                                    >
                                        {open.has(key) ? (
                                            <ChevronDown size={12} />
                                        ) : (
                                            <ChevronRight size={12} />
                                        )}
                                        <ObjectIcon
                                            type={
                                                items[0]?.type ??
                                                (category === 'Relationships' ? 'Relationship' : 'Expression')
                                            }
                                        />
                                        {category}
                                        <small>{items.length}</small>
                                    </button>
                                    {open.has(key) && (
                                        <div className="tree-leaves">
                                            {items.length > 0 ? (
                                                items.map((o) => row(o))
                                            ) : (
                                                <p className="tree-empty">
                                                    No {category.toLowerCase()} in this model.
                                                </p>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                        <div className="tree-section">
                            <span>Tables</span>
                            <span>{tables.length}</span>
                        </div>
                        {tables.map((t) => {
                            const children = groups.children.get(t.path)!;
                            return (
                                <div key={t.id} className="table-node">
                                    {tableRow(t)}
                                    {open.has(t.path) &&
                                        Array.from(children, ([group, list]) => {
                                            const key = `${t.path}/${group}`;
                                            return (
                                                <div className="tree-group" key={key}>
                                                    <button
                                                        className="folder"
                                                        onClick={() => toggle(key)}
                                                        aria-expanded={open.has(key)}
                                                    >
                                                        {open.has(key) ? (
                                                            <ChevronDown size={12} />
                                                        ) : (
                                                            <ChevronRight size={12} />
                                                        )}
                                                        <FolderClosed size={14} />
                                                        {group}
                                                        <small>{list.length}</small>
                                                    </button>
                                                    {open.has(key) && (
                                                        <div className="tree-leaves">
                                                            {list.map((o) => row(o))}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                </div>
                            );
                        })}
                    </>
                )}
            </div>
            {menu && menuTable && !disabled && <ExplorerTableMenu anchor={menu} table={menuTable}
                available={tableActions(menuTable)} close={closeMenu} perform={onTableAction} />}
        </aside>
    );
}
