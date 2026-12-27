import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import tomixIcon from '../../desktop/icons/tomix.svg?no-inline';
import {
    AlertCircle,
    ArrowLeft,
    ArrowRight,
    Braces,
    AlignLeft,
    Pin,
    ListChecks,
    Check,
    ChevronRight,
    Circle,
    Database,
    GitPullRequest,
    HardDrive,
    Layers3,
    LoaderCircle,
    Moon,
    Play,
    RotateCcw,
    Save,
    Search,
    SquareTerminal,
    Sun,
    Undo2,
    X,
} from 'lucide-react';
import { CreateObject, objectLabel, type CreateInput } from './CreateObject';
import { BulkPanel } from './BulkPanel';
import { Changes, DraftConflicts } from './Changes';
import { type AppliedDraft, applyDrafts, useDrafts, useReviewConflicts, validDraft } from './drafts';
import { QueryWorkspace, useQueryTabs } from './QueryWorkspace';
import { canRefresh, RefreshButton, RefreshReview, useDataRefresh } from './DataRefresh';
import { RefreshLog, RefreshLogButton } from './RefreshLog';
import { canPreviewTable, TableData } from './TableData';
import { KeyboardShortcuts } from './KeyboardShortcuts';
import { QuickAccess, type Action, type QuickMode } from './QuickAccess';
import { RelationshipDetail, RelationshipList } from './Relationships';
import { TableContents } from './TableContents';
import { StorageMetrics } from './StorageMetrics';
import { ModelChecks } from './ModelChecks';
import { WorkspaceMode } from './WorkspaceMode';
import { DeployModel } from './DeployModel';
import { Editor } from './Editor';
import { ObjectTabs, useObjectTabs } from './ObjectTabs';
import { PanelToggle, WorkspacePanels } from './WorkspacePanels';
import { usePanelPreferences } from './panelPreferences';
import { Explorer, ObjectIcon } from './Explorer';
import { tablePath } from './session';
import { copyQuery } from './queryFiles';
import { countQuery, daxReference, distinctQuery, measureQuery, previewQuery } from './daxQueries';
import { ColumnWorkspace, ColumnMetadata } from './ColumnWorkspace';
import { objectCommands, type TableAction, type ObjectAction } from './ExplorerMenu';
import { ModelFileMenu } from './ModelFileMenu';
import { ToolbarMenu } from './ToolbarMenu';
import { DependencyPanel, Inspector, Modal } from './Inspector';
import {
    changedKeys,
    conflicting,
    expressionField,
    expressionLanguage,
    propertyLabel,
    valuesOf,
    type Draft,
} from './properties';
import { useSession } from './useSession';
import { useAppearance } from './useAppearance';
import type { Dependencies, Detail, LiveSession, ModelObject } from './session';
import './styles.css';
import './workbench.css';

