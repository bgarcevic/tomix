import { useState } from 'react';
import { Check, Database, Expand, FolderOpen, History, Redo2, Save, Undo2 } from 'lucide-react';
import { CompareProperty } from './CompareProperty';
import type { Appearance } from './useAppearance';
import { type AppliedDraft, validDraft } from './drafts';
import { changedKeys, propertyLabel, type Draft, type Values } from './properties';
import { serverLabel, type Change, type HistoryStep, type Status, type Snapshot, type ModelObject } from './session';

function PropertyDiff({ draft, label, mode }: { draft: Draft; label: string; mode: Appearance }) {
    const [compare, setCompare] = useState<string>();
    return <>
        {changedKeys(draft).map(key => {
            const before = draft.base[key], after = draft.values[key];
            const canExpand = key.toLowerCase().endsWith('expression') ||
                [before, after].some(value => value && (value.includes('\n') || value.length > 120));
            return <div className="diff" key={key}>
                <div className="title-row">
                    <strong>{propertyLabel(key)}</strong>
                    {canExpand && <button className="expand-diff" onClick={() => setCompare(key)}
                        aria-label={'Compare ' + propertyLabel(key) + ' for ' + draft.object.path}>
                        <Expand size={13}/>Full comparison
                    </button>}
                </div>
                <div className="diff-pair">
                    <div><small>Before</small><del>{before || <i>Empty</i>}</del></div>
                    <div><small>{label}</small><ins>{after || <i>Empty</i>}</ins></div>
                </div>
            </div>;
        })}
        {compare && <CompareProperty draft={draft} field={compare} label={label} mode={mode} close={() => setCompare(undefined)}/>}
    </>;
}

function Destination({ status }: { status: Status }) {
    const remote = !status.canReload;
    const target = status.dataTarget;
    const primary = remote ? [status.database || target?.database, target?.server || status.model].filter(Boolean).join(' · ') : status.model;
    return <section className="save-destination" aria-label="Save destination">
        <div>
            {remote ? <Database size={15}/> : <FolderOpen size={15}/>}
            <strong>{remote ? 'Primary server' : 'Local model'}</strong>
            <span title={primary}>{primary || 'Connection unavailable'}</span>
        </div>
        {status.workspace && <div>
            <Database size={15}/><strong>Sync to mirror</strong>
            <span title={status.workspace.server}>{serverLabel(status.workspace.server)} / {status.workspace.database}</span>
        </div>}
    </section>;
}

export function DraftConflicts({ draft, live, disabled, resolve }: {
    draft: Draft;
    live: Values;
    disabled: boolean;
    resolve(draft: Draft, key: string, current: string | undefined, keepEdit: boolean): void;
}) {
    return <section className="draft-conflicts" aria-label="Conflicting edits">
        <h2>Object changed in session</h2>
        {changedKeys(draft).filter(key => draft.base[key] !== live[key]).map(key =>
            <article key={key}>
                <h3>{propertyLabel(key)}</h3>
                <div className="compared-fields">
                    <div><small>In the session</small><pre>{live[key] === undefined ? 'No longer editable' : live[key] || 'Empty'}</pre></div>
                    <div><small>Your draft</small><pre>{draft.values[key] || 'Empty'}</pre></div>
                </div>
                <div className="conflict-actions">
                    <button disabled={disabled} onClick={() => resolve(draft, key, live[key], false)}>Use session value</button>
                    {live[key] !== undefined && <button disabled={disabled} onClick={() => resolve(draft, key, live[key], true)}>
                        Keep my edit
                    </button>}
                </div>
            </article>)}
        <p className="hint">Your choices update this draft. Apply when ready.</p>
    </section>;
}

export function Changes({
    mode,
    status,
    model,
    select,
    steps,
    events,
    appliedDrafts,
    drafts,
    conflicts,
    canApplyAll,
    applyAll,
    discard,
    canUndo,
    canRedo,
    canSave,
    undo,
    redo,
    save,
}: {
    mode: Appearance;
    status?: Status;
    model: Snapshot;
    select(object: ModelObject): void;
    steps: HistoryStep[];
    appliedDrafts: Record<string, AppliedDraft[]>;
    events: Record<string, Change[]>;
    drafts: Draft[];
    conflicts: ReadonlySet<string>;
    canApplyAll: boolean;
    applyAll(): void;
    discard(draft: Draft): void;
    canUndo: boolean;
    canRedo: boolean;
    canSave: boolean;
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
    const multiple = drafts.length > 1;
    const saveLabel = status?.workspace
        ? multiple ? 'Apply all, save and sync' : drafts.length ? 'Apply, save and sync' : 'Save and sync'
        : multiple ? 'Apply all and save' : drafts.length ? 'Apply and save' : 'Save model';
    return (
        <section className="sheet changes">
            <div className="page-heading">
                <div className="heading-icon"><History size={20}/></div>
                <h1>Review changes</h1>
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
            </div>
            {status && <Destination status={status}/>}
            {drafts.length > 0 && (
                <section className="draft-review">
                    <div className="title-row">
                        <h2>{multiple ? drafts.length + ' unapplied drafts' : 'Unapplied draft'}</h2>
                        <button disabled={!canApplyAll} onClick={applyAll}>
                            {multiple ? 'Apply all to session' : 'Apply to session'}
                        </button>
                    </div>
                    <p className="hint">Drafts are private to this window. Applying shares them in one undo step.</p>
                    {drafts.map(item => {
                        const object = byId.get(item.object.id);
                        return <article key={item.object.id}>
                            <div className="title-row">
                                {object ? <button className="change-link" onClick={() => select(object)}
                                    aria-label={'Edit draft for ' + object.path}>{object.path}</button>
                                    : <strong>{item.object.path} · No longer in the session</strong>}
                                <button onClick={() => discard(item)} aria-label={'Discard draft for ' + item.object.path}>
                                    Discard
                                </button>
                            </div>
                            {object && conflicts.has(object.id) && <p className="hint">
                                This object changed in the session. <button className="change-link" onClick={() => select(object)}>Review conflicts</button>
                            </p>}
                            {!validDraft(item) && <p className="hint">Complete the required fields in the editor.</p>}
                            <PropertyDiff draft={item} mode={mode} label="Draft" />
                        </article>;
                    })}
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
                                            {appliedDrafts[step.transaction].map(item => (
                                                <article key={item.object.id}>
                                                    {appliedDrafts[step.transaction].length > 1 && <strong>{item.object.path}</strong>}
                                                    {item.submittedOnly && <small>Submitted values before automatic reference updates</small>}
                                                    <PropertyDiff draft={item} mode={mode} label={item.submittedOnly ? 'Submitted' : 'Applied'} />
                                                </article>
                                            ))}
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
        </section>
    );
}
