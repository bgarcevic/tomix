import { Check, History, Redo2, Save, Undo2 } from 'lucide-react';
import { changedKeys, propertyLabel, type Draft } from './properties';
import type { Change, HistoryStep, Status, Snapshot, ModelObject } from './session';

function PropertyDiff({ draft }: { draft: Draft }) {
    return (
        <>
            {changedKeys(draft).map((k) => (
                <div className="diff" key={k}>
                    <strong>{propertyLabel(k)}</strong>
                    <del>{draft.base[k] || 'Empty'}</del>
                    <ins>{draft.values[k] || 'Empty'}</ins>
                </div>
            ))}
        </>
    );
}

export function Changes({
    status,
    model,
    select,
    steps,
    events,
    appliedDrafts,
    draft,
    canUndo,
    canRedo,
    canSave,
    onEdit,
    undo,
    redo,
    save,
}: {
    status?: Status;
    model: Snapshot;
    select(object: ModelObject): void;
    steps: HistoryStep[];
    appliedDrafts: Record<string, Draft>;
    events: Record<string, Change[]>;
    draft?: Draft;
    canUndo: boolean;
    canRedo: boolean;
    canSave: boolean;
    onEdit(): void;
    undo(): void;
    redo(): void;
    save(): void;
}) {
    const byId = new Map(model.objects.map(o => [o.id, o]));
    if (model.root) byId.set(model.root.id, model.root);
    function inspect(change: Change) {
        const object = change.id && byId.get(change.id);
        return object ? <button className="change-link" onClick={() => select(object)}
            aria-label={'Inspect ' + object.path} title={object.path}>{change.path}</button> : change.path;
    }
    const modifier = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+';
    const saveLabel = status?.workspace
        ? draft ? 'Apply, save and sync' : 'Save and sync'
        : draft ? 'Apply and save' : 'Save model';
    return (
        <section className="sheet changes">
            <div className="breadcrumb">
                Workspace <span>/</span> Changes
            </div>
            <div className="page-heading">
                <div className="heading-icon">
                    <History />
                </div>
                <h1>Review changes</h1>
            </div>
            {draft && (
                <section className="draft-review">
                    <div className="title-row">
                        <h2>Unapplied draft</h2>
                        <button onClick={onEdit}>Return to editor</button>
                    </div>
                    <PropertyDiff draft={draft} />
                </section>
            )}
            <div className="section-title">
                <History size={16} />
                <h2>Session history</h2>
                <span className="count">{steps.length}</span>
            </div>
            <div className="history">
                {steps.length ? (
                    steps
                        .slice()
                        .reverse()
                        .map((step) => (
                            <div className={'step ' + (step.undone ? 'undone' : '')} key={step.transaction}>
                                <span className="step-symbol">
                                    {step.undone ? <Undo2 size={15} /> : <Check size={15} />}
                                </span>
                                <div>
                                    <strong>{step.label}</strong>
                                    {events[step.transaction]?.map((c, i) => (
                                        <div key={i} className="change-detail">
                                            {c.change} {c.oldPath ? `${c.oldPath} → ` : ''}
                                            {inspect(c)}
                                            {c.properties?.length ? ` · ${c.properties.join(', ')}` : ''}
                                        </div>
                                    ))}
                                    <small>
                                        {step.changes} {step.changes === 1 ? 'change' : 'changes'}
                                        {step.undone ? ' · Undone' : ''}
                                    </small>
                                    {appliedDrafts[step.transaction] && (
                                        <details className="step-diff">
                                            <summary>Property changes</summary>
                                            <PropertyDiff draft={appliedDrafts[step.transaction]} />
                                        </details>
                                    )}
                                </div>
                            </div>
                        ))
                ) : (
                    <div className="empty-message">
                        <Check size={21} />
                        <span>No edits in this session.</span>
                    </div>
                )}
            </div>
            <div className="action-row">
                <button disabled={!canUndo} title={`Undo (${modifier}Z)`} aria-keyshortcuts="Control+Z Meta+Z" onClick={undo}>
                    <Undo2 size={15} />
                    Undo
                </button>
                <button disabled={!canRedo} title={`Redo (${modifier}Y)`} aria-keyshortcuts="Control+Y Meta+Y Meta+Shift+Z" onClick={redo}>
                    <Redo2 size={15} />
                    Redo
                </button>
                <button
                    className="primary"
                    disabled={!canSave}
                    title={`${saveLabel} (${modifier}S)`}
                    aria-keyshortcuts="Control+S Meta+S"
                    onClick={save}
                >
                    <Save size={15} />
                    {saveLabel}
                </button>
            </div>
        </section>
    );
}