type Tab = 'Model' | 'Queries' | 'Changes';
function leaf(path = '') {
    return (
        path
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop() || ''
    );
}
function message(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

function App() {
    const { session, refreshSession, model, status, updateMirror, history, events, queryRuns, queryLog, recordQuery, capabilities, connection, error, setError } =
        useSession();
    const panelSettings = usePanelPreferences();
    const { mode, choose } = useAppearance();
    const dataRefresh = useDataRefresh(model.objects);
    const nextMode = mode === 'dark' ? 'light' : 'dark';
    const themeLabel = `Switch to ${nextMode} mode`;
    const [tab, setTab] = useState<Tab>('Model');
    const [quick, setQuick] = useState<QuickMode>();
    const [shortcuts, setShortcuts] = useState(false);
    useEffect(() => window.tomixModels?.onShortcuts?.(() => {
        if (!document.querySelector('dialog[open], :popover-open')) setShortcuts(true);
    }), []);
    const [metricsOpen, setMetricsOpen] = useState(false);
    const [browseRelationships, setBrowseRelationships] = useState(false);
    const hasRelationships = model.objects.some(o => o.type === 'Relationship');
    const [checksOpen, setChecksOpen] = useState(false);
    const canCheck = capabilities.includes('dax.check') || capabilities.includes('bpa.run');
    const [selection, setSelection] = useState<ModelObject>();
    const [trail, setTrail] = useState<{ back: string[]; forward: string[] }>({ back: [], forward: [] });
    const [cycleTo, setCycleTo] = useState<string>();
    const [propertyFocus, setPropertyFocus] = useState<'name' | 'filter'>();
    const creatingId = useRef('');
    const [bulkIds, setBulkIds] = useState<Set<string>>(new Set());
    const [bulkDirty, setBulkDirty] = useState(false);
    const [detail, setDetail] = useState<Detail>();
    const [deps, setDeps] = useState<Dependencies>();
    const [depsError, setDepsError] = useState('');
    const { drafts, editDraft, removeDrafts, resolveField } = useDrafts();
    const conflicts = useReviewConflicts(tab === 'Changes' ? session : null, status?.version, drafts);
    const pending = Array.from(drafts.values());
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [notice, setNotice] = useState('');
    const [deploymentWarning, setDeploymentWarning] = useState('');
    const [configuringWorkspace, setConfiguringWorkspace] = useState(false);
    const [appliedDrafts, setAppliedDrafts] = useState<Record<string, AppliedDraft[]>>({});
    const lastSession = useRef(session);
    if (session) lastSession.current = session;
    const [dialog, setDialog] = useState<'new' | 'delete' | 'reload' | 'overwrite' | null>(null);
    const [measureTableId, setMeasureTableId] = useState<string>();
    const [preview, setPreview] = useState<{ table: ModelObject; source: string; session: LiveSession }>();
    const [createDirty, setCreateDirty] = useState(false);
    const [removeTarget, setRemoveTarget] = useState<ModelObject>();
    const queries = useQueryTabs();
    const [seenQuery, setSeenQuery] = useState(0);
    const [revision, setRevision] = useState(0);
    const selected = model.root && model.root.id === selection?.id ? model.root :
        model.objects.find((o) => o.id === selection?.id) || selection;
    const objectTabs = useObjectTabs(model.objects, model.root, selected);
    const inspectingModel = selected?.type === 'Model';
    const dataSource = JSON.stringify([status?.model, status?.database, status?.workspace, status?.dataTarget]);
    const bulkMeasures = model.objects.filter((o) => bulkIds.has(o.id));
    const bulk = bulkMeasures.length > 1;
    const propertiesAvailable = tab === 'Model' && !bulk && !inspectingModel;
    const leftPanel = panelSettings.panels.explorerRight ? 'properties' : 'explorer';
    const rightPanel = leftPanel === 'explorer' ? 'properties' : 'explorer';
    const draft = selected && drafts.get(selected.id);
    const changes = draft ? changedKeys(draft) : [];
    const properties = detail && valuesOf(detail);
    const values = draft
        ? { ...properties, ...Object.fromEntries(changes.map((k) => [k, draft.values[k]])) }
        : properties;
    const conflict = draft && properties && conflicting(draft, properties);
    const codeField = detail && expressionField(detail);
    const language = detail ? expressionLanguage(detail) : 'dax';
    const languageLabel = language === 'powerquery' ? 'Power Query M' : language === 'dax' ? 'DAX' : 'Text';
    const measure = selected?.type === 'Measure';
    const column = selected?.type === 'Column' || selected?.type === 'CalculatedColumn';
    const homeTable = selected && (column || measure) ? model.objects.find(o => o.type === 'Table' && o.path === tablePath(selected.path)) : undefined;
    const owner = column ? homeTable : undefined;
    function resolveVisit(ids: string[]) {
        for (const id of ids) {
            if (id === selected?.id) continue;
            const item = model.root?.id === id ? model.root : model.objects.find(o => o.id === id);
            if (item) return item;
        }
    }
    const previousObject = resolveVisit(trail.back);
    const nextObject = resolveVisit(trail.forward);
    const modelName =
        (status?.canReload === false && (status.database || status.dataTarget?.database || model.name)) ||
        leaf(status?.model?.replace(/[\\/]definition[\\/]?$/i, '')).replace(/\.SemanticModel$/i, '') ||
        model.name ||
        'Model';
    const pendingDraft = bulkDirty || pending.length > 0 || (dialog === 'new' && createDirty);
    const readonly = busy || !session;
    const supportsMetrics = capabilities.includes('model.metrics');
    const canAnalyze = supportsMetrics && !!status?.dataTarget && !status.sourceUnavailable &&
        !readonly && !configuringWorkspace && !dataRefresh.busy;
    useEffect(() => {
        if (!session || !status?.dataTarget) setMetricsOpen(false);
    }, [session, dataSource]);
    const canApply = !readonly && !bulk && !!draft && detail?.id === draft.object.id && !conflict && validDraft(draft);
    const canApplyAll = !readonly && !bulkDirty && !status?.transaction && pending.length > 0 &&
        !conflict && !conflicts.size && pending.every(item => validDraft(item) && (model.root?.id === item.object.id ||
            model.objects.some(o => o.id === item.object.id)));
    const canSave = !readonly && !!status && !status.transaction && status.state !== 'stale' &&
        !status.sourceUnavailable && !bulkDirty && (pending.length ? canApplyAll : status.dirty || !!status.workspace);
    const canUseHistory = !readonly && !pendingDraft && !status?.transaction;
    const canUndo = canUseHistory && !!status?.undoSteps;
    const canRedo = canUseHistory && !!status?.redoSteps;
    const previewValid = preview && preview.session === session && preview.source === dataSource &&
        model.objects.some(o => o.id === preview.table.id && o.name === preview.table.name) &&
        canPreviewTable(preview.table.name, session, status, capabilities, readonly, dataRefresh);
    useEffect(() => {
        if (preview && !previewValid) setPreview(undefined);
    }, [preview, previewValid]);
    const latestQuery = queryRuns[0]?.id ?? 0;
    useEffect(() => {
        if (tab === 'Queries') setSeenQuery(latestQuery);
    }, [tab, latestQuery]);

    // Keep keyboard navigation usable while the host loads the object. If the
    // user moves elsewhere during the read, leave their new focus alone.
    useLayoutEffect(() => {
        if (cycleTo) document.querySelector<HTMLButtonElement>('.object-tabs [aria-selected=true]')?.focus({ preventScroll: true });
    }, [cycleTo]);
    useEffect(() => {
        if (!cycleTo) return;
        if (!bulk && tab === 'Model' && cycleTo === selected?.id) {
            if (detail?.id !== cycleTo) return;
            if (codeField && document.activeElement?.matches('.object-tabs [aria-selected=true]')) objectTabs.document?.focus();
        }
        setCycleTo(undefined);
    }, [cycleTo, tab, bulk, selected?.id, detail, codeField, objectTabs.document]);

    // Choose an existing measure for the initial view. A deleted object can retain its local draft.
    useEffect(() => {
        if (draft || !status) return;
        if (selection && (model.root?.id === selection.id || model.objects.some((o) => o.id === selection.id))) {
            creatingId.current = '';
            return;
        }
        if (selection && creatingId.current === selection.id) return;
        setDetail(undefined);
        setDeps(undefined);
        setDepsError('');
        setSelection(
            model.objects.find((o) => o.type === 'Measure' && o.name === 'Profit %') ||
                model.objects.find((o) => o.type === 'Measure') ||
                model.objects[0] || model.root,
        );
    }, [model, selection, draft]);

    useEffect(() => {
        let active = true;
        if (!selected) {
            setDetail(undefined);
            setDeps(undefined);
            return;
        }
        if (!session) return;
        const params = { id: selected.id, type: selected.type, editable: true };
        session
            .call<Detail>('object.get', params)
            .then((data) => {
                if (active) setDetail(data);
            })
            .catch((e) => {
                if (active) {
                    setError(message(e));
                    setDetail(undefined);
                }
            });
        if (measure || column)
            session
                .call<Dependencies>('deps.get', column ? { id: selected.id } : { path: selected.path })
                .then((data) => {
                    if (active) {
                        setDeps(data);
                        setDepsError('');
                    }
                })
                .catch((e) => {
                    if (active) {
                        setDeps(undefined);
                        setDepsError(message(e));
                    }
                });
        return () => {
            active = false;
        };
    }, [session, selected?.id, selected?.path, status?.version, revision]);

    useEffect(() => {
        const unsaved = pendingDraft || queries.unsaved;
        document.documentElement.dataset.unsavedDraft = String(unsaved);
        if (!unsaved) return;
        const guard = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', guard);
        return () => window.removeEventListener('beforeunload', guard);
    }, [pendingDraft, queries.unsaved]);

    function leaveBulk() {
        if (bulkDirty && !window.confirm('Discard your unapplied bulk edits?')) return false;
        setBulkDirty(false);
        return true;
    }
    function go(tab: Tab) {
        if (busyRef.current || (tab !== 'Model' && !leaveBulk())) return;
        setTab(tab);
    }
    async function openQueryFile() {
        if (busyRef.current) return;
        try {
            const file = await window.tomixQueryFiles?.open?.();
            if (!file || !leaveBulk()) return;
            queries.add(file.text, file.name);
            setTab('Queries');
        } catch (reason) {
            setError(message(reason));
        }
    }
    function toggleChecks() {
        if (busyRef.current) return;
        setChecksOpen(tab !== 'Model' || !checksOpen);
        setTab('Model');
    }
    function toggleMeasure(o: ModelObject) {
        if (busyRef.current || !leaveBulk()) return;
        const next = new Set(bulk ? bulkIds : selected?.type === 'Measure' ? [selected.id] : []);
        if (!next.delete(o.id)) next.add(o.id);
        if (next.size < 2) {
            setBulkIds(new Set());
            select(model.objects.find((n) => next.has(n.id)) || o);
        } else {
            setBulkIds(next);
            setTab('Model');
        }
    }
    function select(o: ModelObject, direction?: 'back' | 'forward') {
        if (busyRef.current || !leaveBulk()) return false;
        setCycleTo(undefined);
        setBulkIds(new Set());
        setPropertyFocus(undefined);
        if (o.id !== selected?.id) {
            if (selected) {
                const from = selected.id;
                setTrail(current => direction ? {
                    ...current,
                    [direction]: current[direction].slice(current[direction].indexOf(o.id) + 1),
                    [direction === 'back' ? 'forward' : 'back']: [from, ...current[direction === 'back' ? 'forward' : 'back']].slice(0, 100),
                } : { back: [from, ...current.back].slice(0, 100), forward: [] });
            }
            setDetail(undefined);
            setDeps(undefined);
            setDepsError('');
            setSelection(o);
        }
        setTab('Model');
        setError('');
        setNotice('');
        return true;
    }
    function showProperties(object: ModelObject, focus: 'name' | 'filter') {
        if (!select(object)) return;
        if (object.type !== 'Model' && !panelSettings.panels.propertiesOpen) panelSettings.change({ propertiesOpen: true });
        setPropertyFocus(focus);
    }
    function revert(field: string) {
        if (draft && properties && !readonly) resolveField(draft, field, properties[field], false);
    }
    function edit(field: string, value: string) {
        if (
            !selected ||
            !properties ||
            !detail?.writableProperties?.includes(field) ||
            !session ||
            busyRef.current ||
            detail.id !== selected.id
        )
            return;
        objectTabs.keep(selected);
        editDraft(selected, properties, field, value);
    }
    async function act(work: () => Promise<void>) {
        if (!session || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            await work();
        } catch (e) {
            setError(message(e));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }
    async function apply(items: Draft[], saveAfterApply = false) {
        if (!session || !items.length) return;
        await act(async () => {
            const { transaction, applied } = await applyDrafts(session, items);
            setAppliedDrafts(previous => ({ ...previous, [transaction]: applied }));
            removeDrafts(items);
            setRevision((v) => v + 1);
            if (saveAfterApply) await persistModel();
            else {
                await refreshSession();
                setNotice('Applied to session');
            }
        });
    }
    function historyAction(method: 'session.undo' | 'session.redo') {
        if (!session || !(method === 'session.undo' ? canUndo : canRedo)) return;
        void act(async () => {
            await session.call(method);
            await refreshSession();
            setNotice(method === 'session.undo' ? 'Undid last step' : 'Redid last step');
        });
    }
    function save() {
        if (!bulkDirty && tab !== 'Changes' && (pending.length > 1 || (pending.length && !draft))) {
            go('Changes');
            setNotice('Review all drafts before saving.');
            return;
        }
        if (!canSave) {
            if (bulkDirty) setNotice('Apply your bulk edits before saving the model.');
            else if (pending.length && !canApplyAll) setNotice('Review your unapplied edits in the model editor before saving.');
            else if (status && !readonly && !status.dirty && !status.workspace && !draft) setNotice('No model changes to save.');
            return;
        }
        if (pending.length) void apply(pending, true);
        else void act(() => persistModel());
    }
    async function persistModel(force = false) {
        if (!session) return;
        const { sync } = await session.call<{ sync?: { status: string; warning?: string; target?: string } }>(
            'session.save',
            {
                ...(force ? { force } : {}),
                ...(capabilities.includes('workspace.configure')
                    ? { expectedWorkspace: status?.workspace ?? null }
                    : {}),
            },
        );
        if (sync?.warning) throw new Error(sync.warning);
        await refreshSession();
        setNotice(sync?.status === 'succeeded' ? `Saved and synced to ${sync.target}` : 'Model saved');
    }
    function newQuery() {
        if (busyRef.current || !leaveBulk()) return;
        queries.add();
        setTab('Queries');
    }
    const shortcut = useEffectEvent((event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return;
        const key = event.key.toLowerCase();
        const modalOpen = !!document.querySelector('dialog[open], :popover-open');
        const target = event.target instanceof Element ? event.target : null;
        if (!modalOpen && key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey &&
            !target?.closest('input, textarea, select, .monaco-editor, [contenteditable=true]')) {
            event.preventDefault();
            setShortcuts(true);
            return;
        }
        if (!modalOpen && window.tomixModels && !event.altKey) {
            if (key === 't' && !event.shiftKey && (navigator.platform.includes('Mac') ? event.metaKey : event.ctrlKey)) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) newQuery();
                return;
            }
            if (tab === 'Model' && !bulk && objectTabs.tabs.length > 1 && key === 'tab' && event.ctrlKey && !event.metaKey) {
                event.preventDefault();
                event.stopPropagation();
                const next = objectTabs.adjacent(event.shiftKey ? -1 : 1);
                if (select(next)) setCycleTo(next.id);
                return;
            }
            if (tab === 'Queries' && key === 'tab' && event.ctrlKey && !event.metaKey) {
                event.preventDefault();
                event.stopPropagation();
                queries.cycle(event.shiftKey ? -1 : 1);
                return;
            }
        }
        if (!modalOpen && !event.ctrlKey && !event.metaKey && !event.shiftKey && tab === 'Model' && !bulk) {
            if (event.altKey && !target?.closest('input, textarea, select, .monaco-editor, [contenteditable=true]')) {
                const to = key === 'arrowleft' ? previousObject : key === 'arrowright' ? nextObject : undefined;
                if (to) {
                    event.preventDefault();
                    select(to, key === 'arrowleft' ? 'back' : 'forward');
                }
            } else if (!event.altKey && selected && (key === 'f4' || (key === 'f2' &&
                detail?.writableProperties?.includes('name') && !target?.closest('.tree-scroll, .monaco-editor')))) {
                event.preventDefault();
                showProperties(selected, key === 'f2' ? 'name' : 'filter');
            }
        }
        if (event.altKey || event.ctrlKey === event.metaKey) return;
        if (!modalOpen && key === 'p') {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) setQuick(event.shiftKey ? 'Actions' : 'Objects');
            return;
        }
        if (!modalOpen && key === 'o' && event.shiftKey && window.tomixQueryFiles?.open) {
            event.preventDefault();
            if (!event.repeat) void openQueryFile();
            return;
        }
        if (!modalOpen && key === 'm' && event.shiftKey && canCheck && !readonly) {
            event.preventDefault();
            if (!event.repeat) toggleChecks();
            return;
        }
        if (!modalOpen && tab === 'Model' && key === 'enter' && !event.shiftKey && canApply && draft && !target?.closest('.tree-scroll')) {
            event.preventDefault();
            if (!event.repeat) void apply([draft]);
            return;
        }
        if (!modalOpen && key === 's' && event.shiftKey) {
            event.preventDefault();
            if (!event.repeat) panelSettings.change({ explorerOpen: !panelSettings.panels.explorerOpen });
            return;
        }
        if (!modalOpen && key === 'k' && !event.shiftKey && !panelSettings.panels.explorerOpen) {
            event.preventDefault();
            panelSettings.change({ explorerOpen: true });
            requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.explorer input')?.focus());
            return;
        }
        if (key === 's' && !event.shiftKey) {
            event.preventDefault();
            if (!modalOpen && !event.repeat && !busyRef.current) save();
            return;
        }
        const undo = key === 'z' && !event.shiftKey;
        const redo = (key === 'y' && !event.shiftKey) || (key === 'z' && event.shiftKey);
        if (!undo && !redo) return;
        if (target?.closest('.monaco-editor')) return;
        if (target?.closest('input, textarea, [contenteditable="true"]')) {
            // Use Chromium's native text history, including Cmd+Y on macOS.
            event.preventDefault();
            document.execCommand(undo ? 'undo' : 'redo');
            return;
        }
        if (modalOpen || tab === 'Queries') return;
        event.preventDefault();
        if (!event.repeat) historyAction(undo ? 'session.undo' : 'session.redo');
    });
    useEffect(() => {
        window.addEventListener('keydown', shortcut, true);
        return () => window.removeEventListener('keydown', shortcut, true);
    }, []);
    function newObject(tableId?: string) {
        if (bulkDirty) {
            setError('Apply or discard your bulk edits before creating another object.');
            return;
        }
        setMeasureTableId(tableId);
        setCreateDirty(false);
        setDialog('new');
        setError('');
    }
    function tableActions(table: ModelObject) {
        return {
            preview: canPreviewTable(table.name, session, status, capabilities, readonly, dataRefresh),
            queryPreview: !readonly,
            queryCount: !readonly,
            refresh: canRefresh({ kind: 'table', table: table.name }, dataRefresh, session, status, capabilities, readonly),
            newMeasure: !readonly && !bulkDirty && capabilities.includes('object.add'),
        };
    }
    function openTableQuery(table: ModelObject, count = false) {
        if (busyRef.current || !leaveBulk()) return;
        setPreview(undefined);
        const query = count ? countQuery(table.name) : previewQuery(table.name);
        queries.add(query, table.name + (count ? ' · Count' : ' · Preview'));
        setTab('Queries');
    }
    function onTableAction(action: TableAction, table: ModelObject) {
        if (!session || !tableActions(table)[action]) return;
        if (action === 'newMeasure') newObject(table.id);
        else if (action === 'queryPreview' || action === 'queryCount') openTableQuery(table, action === 'queryCount');
        else if (action === 'refresh') dataRefresh.requestReview({ kind: 'table', table: table.name }, session, status);
        else setPreview({ table, source: dataSource, session });
    }
    function createObject(input: CreateInput) {
        if (!session) return;
        void act(async () => {
            await session.call('transaction.begin', { label: `Create ${input.label.toLowerCase()}` });
            let newId: string | undefined;
            try {
                const added = await session.call<{ added: string }>('object.add', input.params);
                // The path parser normalizes some names. Never commit an object under a different name.
                if (added.added !== input.expectedDisplay)
                    throw new Error(
                        `The backend interpreted this path as “${added.added}”. Choose a different name.`,
                    );
                const committed = await session.call<{
                    changes: { id: string; objectKind: string; change: string }[];
                }>('transaction.commit');
                newId = committed.changes.find(
                    (change) => change.change === 'added' && change.objectKind === input.modelType,
                )?.id;
            } catch (e) {
                try {
                    await session.call('transaction.rollback');
                } catch (rollback) {
                    throw new Error(
                        `${message(e)} · ${message(rollback)}. Check the session history before retrying.`,
                    );
                }
                throw e;
            }
            setDialog(null);
            setCreateDirty(false);
            setTab('Model');
            setNotice(`${input.label} created`);
            setBulkIds(new Set());
            if (newId) {
                const object = await session.call<Detail>('object.get', {
                    id: newId,
                    type: input.modelType,
                    editable: true,
                });
                creatingId.current = newId;
                setSelection({
                    id: object.id,
                    path: object.path,
                    name: String(object.properties.name),
                    type: input.modelType,
                });
                setDetail(object);
                setDeps(undefined);
                setRevision((v) => v + 1);
            }
        });
    }
    function deleteObject() {
        if (!session || !removeTarget) return;
        void act(async () => {
            await session.call('object.remove', { id: removeTarget.id, type: removeTarget.type });
            setDetail(undefined);
            setSelection(undefined);
            setDialog(null);
            setRemoveTarget(undefined);
            setNotice(`${objectLabel(removeTarget.type)} deleted`);
        });
    }
    function testMeasure(object: ModelObject) {
        const tableName = model.objects.find(o => o.type === 'Table' && o.path === tablePath(object.path))?.name;
        if (!tableName || !session || busyRef.current || !leaveBulk()) return;
        const item = drafts.get(object.id);
        const changed = item && changedKeys(item);
        const name = item && changed?.includes('name') ? item.values.name : object.name;
        const expression = item && changed?.includes('expression') ? item.values.expression : undefined;
        const openTest = (value?: string) => {
            if (!name.trim() || (value !== undefined && !value.trim())) {
                setError('Enter a measure name and expression before testing the draft.');
                return;
            }
            const suffix = item ? ' · Draft' : value ? ' · Session' : '';
            queries.add(measureQuery(name, tableName, value), name + suffix);
            setTab('Queries');
        };
        // A right-click can target a different measure from the one in the inspector.
        if (expression !== undefined || (!item && !status?.dirty)) openTest(expression);
        else if (detail?.id === object.id && properties?.expression) openTest(properties.expression);
        else void act(async () => {
            const current = await session.call<Detail>('object.get', { id: object.id, type: object.type, editable: true });
            openTest(valuesOf(current).expression);
        });
    }
    function commandsFor(object: ModelObject) {
        return readonly ? [] : objectCommands(object, {
            query: tab === 'Queries', kept: objectTabs.kept(object.id), hasDraft: drafts.has(object.id),
            available: object.type === 'Table' ? tableActions(object) : undefined,
            onObjectAction, onTableAction,
        });
    }
    function onObjectAction(action: ObjectAction, object: ModelObject) {
        if (readonly) return;
        const reference = daxReference(object, model.objects);
        if (action === 'keep') {
            if (select(object)) objectTabs.keep(object);
        } else if (action === 'properties' || action === 'rename') showProperties(object, action === 'rename' ? 'name' : 'filter');
        else if (action === 'test') testMeasure(object);
        else if (action === 'values' && reference && leaveBulk()) {
            queries.add(distinctQuery(reference), object.name + ' · Values');
            setTab('Queries');
        } else if (action === 'insert' && reference) queries.active.document.insert(reference);
        else if (action === 'copyReference' || action === 'copyPath') {
            void copyQuery(action === 'copyPath' ? object.path : reference ?? object.path)
                .then(() => setNotice(action === 'copyPath' ? 'Object path copied' : 'DAX reference copied'))
                .catch(reason => setError(message(reason)));
        }
    }
    function reveal(object?: ModelObject) {
        if (object) select(object);
        else setNotice('No model object at the cursor');
    }
    function actions(): Action[] {
        const mac = navigator.platform.includes('Mac');
        const items: Action[] = [
            { label: 'New DAX query', execute: newQuery, shortcut: window.tomixModels && (mac ? '⌘T' : 'Ctrl+T') },
            { label: 'Build query', detail: 'Group columns, filter data and evaluate measures', execute: () => {
                if (leaveBulk()) { setTab('Queries'); queries.setBuilding(true); }
            } },
            { label: 'Model editor', execute: () => go('Model') },
            { label: 'Queries', execute: () => go('Queries') },
            { label: 'Review changes', detail: 'Inspect the session before saving', execute: () => go('Changes') },
            { label: 'Toggle model explorer', shortcut: mac ? '⇧⌘S' : 'Ctrl+Shift+S',
                execute: () => panelSettings.change({ explorerOpen: !panelSettings.panels.explorerOpen }) },
            { label: 'Keyboard shortcuts', shortcut: '?', execute: () => setShortcuts(true) },
            { label: themeLabel, execute: () => void choose(nextMode).catch(reason => setError(message(reason))) },
        ];
        if (window.tomixQueryFiles?.open)
            items.push({ label: 'Open DAX query…', shortcut: mac ? '⇧⌘O' : 'Ctrl+Shift+O', execute: openQueryFile });
        if (readonly) return items;
        if (canCheck) items.push({ label: checksOpen && tab === 'Model' ? 'Hide model checks' : 'Check model',
            detail: 'Validation and best practices', shortcut: mac ? '⇧⌘M' : 'Ctrl+Shift+M', execute: toggleChecks });
        if (canAnalyze) items.push({ label: 'Storage metrics', detail: 'Analyze VertiPaq memory usage', execute: () => setMetricsOpen(true) });
        if (hasRelationships) items.push({ label: 'Browse relationships', execute: () => setBrowseRelationships(true) });
        if (model.root) items.push({ label: 'Model properties', execute: () => select(model.root!) });
        const table = selected?.type === 'Table' ? selected : homeTable;
        if (table) {
            items.push({ label: 'Preview table in DAX', detail: table.name, execute: () => openTableQuery(table) });
            if (tableActions(table).newMeasure)
                items.push({ label: 'New measure', detail: table.name, execute: () => newObject(table.id) });
        }
        if (!bulkDirty && capabilities.includes('object.add'))
            items.push({ label: 'New object', execute: () => newObject() });
        if (selected && !bulk) {
            items.push({ label: 'Filter properties', detail: selected.name, shortcut: 'F4', execute: () => showProperties(selected, 'filter') });
            if (detail?.writableProperties?.includes('name'))
                items.push({ label: 'Rename object', detail: selected.name, shortcut: 'F2', execute: () => showProperties(selected, 'name') });
            if (measure) items.push({ label: draft ? 'Test measure draft' : 'Test measure', detail: selected.name,
                execute: () => testMeasure(selected) });
            if (column) items.push({ label: 'Preview distinct values in DAX', detail: selected.name, execute: () => onObjectAction('values', selected) });
        }
        return items;
    }
    function closeDialog() {
        if (busyRef.current) return;
        if (dialog === 'new' && createDirty && !window.confirm('Discard this new object draft?')) return;
        setDialog(null);
        setError('');
    }
    const errorBanner = error && (
        <div className="banner error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
            <button aria-label="Dismiss error" onClick={() => setError('')}>
                <X size={15} />
            </button>
        </div>
    );

    return (
        <div className="app-shell">
            <header className="topbar">
                <div className="brand">
                    <img src={`${tomixIcon}#badge`} width="31" height="31" alt="Tomix" />
                    <strong aria-hidden="true">tomix</strong>
                </div>
                <PanelToggle side={leftPanel} settings={panelSettings} disabled={leftPanel === 'properties' && !propertiesAvailable} />
                <ModelFileMenu onError={setError} openQuery={openQueryFile} />
                <ToolbarMenu label="Model">
                    {model.root && <button role="menuitem" disabled={readonly} onClick={() => select(model.root!)}>
                        <ObjectIcon type="Model" />Properties
                    </button>}
                    {hasRelationships && <button role="menuitem" disabled={readonly} onClick={() => setBrowseRelationships(true)}>
                        <ObjectIcon type="Relationship" />Relationships…
                    </button>}
                    {canCheck && <button role="menuitem" disabled={readonly} onClick={toggleChecks}
                        aria-keyshortcuts="Control+Shift+M Meta+Shift+M" title={navigator.platform.includes('Mac') ? '⇧⌘M' : 'Ctrl+Shift+M'}>
                        <ListChecks size={15} />{checksOpen && tab === 'Model' ? 'Hide model checks' : 'Check model'}
                    </button>}
                    {supportsMetrics && <button role="menuitem" disabled={!canAnalyze} onClick={() => setMetricsOpen(true)}
                        title={status?.dataTarget ? 'Analyze VertiPaq storage' : 'Open a live model or enable a workspace mirror'}>
                        <HardDrive size={15} />Storage metrics…
                    </button>}
                    <DeployModel session={session} status={status} pending={!!status?.dirty || pendingDraft}
                        capabilities={capabilities} disabled={readonly || configuringWorkspace || dataRefresh.busy}
                        onNotice={setNotice} onWarning={setDeploymentWarning} />
                    <RefreshButton scope={{ kind: 'model' }} refresh={dataRefresh} session={session}
                        status={status} capabilities={capabilities} disabled={readonly} />
                </ToolbarMenu>
                <button className="quick-trigger" title={navigator.platform.includes('Mac') ? 'Quick access (⌘P) · Actions (⇧⌘P)' : 'Quick access (Ctrl+P) · Actions (Ctrl+Shift+P)'}
                    aria-label="Quick access" aria-keyshortcuts="Control+P Meta+P" onClick={() => setQuick('Objects')}>
                    <Search size={15} />
                    <span className="model-title" title={status?.canReload === false ? modelName : status?.model}>
                        {modelName}
                    </span>
                    <kbd aria-hidden="true">{navigator.platform.includes('Mac') ? '⌘P' : 'Ctrl+P'}</kbd>
                </button>
                <nav aria-label="Workspace">
                    {(['Model', 'Queries', 'Changes'] as const).map((name, i) => {
                        const Icon = [Layers3, SquareTerminal, GitPullRequest][i];
                        return (
                            <button
                                key={name}
                                onClick={() => go(name)}
                                className={tab === name ? 'active' : ''}
                                aria-current={tab === name ? 'page' : undefined}
                            >
                                <Icon size={15} />
                                {name === 'Model' ? 'Model editor' : name}
                                {name === 'Queries' && tab !== name && latestQuery > seenQuery && (
                                    <span className="pending-dot" aria-label="New query results" />
                                )}
                                {name === 'Changes' && (status?.dirty || pending.length > 0) && (
                                    <span className="pending-dot" aria-hidden="true" title="Unsaved edits" />
                                )}
                            </button>
                        );
                    })}
                </nav>
                <div className="top-actions">
                    <PanelToggle side={rightPanel} settings={panelSettings} disabled={rightPanel === 'properties' && !propertiesAvailable} />
                    <button className="theme-toggle" title={themeLabel} aria-label={themeLabel}
                        onClick={() => void choose(nextMode).catch(reason => setError(message(reason)))}>
                        {mode === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
                    </button>
                    {lastSession.current && status?.canReload && capabilities.includes('workspace.configure') && (
                        <WorkspaceMode session={lastSession.current} status={status} capabilities={capabilities}
                            disabled={readonly || dataRefresh.busy} pending={status.dirty || pendingDraft}
                            onMirror={updateMirror} onNotice={setNotice} onWarning={setDeploymentWarning}
                            onBusyChange={setConfiguringWorkspace} />
                    )}
                    <button
                        className="undo"
                        title="Undo last session edit"
                        aria-label="Undo last session edit"
                        aria-keyshortcuts={tab === 'Queries' ? undefined : 'Control+Z Meta+Z'}
                        disabled={!canUndo}
                        onClick={() => historyAction('session.undo')}
                    >
                        <Undo2 size={17} />
                    </button>
                    <button className={'model-review' + ((pending.length || status?.dirty) && tab !== 'Changes' ? ' primary' : '')}
                        aria-label="Review & save" title="Review draft and session changes" onClick={() => go('Changes')}>
                        <Save size={15} />
                        <span>Review &amp; save</span>
                    </button>
                </div>
            </header>
            {!dialog && errorBanner}
            {deploymentWarning && <div className="banner warning" role="status">
                <AlertCircle size={16} /><span>{deploymentWarning}</span>
                <button aria-label="Dismiss deployment warning" onClick={() => setDeploymentWarning('')}><X size={15} /></button>
            </div>}
            <RefreshReview refresh={dataRefresh} session={session} status={status} capabilities={capabilities}
                disabled={readonly} objects={model.objects} />
            {status?.state === 'stale' && (
                <div className="banner warning">
                    <AlertCircle size={16} />
                    <span>The model changed outside this session.</span>
                    {status.canReload && (
                        <button disabled={readonly || pendingDraft} onClick={() => setDialog('reload')}>
                            Reload from disk…
                        </button>
                    )}
                    <button disabled={readonly || pendingDraft} onClick={() => setDialog('overwrite')}>
                        Keep session version…
                    </button>
                </div>
            )}
            {status?.sourceUnavailable && (
                <div className="banner warning" role="status">
                    The model server is unreachable. Session edits are retained.
                </div>
            )}
            <WorkspacePanels settings={panelSettings}
                bottom={tab === 'Model' && checksOpen && <ModelChecks session={session} status={status}
                    model={model} capabilities={capabilities} pendingDraft={pendingDraft}
                    select={select} close={() => setChecksOpen(false)} />}
                properties={propertiesAvailable ? handle => <Inspector key={selected?.id} dockHandle={handle}
                    selected={selected}
                    focus={propertyFocus} onFocused={() => setPropertyFocus(undefined)}
                    detail={detail}
                    values={values} changed={changes} revert={revert}
                    edit={edit}
                    remove={() => {
                        if (pending.length)
                            setError('Review your unapplied drafts in Changes before deleting an object.');
                        else {
                            setRemoveTarget(selected);
                            setDialog('delete');
                        }
                    }}
                    disabled={readonly}
                /> : undefined}
                explorer={handle => <Explorer dockHandle={handle}
                    insertReference={tab === 'Queries' ? object => {
                        const text = daxReference(object, model.objects);
                        if (text) queries.active.document.insert(text);
                    } : undefined}
                    root={model.root}
                    objects={model.objects}
                    selected={selected}
                    select={select}
                    drafts={drafts}
                    commandsFor={commandsFor}
                    onObjectAction={onObjectAction}
                    newObject={() => newObject()}
                    disabled={readonly}
                    bulkIds={bulkIds}
                    toggleMeasure={toggleMeasure}
                />}>
                {tab === 'Model' && bulk && lastSession.current && (
                    <BulkPanel
                        key={[...bulkIds].sort().join(',')}
                        measures={bulkMeasures}
                        session={lastSession.current}
                        disabled={readonly}
                        setBusy={(value) => {
                            busyRef.current = value;
                            setBusy(value);
                        }}
                        onDirtyChange={setBulkDirty}
                        onDone={() => setNotice('Bulk edits applied to session')}
                    />
                )}
                {tab === 'Model' && !bulk && (
                    <>
                        {objectTabs.visible && <ObjectTabs workspace={objectTabs} drafts={drafts} select={select} disabled={readonly} />}
                        <div key={selected?.id} id="model-object" role={objectTabs.visible ? 'tabpanel' : undefined}
                            aria-label={objectTabs.visible ? selected?.name : undefined} className={'sheet model-sheet' + (column ? ' column-sheet' : '')}>
                            {selected ? (
                                <>
                                    <div className="breadcrumb">
                                        <div className="object-history">
                                            <button disabled={!previousObject || readonly} title="Back (Alt+←)"
                                                aria-label={previousObject ? 'Back to ' + previousObject.name : 'Back'}
                                                onClick={() => previousObject && select(previousObject, 'back')}><ArrowLeft size={15}/></button>
                                            <button disabled={!nextObject || readonly} title="Forward (Alt+→)"
                                                aria-label={nextObject ? 'Forward to ' + nextObject.name : 'Forward'}
                                                onClick={() => nextObject && select(nextObject, 'forward')}><ArrowRight size={15}/></button>
                                        </div>
                                        {homeTable ? <span><button aria-label={'Go to table ' + homeTable.name}
                                            onClick={() => select(homeTable)}>{homeTable.name}</button><ChevronRight size={12} /></span> : selected.path
                                            .split('/')
                                            .slice(0, -1)
                                            .map((part, i) => (
                                                <span key={i}>
                                                    {part} <ChevronRight size={12} />
                                                </span>
                                            ))}
                                        {owner ? (selected.type === 'Column' ? 'Column' : 'Calculated column')
                                            : inspectingModel ? modelName : values?.displayFolder || selected.type}
                                    </div>
                                    <div className="page-heading">
                                        <div className="object-title">
                                            <div className="heading-icon"><ObjectIcon type={selected.type} size={20}/></div>
                                            <h1>{inspectingModel ? 'Properties' : selected.name}</h1>
                                            {!objectTabs.visible && <button className="keep-tab" disabled={readonly}
                                                aria-label={'Keep open ' + selected.name} title="Keep open in a tab"
                                                onClick={() => objectTabs.keep(selected)}><Pin size={16}/></button>}
                                        </div>
                                        {draft ? <div className="action-row">
                                            <button className="discard-draft" onClick={() => {
                                                removeDrafts([draft]);
                                                setRevision(v => v + 1);
                                            }} disabled={busy} aria-label="Discard draft" title="Discard this object's draft">
                                                <RotateCcw size={14}/><span>Discard draft</span>
                                            </button>
                                            {measure && <button disabled={readonly || !values?.expression?.trim()}
                                                title="Open a query-only measure definition without applying your edits"
                                                onClick={() => testMeasure(selected)}>
                                                <Play size={14}/>Test draft
                                            </button>}
                                            <button className="primary" disabled={!canApply} onClick={() => void apply([draft])}
                                                title={navigator.platform.includes('Mac') ? 'Apply to session (⌘Enter)' : 'Apply to session (Ctrl+Enter)'}>
                                                <Check size={15}/>Apply edits
                                            </button>
                                        </div> : measure && <button className="primary test-measure" disabled={readonly}
                                            title="Open a DAX query for this measure" onClick={() => testMeasure(selected)}>
                                            <Play size={14}/>Test measure
                                        </button>}
                                    </div>
                                    {conflict && draft && properties &&
                                        <DraftConflicts draft={draft} live={properties} disabled={readonly} resolve={resolveField} />}
                                    {owner && detail && <ColumnMetadata detail={detail} values={values} />}
                                    {inspectingModel && <Inspector selected={selected} detail={detail} values={values}
                                        changed={changes} revert={revert}
                                        focus={propertyFocus} onFocused={() => setPropertyFocus(undefined)}
                                        edit={edit} disabled={readonly} />}
                                    {codeField && (
                                        <div className={'editor-card' + (measure ? ' measure-editor' : '')}>
                                            <div className="editor-label">
                                                <span><Braces size={15}/>{propertyLabel(codeField)}<small>{languageLabel}</small></span>
                                                {changes.includes(codeField) && <button className="revert-code" disabled={readonly}
                                                    aria-label={'Revert ' + propertyLabel(codeField)} title="Restore the expression from this session"
                                                    onClick={() => revert(codeField)}><RotateCcw size={13}/>Revert</button>}
                                                {language !== 'plaintext' && <button aria-label="Format document" title="Format document"
                                                    disabled={readonly || !capabilities.includes('dax.format') || !values?.[codeField]?.trim()}
                                                    onClick={() => void objectTabs.document?.format()}><AlignLeft size={14}/>Format</button>}
                                            </div>
                                            {values ? (
                                                <Editor
                                                    key={selected.id}
                                                    document={objectTabs.document}
                                                    onReveal={reveal}
                                                    session={session}
                                                    capabilities={capabilities}
                                                    objects={model.objects}
                                                    mode={mode}
                                                    value={values[codeField!] ?? ''}
                                                    label={`${languageLabel} expression`}
                                                    language={language}
                                                    readOnly={readonly || !detail}
                                                    onChange={(v) => edit(codeField!, v)}
                                                />
                                            ) : (
                                                <div className="loading">
                                                    <LoaderCircle size={16} />
                                                    Loading expression…
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    {selected.type === 'Relationship' && detail &&
                                        <RelationshipDetail selected={selected} values={values} detail={detail}
                                            session={session} version={status?.version} objects={model.objects} select={select} />}
                                    {measure && (
                                        <DependencyPanel
                                            name={selected.name}
                                            deps={deps}
                                            hasDrafts={drafts.size > 0}
                                            error={depsError}
                                            select={(path) => {
                                                const obj = model.objects.find((o) => o.path === path);
                                                if (obj) select(obj);
                                                else
                                                    setError(
                                                        `The dependency ${path} is unavailable in this session.`,
                                                    );
                                            }}
                                        />
                                    )}
                                    {owner && <ColumnWorkspace key={JSON.stringify([selected.id, dataSource])}
                                        table={owner} column={selected} objects={model.objects} select={select}
                                        detail={detail} values={values} deps={deps} error={depsError} hasDrafts={drafts.size > 0}
                                        session={session} status={status} capabilities={capabilities}
                                        disabled={readonly} refresh={dataRefresh} />}
                                    {selected.type === 'Table' && (
                                        <TableData
                                            key={JSON.stringify([selected.id, selected.name, dataSource])}
                                            table={selected.name}
                                            openQuery={() => openTableQuery(selected)}
                                            session={session}
                                            status={status}
                                            capabilities={capabilities}
                                            disabled={readonly}
                                            refresh={dataRefresh}
                                        />
                                    )}
                                    {selected.type === 'Table' && <TableContents key={selected.id} session={session}
                                        version={status?.version} objects={model.objects} table={selected} select={select} />}
                                    {!owner && !measure && !codeField && !inspectingModel &&
                                        !['Table', 'Relationship'].includes(selected.type) && (
                                            <section className="object-summary">
                                                <h2>Object details</h2>
                                                <p>{selected.path}</p>
                                            </section>
                                        )}
                                </>
                            ) : (
                                <div className="empty-message">
                                    <Database />
                                    <span>
                                        {model.objects.length
                                            ? 'Select an object to inspect.'
                                            : status
                                              ? 'The model has no objects.'
                                              : 'Opening model session…'}
                                    </span>
                                </div>
                            )}
                        </div>
                    </>
                )}
                {tab === 'Queries' && (
                    <QueryWorkspace
                        panelSettings={panelSettings}
                        workspace={queries}
                        onReveal={reveal}
                        showHistory={() => setQuick('Query history')}
                        session={session}
                        status={status}
                        mode={mode}
                        objects={model.objects}
                        capabilities={capabilities}
                        runs={queryRuns}
                        record={recordQuery}
                        busy={busy}
                    />
                )}
                {tab === 'Changes' && (
                    <Changes mode={mode}
                        model={model} select={select}
                        status={status}
                        steps={history}
                        events={events}
                        appliedDrafts={appliedDrafts}
                        drafts={pending}
                        conflicts={conflicts}
                        canApplyAll={canApplyAll}
                        applyAll={() => void apply(pending)}
                        discard={item => { if (!busy && window.confirm('Discard the draft for ' + item.object.path + '?')) removeDrafts([item]); }}
                        canUndo={canUndo}
                        canRedo={canRedo}
                        canSave={canSave}
                        undo={() => historyAction('session.undo')}
                        redo={() => historyAction('session.redo')}
                        save={save}
                    />
                )}
            </WorkspacePanels>
            {supportsMetrics && session && status?.dataTarget && <StorageMetrics key={dataSource} open={metricsOpen}
                session={session} target={status.dataTarget} mirror={!!status.workspace}
                disabled={!canAnalyze} objects={model.objects} select={select} close={() => setMetricsOpen(false)} />}
            {browseRelationships && <Modal title="Relationships" close={() => setBrowseRelationships(false)}>
                <RelationshipList session={session} version={status?.version} objects={model.objects}
                    select={object => { if (select(object)) setBrowseRelationships(false); }} />
                <div className="dialog-actions"><button onClick={() => setBrowseRelationships(false)}>Close</button></div>
            </Modal>}
            {shortcuts && <KeyboardShortcuts close={() => setShortcuts(false)} />}
            {quick && <QuickAccess initial={quick} objects={model.root ? [model.root, ...model.objects] : model.objects}
                commandsFor={commandsFor} recentIds={trail.back} log={queryLog} actions={actions()} navigate={select} close={() => setQuick(undefined)}
                openQuery={item => {
                    if (!leaveBulk()) return;
                    const run = queries.pinned?.id === item.id ? queries.pinned : queryRuns.find(run => run.id === item.id);
                    const opened = queries.add(item.query, 'History ' + item.id);
                    if (run) queries.update(opened.id, { batch: [run] });
                    setTab('Queries');
                }} />}
            <RefreshLog refresh={dataRefresh} />
            <footer>
                <span>
                    <Database size={13} />
                    {status?.canReload === false
                        ? 'Server model'
                        : /\.bim$/i.test(status?.model || '')
                          ? 'Local BIM'
                          : 'Local model'}
                </span>
                <i />
                <span className={pendingDraft || status?.dirty ? 'pending' : ''}>
                    <Circle size={7} fill="currentColor" />
                    {pendingDraft
                        ? (pending.length > 1 ? pending.length + ' unapplied drafts' : 'Unapplied draft')
                        : status?.dirty
                          ? 'Unsaved changes'
                          : 'No pending changes'}
                </span>
                <span className="notice" role="status">
                    {notice}
                </span>
                <RefreshLogButton refresh={dataRefresh} />
                <span className="connection">
                    <span className={session ? 'online' : 'offline'} />
                    {connection}
                </span>
            </footer>
            {previewValid && <TableData table={preview.table.name} session={session} status={status}
                openQuery={() => openTableQuery(preview.table)}
                capabilities={capabilities} disabled={readonly} refresh={dataRefresh} closePreview={() => setPreview(undefined)} />}
            {dialog && (
                <Modal
                    title={
                        dialog === 'new'
                            ? measureTableId
                                ? 'New measure'
                                : 'New object'
                            : dialog === 'delete'
                              ? `Delete ${objectLabel(removeTarget!.type).toLowerCase()}?`
                              : dialog === 'reload'
                                ? 'Reload model from disk?'
                                : 'Overwrite external changes?'
                    }
                    close={closeDialog}
                >
                    {errorBanner}
                    {dialog === 'new' ? (
                        <CreateObject
                            mode={mode}
                            session={session}
                            capabilities={capabilities}
                            objects={model.objects}
                            selected={selected}
                            measureTableId={measureTableId}
                            disabled={readonly}
                            close={closeDialog}
                            dirty={setCreateDirty}
                            create={createObject}
                        />
                    ) : (
                        <>
                            <p>
                                {dialog === 'delete'
                                    ? `Remove ${removeTarget?.path} from this session? ${removeTarget?.type === 'Table' ? 'Its contents and attached relationships will also be removed. ' : removeTarget?.type === 'Column' || removeTarget?.type === 'CalculatedColumn' ? 'Attached relationships and hierarchy levels may also be removed. ' : ''}Undo is available until the session closes.`
                                    : dialog === 'reload'
                                      ? 'Reloading discards this session’s edits and undo history.'
                                      : 'Saving the session overwrites changes made outside Tomix.'}
                            </p>
                            <div className="dialog-actions">
                                <button autoFocus onClick={closeDialog} disabled={busy}>
                                    Cancel
                                </button>
                                <button
                                    className="danger"
                                    disabled={readonly}
                                    onClick={
                                        dialog === 'delete'
                                            ? deleteObject
                                            : () =>
                                                  void act(async () => {
                                                      if (dialog === 'reload')
                                                          await session!.call('session.reload', {
                                                              discard: true,
                                                          });
                                                      else await persistModel(true);
                                                      setDialog(null);
                                                  })
                                    }
                                >
                                    {dialog === 'delete'
                                        ? `Delete ${objectLabel(removeTarget!.type).toLowerCase()}`
                                        : dialog === 'reload'
                                          ? 'Reload from disk'
                                          : 'Overwrite and save'}
                                </button>
                            </div>
                        </>
                    )}
                </Modal>
            )}
        </div>
    );
}

createRoot(document.getElementById('root')!).render(<App />);
