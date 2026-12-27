import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CornerDownLeft, Ellipsis, History, Search, Zap } from 'lucide-react';
import { searchObjects } from './modelSearch';
import { ObjectIcon } from './Explorer';
import type { ModelObject, QueryLogItem } from './session';
import type { ObjectCommand } from './ExplorerMenu';
import './quick-access.css';

const actionsKey = navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl+K';

export type QuickMode = 'Objects' | 'Actions' | 'Query history';
const modes: QuickMode[] = ['Objects', 'Actions', 'Query history'];
export interface Action {
    label: string;
    detail?: string;
    shortcut?: string;
    execute(): void;
}
interface Entry extends Action { id: string; object?: ModelObject; Icon?: ObjectCommand['Icon'] }

export function QuickAccess({ initial, objects, recentIds, actions, log, navigate, commandsFor, openQuery, close }: {
    initial: QuickMode; objects: ModelObject[]; recentIds: string[]; actions: Action[];
    commandsFor(object: ModelObject): ObjectCommand[];
    log: QueryLogItem[]; navigate(object: ModelObject): void; openQuery(entry: QueryLogItem): void; close(): void;
}) {
    const [mode, setMode] = useState<QuickMode>(initial);
    const [search, setSearch] = useState('');
    const [index, setIndex] = useState(0);
    const [context, setContext] = useState<{ id: string; search: string; index: number }>();
    const target = context && objects.find(o => o.id === context.id);
    const ref = useRef<HTMLDialogElement>(null);
    const input = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        input.current?.focus();
        return () => dialog.close();
    }, []);
    const entries = useMemo((): Entry[] => {
        const words = search.toLowerCase().trim().split(/\s+/);
        function matches(text: string) { return words.every(w => text.toLowerCase().includes(w)); }
        if (context) {
            if (!target) return [];
            return commandsFor(target).filter(c => !c.disabled && matches(c.label)).map(c => ({ ...c, id: c.label }));
        }
        if (mode === 'Actions') {
            return actions.filter(a => matches(a.label + ' ' + (a.detail ?? ''))).map(a => ({ ...a, id: a.label }));
        }
        if (mode === 'Query history') {
            return log.filter(item => matches([item.query, item.client, item.database].join(' '))).map(item => {
                const time = new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                const count = item.rows + (item.truncated ? '+' : '') + (item.rows === 1 ? ' row' : ' rows');
                return {
                    id: String(item.id), label: item.query.trim().replace(/\s+/g, ' '),
                    detail: [time, item.client, item.database, count, item.durationMs != null && item.durationMs + ' ms'].filter(Boolean).join(' · '),
                    execute: () => openQuery(item),
                };
            });
        }
        const byId = new Map(objects.map(o => [o.id, o]));
        const recent = [...new Set(recentIds)].map(id => byId.get(id)).filter(o => o !== undefined);
        const list = search.trim() ? searchObjects(objects, search) : [...new Set([...recent, ...objects])];
        return list.slice(0, 100).map(o => ({
            id: o.id, label: o.type === 'Model' ? 'Model properties' : o.name, object: o,
            detail: o.type + ' · ' + o.path, execute: () => navigate(o),
        }));
    }, [mode, search, actions, log, objects, recentIds, navigate, openQuery, commandsFor, target, context]);
    const current = Math.min(index, Math.max(entries.length - 1, 0));
    useLayoutEffect(() => {
        ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    }, [current, search, mode, context]);
    function choose(entry: Entry) {
        close();
        entry.execute();
    }
    function enterActions(index: number) {
        const object = entries[index]?.object;
        if (!object) return;
        setContext({ id: object.id, search, index });
        setIndex(0);
        setSearch('');
        input.current?.focus();
    }
    function back() {
        if (!context) { close(); return; }
        setContext(undefined);
        setSearch(context.search);
        setIndex(context.index);
        input.current?.focus();
    }
    function change(next: QuickMode) {
        setMode(next);
        setIndex(0);
        setSearch('');
        input.current?.focus();
    }
    const actionLabel = target ? 'Actions for ' + target.path : 'Object actions';
    const empty = context && !target ? 'This object is no longer available.' : mode === 'Query history' && !log.length ? 'Completed queries in this session will appear here.' : 'No matches';
    return <dialog ref={ref} className="quick-access" aria-label="Quick access"
        onCancel={event => { event.preventDefault(); back(); }}
        onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="quick-search">
            {context ? <button aria-label="Back to objects" onClick={back}><ArrowLeft size={16}/></button> : <Search size={18} />}
            <input ref={input} role="combobox" aria-label={context ? 'Filter object actions' : 'Search ' + mode.toLowerCase()} autoComplete="off"
                aria-expanded="true" aria-controls="quick-list" aria-autocomplete="list"
                aria-activedescendant={entries.length ? 'quick-' + current : undefined}
                value={search} placeholder={context ? 'Filter actions' : mode === 'Query history' ? 'Find a query, author or database' :
                    mode === 'Objects' ? 'Go to a table, column, measure or other object' : 'Find an action'}
                onChange={event => { setSearch(event.target.value); setIndex(0); }}
                onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    const key = event.key;
                    if ((event.metaKey || event.ctrlKey) && !event.altKey && key.toLowerCase() === 'k') {
                        event.preventDefault();
                        if (context) back();
                        else enterActions(current);
                        return;
                    }
                    if (context && !search && key === 'Backspace') { event.preventDefault(); back(); return; }
                    if (key === 'ArrowDown' || key === 'ArrowUp') {
                        event.preventDefault();
                        if (entries.length) setIndex((current + (key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length);
                    }
                    if (!context && key === 'Tab') {
                        event.preventDefault();
                        change(modes[(modes.indexOf(mode) + (event.shiftKey ? -1 : 1) + modes.length) % modes.length]);
                    }
                    if (key === 'Enter' && entries[current]) { event.preventDefault(); choose(entries[current]); }
                }} />
            <button onClick={back} aria-label={context ? 'Return to results' : 'Close quick access'}>Esc</button>
        </div>
        {context ? <div className="quick-context">
            {target && <ObjectIcon type={target.type}/>}<span title={actionLabel}>{actionLabel}</span>
        </div> : <div className="quick-modes">
            {modes.map(name => <button key={name} onClick={() => change(name)} aria-pressed={name === mode}>{name}</button>)}
        </div>}
        <div id="quick-list" role="listbox" aria-label={context ? actionLabel : mode}>
            {entries.map((entry, i) => <div className="quick-entry" role="presentation" key={entry.id}>
                <button tabIndex={-1} role="option" aria-selected={current === i}
                    title={entry.object?.path ?? entry.label} id={'quick-' + i} onClick={() => choose(entry)}
                    onContextMenu={event => { event.preventDefault(); enterActions(i); }}>
                    {entry.object ? <ObjectIcon type={entry.object.type} /> : entry.Icon ? <entry.Icon size={15}/> :
                        mode === 'Actions' ? <Zap size={15} /> : <History size={15} />}
                    <span>{entry.label}{entry.detail && <small>{entry.detail}</small>}</span>
                    {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
                    {i === current && !entry.object && <CornerDownLeft size={14} />}
                </button>
                {entry.object && <button className="entry-actions" tabIndex={-1}
                    aria-label={'Actions for ' + entry.object.path} title={'Actions (' + actionsKey + ')'}
                    onClick={() => enterActions(i)}><Ellipsis size={16}/></button>}
            </div>)}
            {!entries.length && <p className="hint">{empty}</p>}
        </div>
        <div className="quick-keys">
            <span>↑ ↓ Navigate</span>{context ? <span>Esc Back</span> : <span>Tab Switch list</span>}
            {mode === 'Query history' && <span>In memory for this session</span>}
            {entries[current]?.object && <button onClick={() => enterActions(current)}>Actions <kbd>{actionsKey}</kbd></button>}
            <span><ArrowRight size={13} />{mode === 'Query history' ? 'Open in new tab' : mode === 'Objects' && !context ? 'Go to object' : 'Run action'}</span>
        </div>
    </dialog>;
}
