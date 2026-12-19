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

// Apply expressions before renames in a group. The session's rename fixup must
// rewrite the new formulas, otherwise our own change looks like a concurrent edit.
// Keep a single object's normal combined set and the group's single undo step.
function draftWrites(items: Draft[]) {
    const edits = items.map(draft => ({ draft, keys: changedKeys(draft) }));
    if (items.length < 2) return edits;
    return [
        ...edits.map(({ draft, keys }) => ({ draft, keys: keys.filter(k => k !== 'name') })),
        // Object IDs resolve against published paths until commit. Rename
        // children before their parent so those paths remain addressable.
        ...edits.filter(({ keys }) => keys.includes('name'))
            .sort((a, b) => b.draft.object.path.length - a.draft.object.path.length)
            .map(({ draft }) => ({ draft, keys: ['name'] })),
    ].filter(({ keys }) => keys.length);
}

function fields(values: Values, keys: string[]): Values {
    return Object.fromEntries(keys.map(key => [key, values[key]]));
}

export type AppliedDraft = Draft & { submittedOnly?: boolean };

// Renames can rewrite a dependent expression. Read its final value using the
// newly published IDs, without confusing a later client's edit with our own.
async function historyDiff(session: LiveSession, items: Draft[], version: number) {
    const renamed = items.length > 1 && items.some(item => changedKeys(item).includes('name'));
    const applied: AppliedDraft[] = [];
    for (const draft of items) {
        const { id, type } = draft.object;
        const keys = changedKeys(draft);
        const item: AppliedDraft = { object: draft.object, base: fields(draft.base, keys), values: fields(draft.values, keys) };
        if (renamed && keys.some(key => /expression/i.test(key))) {
            const latest = await session.readVersioned<Detail>('object.get', { id, type, editable: true }).catch(() => undefined);
            if (latest && latest.version === version) item.values = fields(valuesOf(latest.data), keys);
            else item.submittedOnly = true;
        }
        applied.push(item);
    }
    return applied;
}

export async function applyDrafts(session: LiveSession, items: Draft[]) {
    const label = items.length === 1 ? 'Edit ' + items[0].object.name : `Edit ${items.length} objects`;
    await session.call('transaction.begin', { label });
    let commit;
    try {
        // Compare each pending field under the same lease immediately before writing it.
        for (const { draft, keys } of draftWrites(items)) {
            const { id, type, path } = draft.object;
            const live = valuesOf(await session.call<Detail>('object.get', { id, type, editable: true }));
            if (conflicting(draft, live, keys))
                throw new Error(`${path} changed in the session. Review the conflicting fields before applying your draft.`);
            await session.call('object.set', { id, type, set: fields(draft.values, keys) });
        }
        commit = await session.readVersioned<{ transaction: string }>('transaction.commit');
    } catch (reason) {
        try {
            await session.call('transaction.rollback');
        } catch (rollback) {
            const text = (e: unknown) => e instanceof Error ? e.message : String(e);
            throw new Error(`${text(reason)} · ${text(rollback)}. Check the session history before retrying.`);
        }
        throw reason;
    }
    return { transaction: commit.data.transaction, applied: await historyDiff(session, items, commit.version) };
}
