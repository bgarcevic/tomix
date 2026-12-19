import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CornerDownLeft, History, Search, Zap } from 'lucide-react';
import { searchObjects } from './modelSearch';
import { ObjectIcon } from './Explorer';
import type { ModelObject, QueryLogItem } from './session';
import './quick-access.css';

export type QuickMode = 'Objects' | 'Actions' | 'Query history';
const modes: QuickMode[] = ['Objects', 'Actions', 'Query history'];
export interface Action {
    label: string;
    detail?: string;
    shortcut?: string;
    execute(): void;
}
interface Entry extends Action { id: string; type?: string }

export function QuickAccess({ initial, objects, recentIds, actions, log, navigate, openQuery, close }: {
    initial: QuickMode; objects: ModelObject[]; recentIds: string[]; actions: Action[];
    log: QueryLogItem[]; navigate(object: ModelObject): void; openQuery(entry: QueryLogItem): void; close(): void;
}) {
    const [mode, setMode] = useState<QuickMode>(initial);
    const [search, setSearch] = useState('');
    const [index, setIndex] = useState(0);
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
            id: o.id, label: o.type === 'Model' ? 'Model properties' : o.name, type: o.type,
            detail: o.type + ' · ' + o.path, execute: () => navigate(o),
        }));
    }, [mode, search, actions, log, objects, recentIds, navigate, openQuery]);
    const current = Math.min(index, Math.max(entries.length - 1, 0));
    useLayoutEffect(() => {
        ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    }, [current, search, mode]);
    function choose(entry: Entry) {
        close();
        entry.execute();
    }
    function change(next: QuickMode) {
        setMode(next);
        setIndex(0);
        setSearch('');
        input.current?.focus();
    }
    const empty = mode === 'Query history' && !log.length ? 'Completed queries in this session will appear here.' : 'No matches';
    return <dialog ref={ref} className="quick-access" aria-label="Quick access"
        onCancel={event => { event.preventDefault(); close(); }}
        onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="quick-search">
            <Search size={18} />
            <input ref={input} role="combobox" aria-label={'Search ' + mode.toLowerCase()} autoComplete="off"
                aria-expanded="true" aria-controls="quick-list" aria-autocomplete="list"
                aria-activedescendant={entries.length ? 'quick-' + current : undefined}
                value={search} placeholder={mode === 'Query history' ? 'Find a query, author or database' :
                    mode === 'Objects' ? 'Go to a table, column, measure or other object' : 'Find an action'}
                onChange={event => { setSearch(event.target.value); setIndex(0); }}
                onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    const key = event.key;
                    if (key === 'ArrowDown' || key === 'ArrowUp') {
                        event.preventDefault();
                        if (entries.length) setIndex((current + (key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length);
                    }
                    if (key === 'Tab') {
                        event.preventDefault();
                        change(modes[(modes.indexOf(mode) + (event.shiftKey ? -1 : 1) + modes.length) % modes.length]);
                    }
                    if (key === 'Enter' && entries[current]) { event.preventDefault(); choose(entries[current]); }
                }} />
            <button onClick={close} aria-label="Close quick access">Esc</button>
        </div>
        <div className="quick-modes">
            {modes.map(name => <button key={name} onClick={() => change(name)} aria-pressed={name === mode}>{name}</button>)}
        </div>
        <div id="quick-list" role="listbox" aria-label={mode}>
            {entries.map((entry, i) => <button key={entry.id} tabIndex={-1} role="option" aria-selected={current === i}
                title={entry.label} id={'quick-' + i} onClick={() => choose(entry)}>
                {entry.type ? <ObjectIcon type={entry.type} /> : mode === 'Actions' ? <Zap size={15} /> : <History size={15} />}
                <span>{entry.label}{entry.detail && <small>{entry.detail}</small>}</span>
                {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
                {i === current && <CornerDownLeft size={14} />}
            </button>)}
            {!entries.length && <p className="hint">{empty}</p>}
        </div>
        <div className="quick-keys">
            <span>↑ ↓ Navigate</span><span>Tab Switch list</span>
            {mode === 'Query history' && <span>In memory for this session</span>}
            <span><ArrowRight size={13} />{mode === 'Query history' ? 'Open in new tab' : mode === 'Objects' ? 'Go to object' : 'Run action'}</span>
        </div>
    </dialog>;
}
