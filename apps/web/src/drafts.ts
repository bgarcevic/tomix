import { useEffect, useState } from 'react';
import { changedKeys, conflicting, valuesOf, type Draft, type Values } from './properties';
import type { Detail, LiveSession, ModelObject } from './session';

// Drafts belong to this editor window. Stable session IDs survive renames and keep
// identically named fields on different tables separate.
export function useDrafts() {
    const [drafts, setDrafts] = useState(() => new Map<string, Draft>());

    function editDraft(object: ModelObject, properties: Values, field: string, value: string) {
        setDrafts(previous => {
            const old = previous.get(object.id);
            // Capture the current session value the first time each field is touched.
            const base = { ...(old?.base ?? properties) };
            if (!old || old.base[field] === old.values[field]) base[field] = properties[field];
            const draft = { object, base, values: { ...(old?.values ?? properties), [field]: value } };
            const next = new Map(previous);
            if (changedKeys(draft).length) next.set(object.id, draft);
            else next.delete(object.id);
            return next;
        });
    }

    function removeDrafts(items: Draft[]) {
        setDrafts(previous => {
            const next = new Map(previous);
            for (const item of items) {
                if (next.get(item.object.id) === item) next.delete(item.object.id);
            }
            return next;
        });
    }

    function resolveField(draft: Draft, key: string, current: string | undefined, keepEdit: boolean) {
        setDrafts(previous => {
            if (previous.get(draft.object.id) !== draft) return previous;
            const next = new Map(previous);
            const base = { ...draft.base }, values = { ...draft.values };
            if (current === undefined) {
                delete base[key];
                delete values[key];
            } else {
                base[key] = current;
                if (!keepEdit) values[key] = current;
            }
            const updated = { ...draft, base, values };
            if (changedKeys(updated).length) next.set(draft.object.id, updated);
            else next.delete(draft.object.id);
            return next;
        });
    }

    return { drafts, editDraft, removeDrafts, resolveField };
}

// Only fetch the other objects' current values while the review is visible.
// This is an early warning. The transaction always repeats the comparison.
export function useReviewConflicts(session: LiveSession | null, version: number | undefined, drafts: Map<string, Draft>) {
    const [conflicts, setConflicts] = useState<Set<string>>(new Set());
    useEffect(() => {
        if (!session || !drafts.size) {
            setConflicts(old => old.size ? new Set() : old);
            return;
        }
        let stopped = false;
        async function review(client: LiveSession) {
            const ids = new Set<string>();
            for (const [id, draft] of drafts) {
                if (stopped) return;
                try {
                    const live = await client.call<Detail>('object.get', { id, type: draft.object.type, editable: true });
                    if (conflicting(draft, valuesOf(live))) ids.add(id);
                } catch {
                    // A missing object is shown separately. A failed read cannot authorize a write.
                }
            }
            if (!stopped) setConflicts(ids);
        }
        void review(session);
        return () => { stopped = true; };
    }, [session, version, drafts]);
    return conflicts;
}

export function validDraft({ object, values }: Draft) {
    return (!Object.hasOwn(values, 'name') || !!values.name.trim()) &&
        (object.type !== 'Measure' || !!values.expression?.trim());
}

// Compare and write inside one shared-session lease. Re-read each object immediately
// before setting it because an earlier rename may also affect a dependent expression.
export async function applyDrafts(session: LiveSession, items: Draft[]) {
    const label = items.length === 1 ? 'Edit ' + items[0].object.name : `Edit ${items.length} objects`;
    await session.call('transaction.begin', { label });
    try {
        for (const draft of items) {
            const { id, type, path } = draft.object;
            const live = valuesOf(await session.call<Detail>('object.get', { id, type, editable: true }));
            if (conflicting(draft, live))
                throw new Error(`${path} changed in the session. Review the conflicting fields before applying your draft.`);
            const set = Object.fromEntries(changedKeys(draft).map(k => [k, draft.values[k]]));
            await session.call('object.set', { id, type, set });
        }
        const committed = await session.call<{ transaction: string }>('transaction.commit');
        return committed.transaction;
    } catch (reason) {
        try {
            await session.call('transaction.rollback');
        } catch (rollback) {
            const text = (e: unknown) => e instanceof Error ? e.message : String(e);
            throw new Error(`${text(reason)} · ${text(rollback)}. Check the session history before retrying.`);
        }
        throw reason;
    }
}
