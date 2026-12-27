import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pin, X } from 'lucide-react';
import { EditorDocument } from './Editor';
import { ObjectIcon } from './Explorer';
import type { ModelObject } from './session';
import './object-tabs.css';

interface Slot {
    id: string;
    preview: boolean;
    document: EditorDocument;
}

// Only the most recent preview and explicitly kept objects own a Monaco model.
// Session IDs keep tabs stable through renames and disambiguate same-named fields.
export function useObjectTabs(objects: ModelObject[], root: ModelObject | undefined, selected: ModelObject | undefined) {
    const [slots, setSlots] = useState<Slot[]>([]);
    const byId = useMemo(() => {
        const map = new Map(objects.map(o => [o.id, o]));
        if (root) map.set(root.id, root);
        return map;
    }, [objects, root]);
    const id = selected?.id;
    const current = useMemo(() => {
        let next = slots;
        if (slots.some(s => s.id !== id && !byId.has(s.id))) next = slots.filter(s => s.id === id || byId.has(s.id));
        if (id && !next.some(s => s.id === id)) {
            next = [...next.filter(s => !s.preview), { id, preview: true, document: new EditorDocument() }];
        }
        return next;
    }, [id, slots, byId]);

    const mounted = useRef<Slot[]>([]);
    useLayoutEffect(() => {
        for (const old of mounted.current) {
            if (!current.some(s => s.document === old.document)) old.document.dispose();
        }
        mounted.current = current;
        if (current !== slots) setSlots(current);
    }, [current, slots]);
    useLayoutEffect(() => () => mounted.current.forEach(s => s.document.dispose()), []);

    const tabs = current.map(s => ({ ...s, object: s.id === id ? selected! : byId.get(s.id)! }));
    const active = tabs.findIndex(s => s.id === id);
    function keep(object: ModelObject) {
        setSlots(previous => {
            const found = previous.find(s => s.id === object.id);
            if (!found) return [...previous.filter(s => !s.preview), { id: object.id, preview: false, document: new EditorDocument() }];
            if (!found.preview) return previous;
            return previous.map(s => s.id === object.id ? { ...s, preview: false } : s);
        });
    }
    function close(index: number, select: (object: ModelObject) => boolean) {
        const neighbor = tabs[index + 1] ?? tabs[index - 1];
        if (index === active && neighbor && !select(neighbor.object)) return;
        // The last object reverts to a preview. Closing a tab never discards a draft.
        setSlots(tabs.length === 1 ? [{ ...current[0], preview: true }] : current.filter((_, i) => i !== index));
    }
    function adjacent(delta: number) {
        return tabs[(active + delta + tabs.length) % tabs.length]?.object;
    }
    return { tabs, active, adjacent, keep, close, document: tabs[active]?.document,
        visible: tabs.some(s => !s.preview), kept: (id: string) => tabs.some(s => s.id === id && !s.preview) };
}

export function ObjectTabs({ workspace, drafts, select, disabled }: {
    workspace: ReturnType<typeof useObjectTabs>;
    drafts: ReadonlyMap<string, unknown>;
    select(object: ModelObject): boolean;
    disabled: boolean;
}) {
    const { tabs, active, keep, close } = workspace;
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        ref.current?.querySelector('[aria-selected=true]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [active, tabs.length, tabs[active]?.id]);
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const { object } of tabs) {
        if (names.has(object.name)) repeated.add(object.name);
        names.add(object.name);
    }
    return <div ref={ref} className="object-tabs" role="tablist" aria-label="Open model objects">
        {tabs.map(({ id, object, preview }, i) => {
            const label = object.type === 'Model' ? 'Properties' : repeated.has(object.name) ? object.path : object.name;
            const dirty = drafts.has(id);
            const dismiss = () => close(i, select);
            return <div key={id} role="presentation" className={'object-tab' + (i === active ? ' active' : '')}
                onAuxClick={event => { if (!disabled && event.button === 1) dismiss(); }}>
                <button role="tab" tabIndex={i === active ? 0 : -1} disabled={disabled}
                    aria-selected={i === active} aria-label={label} aria-controls={i === active ? 'model-object' : undefined}
                    aria-description={[object.type, preview && 'Preview', dirty && 'Unapplied draft'].filter(Boolean).join(', ')}
                    title={object.path + (preview ? ' · Double-click to keep open' : '')}
                    onClick={() => select(object)} onDoubleClick={() => keep(object)}
                    onKeyDown={event => {
                        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
                            event.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length :
                            event.key === 'ArrowRight' ? (i + 1) % tabs.length : -1;
                        if (next !== -1) {
                            event.preventDefault();
                            if (select(tabs[next].object)) ref.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
                        } else if (event.key === 'Delete') {
                            event.preventDefault();
                            dismiss();
                            requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus());
                        }
                    }}>
                    <ObjectIcon type={object.type} size={14} />
                    {preview ? <em>{label}</em> : <span>{label}</span>}
                    {dirty && <i className="pending-dot" title="Unapplied draft" />}
                </button>
                {preview && <button className="keep-tab" disabled={disabled} title="Keep open" aria-label={'Keep open ' + label}
                    onClick={() => keep(object)}><Pin size={13}/></button>}
                <button className="close-tab" disabled={disabled} aria-label={'Close tab ' + label}
                    title={dirty ? 'Close tab and keep draft in Changes' : 'Close tab'}
                    onClick={dismiss}><X size={14}/></button>
            </div>;
        })}
    </div>;
}
