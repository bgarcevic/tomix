import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';
import type { PanelSettings } from './panelPreferences';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AlignLeft, Check, Timer, ListVideo, Copy, Database, ListPlus, FileCode2, FileDown, History, LoaderCircle, PanelBottom, Play, Plus, Square, X } from 'lucide-react';
import { Editor, EditorDocument } from './Editor';
import { queryStatements, statementAt, type QueryStatement } from './queryScript';
import { copyQuery, saveQueryAs } from './queryFiles';
import { QueryBuilder } from './QueryBuilder';
import type { QuerySpec } from './buildDax';
import { QueryResults } from './QueryResults';
import type { GridViews } from './queryData';
import { ToolbarMenu } from './ToolbarMenu';
import { ProfileReview, type ProfileRequest } from './QueryTiming';
import { serverLabel, type CompletedQuery, type LiveSession, type ModelObject, type QueryGrid, type QueryRun, type Status } from './session';
import type { Appearance } from './useAppearance';
import './query-workspace.css';

interface QueryTab {
    id: number;
    name: string;
    document: EditorDocument;
    text: string;
    savedText: string;
    spec?: QuerySpec;
    maxRows: number;
    gridViews: GridViews;
    lastRunText?: string;
    previousResults?: boolean;
    running?: { current: number; total: number; started: number };
    batch?: QueryRun[];
    resultId?: number;
    error?: string;
    notice?: string;
}

function createTab(id: number, text: string, name = `Query ${id}`): QueryTab {
    return { id, name, document: new EditorDocument(), text, savedText: text, maxRows: 1000, gridViews: new WeakMap() };
}

export function useQueryTabs() {
    const [tabs, setTabs] = useState<QueryTab[]>(() => [createTab(1, 'EVALUATE\nROW("Result", 1)')]);
    // A single, window-scoped reference survives the ten-grid history limit.
    const [pinned, pin] = useState<QueryRun>();
    const [building, setBuilding] = useState(false);
    const [activeId, setActiveId] = useState(1);
    const sequence = useRef(1);
    const focusTab = useRef<number | null>(null);
    const requests = useRef(new Map<number, AbortController>());
    const active = tabs.find(tab => tab.id === activeId)!;
    const latestTabs = useRef(tabs);
    latestTabs.current = tabs;

    useEffect(() => () => {
        for (const request of requests.current.values()) request.abort();
        for (const tab of latestTabs.current) tab.document.dispose();
    }, []);

    function update(id: number, changes: Partial<QueryTab>) {
        setTabs(previous => previous.map(tab => tab.id === id ? { ...tab, ...changes } : tab));
    }

    // Focus at mount so a delayed frame can't steal focus back from the explorer.
    useLayoutEffect(() => {
        if (focusTab.current !== activeId) return;
        focusTab.current = null;
        document.getElementById(`query-tab-${activeId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        active.document.focus();
    }, [activeId, active.document]);

    function add(text = '', name?: string, spec?: QuerySpec) {
        const id = ++sequence.current;
        const tab = createTab(id, text, spec ? 'Built query ' + id : name);
        tab.spec = spec;
        focusTab.current = tab.id;
        setTabs(previous => [...previous, tab]);
        setActiveId(tab.id);
        return tab;
    }

    function cycle(direction: 1 | -1) {
        if (tabs.length === 1) return active.document.focus();
        const index = tabs.indexOf(active);
        const nextId = tabs[(index + direction + tabs.length) % tabs.length].id;
        focusTab.current = nextId;
        setActiveId(nextId);
    }

    function close(tab: QueryTab) {
        if (requests.current.has(tab.id)) return;
        if (tab.text !== tab.savedText && !window.confirm(`Discard your unsaved changes to “${tab.name}”?`)) return;
        tab.document.dispose();
        const index = tabs.findIndex(item => item.id === tab.id);
        const remaining = tabs.filter(item => item.id !== tab.id);
        if (!remaining.length) remaining.push(createTab(++sequence.current, ''));
        if (activeId === tab.id) setActiveId(remaining[Math.min(index, remaining.length - 1)].id);
        setTabs(remaining);
    }

    async function run(statements: QueryStatement[], session: LiveSession, workspace: Status['workspace'], guardWorkspace: boolean,
        record: (completed: CompletedQuery, tabId: number) => QueryRun, profile?: ProfileRequest) {
        const { id, maxRows } = active;
        if (requests.current.has(id) || !statements.length) return;
        const request = new AbortController();
        requests.current.set(id, request);
        const total = statements.length;
        const started = Date.now();
        const completed: QueryRun[] = [];
        update(id, { error: undefined, notice: undefined, previousResults: !!active.batch?.length });
        try {
            for (const { text } of statements) {
                update(id, { running: { current: completed.length + 1, total, started } });
                const params = profile ? { expectedTarget: profile.target } : guardWorkspace ? { expectedWorkspace: workspace ?? null } : {};
                const { data: result, diagnostics } = await session.readVersioned<QueryGrid>(
                    profile ? 'query.profile' : 'query.run', { query: text, maxRows, ...params }, { signal: request.signal });
                const warning = diagnostics?.find(d => d.code === 'TOMIX_QUERY_TRACE_UNAVAILABLE');
                const timingWarning = profile && !result.timings
                    ? warning?.message.replace(/^--trace could not capture server timings:\s*/i, '') || 'The server did not return a timing breakdown.'
                    : undefined;
                completed.push(record({ client: 'you', query: text, result, timingWarning }, id));
                // A batch can outlive the ten most recent entries in shared history.
                update(id, { batch: [...completed], previousResults: false, lastRunText: active.text,
                    ...(completed.length === 1 ? { resultId: undefined } : {}) });
            }
        } catch (reason) {
            const label = total > 1 ? `Query ${completed.length + 1} of ${total}` : 'Query';
            update(id, request.signal.aborted ? { notice: label + ' canceled.' }
                : { error: (total > 1 ? label + ' failed. ' : '') + errorMessage(reason) });
        } finally {
            requests.current.delete(id);
            update(id, { running: undefined });
        }
    }

    return {
        active, tabs, pinned, pin, select: setActiveId, add, cycle, close, update, run, building, setBuilding,
        cancel: () => requests.current.get(activeId)?.abort(),
        unsaved: tabs.some(tab => tab.text !== tab.savedText),
    };
}

function Elapsed({ started }: { started: number }) {
    const [elapsed, setElapsed] = useState(0);
    useEffect(() => {
        const tick = () => setElapsed(Math.floor((Date.now() - started) / 1000));
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [started]);
    return <span className="query-elapsed">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>;
}

function errorMessage(reason: unknown) {
    return reason instanceof Error ? reason.message : String(reason);
}

export function QueryWorkspace({ panelSettings, workspace, session, status, mode, objects, capabilities, runs, record, busy, onReveal, showHistory }: {
    panelSettings: PanelSettings;
    workspace: ReturnType<typeof useQueryTabs>;
    session: LiveSession | null;
    status?: Status;
    mode: Appearance;
    objects: ModelObject[];
    capabilities: string[];
    runs: QueryRun[];
    record(completed: CompletedQuery, tabId: number): QueryRun;
    busy: boolean;
    onReveal(object?: ModelObject): void;
    showHistory(): void;
}) {
    const { resultsOpen, resultsHeight } = panelSettings.panels;
    const { active, tabs, select, update } = workspace;
    const [renaming, setRenaming] = useState<number>();
    const [profile, setProfile] = useState<ProfileRequest>();
    const [hasSelection, setHasSelection] = useState(false);
    const mac = navigator.platform.includes('Mac');
    const remote = status?.canReload === false || !!status?.workspace;
    const target = status?.dataTarget ?? status?.workspace;
    const location = target ? `${target.database} · ${target.server}`
        : remote ? [status?.model, status?.database].filter(Boolean).join(' / ') : undefined;
    const connectionLabel = status?.workspace ? 'Workspace mirror' : remote ? 'Primary server' : 'Local model';
    const statements = useMemo(() => queryStatements(active.text), [active.text]);
    const canRun = !!session && remote && !status?.sourceUnavailable && capabilities.includes('query.run') &&
        !busy && !active.running && statements.length > 0;
    const canFormat = !!session && capabilities.includes('dax.format') && statements.some(s => !s.dmv);
    const runLabel = hasSelection ? 'Run selection' : statements.length > 1 ? `Run all (${statements.length})` : 'Run';
    const tabRuns = runs.filter(run => run.tabId == null || run.tabId === active.id);
    const resultPanel = usePanelRef();
    const hasOutput = !!(active.batch?.length || tabRuns.length || active.running || (active.resultId && active.resultId === workspace.pinned?.id));
    const height = resultsHeight || (hasOutput ? 55 : 22);
    useLayoutEffect(() => {
        if (resultsOpen && !resultsHeight) resultPanel.current?.resize(height + '%');
    }, [height, resultsOpen, resultsHeight, resultPanel]);
    const hint = !session || !status ? 'Waiting for the model session…'
        : !remote ? 'Enable workspace mode or open a remote connection to run queries.'
        : !capabilities.includes('query.run') ? 'This session host does not support DAX queries.' : undefined;

    function reviewProfile() {
        if (!canRun || !target) return;
        const selection = active.document.selectedText();
        const parts = selection == null ? [statementAt(statements, active.document.cursorOffset())] : queryStatements(selection);
        if (parts.length !== 1 || !parts[0]) {
            update(active.id, { notice: 'Select one statement to collect server timings.' });
            return;
        }
        setProfile({ statement: parts[0], target });
    }

    function run(mode: 'selection' | 'all' | 'current', reviewed?: ProfileRequest) {
        if (!canRun || !session) return;
        const selection = mode === 'selection' ? active.document.selectedText() : undefined;
        const current = mode === 'current' && statementAt(statements, active.document.cursorOffset());
        const queries = reviewed ? [reviewed.statement] : current ? [current] : selection == null ? statements : queryStatements(selection);
        if (!queries.length) {
            update(active.id, { notice: 'Select a query to run.', error: undefined });
            return;
        }
        if (!resultsOpen) panelSettings.change({ resultsOpen: true });
        void workspace.run(queries, session, status?.workspace, capabilities.includes('workspace.configure'), record, reviewed);
    }

    useEffect(() => {
        function keydown(event: globalThis.KeyboardEvent) {
            if (event.defaultPrevented || event.isComposing || !(mac ? event.metaKey : event.ctrlKey) ||
                document.querySelector('dialog[open], :popover-open')) return;
            const source = event.target instanceof Element ? event.target : null;
            if (source?.closest('.monaco-editor, input, textarea, select, [contenteditable=true]')) return;
            const key = event.key.toLowerCase();
            if (key === 'enter') {
                event.preventDefault();
                if (!event.repeat) run(event.altKey ? 'current' : event.shiftKey ? 'all' : 'selection');
            } else if (!event.altKey && (key === 'z' || (key === 'y' && !event.shiftKey))) {
                event.preventDefault();
                if (key === 'y' || event.shiftKey) active.document.redo();
                else active.document.undo();
            }
        }
        window.addEventListener('keydown', keydown);
        return () => window.removeEventListener('keydown', keydown);
    });

    function tabKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
        if (event.key === 'F2') {
            event.preventDefault();
            setRenaming(tabs[index].id);
            return;
        }
        const moves: Record<string, number> = {
            ArrowRight: (index + 1) % tabs.length,
            ArrowLeft: (index + tabs.length - 1) % tabs.length,
            Home: 0, End: tabs.length - 1,
        };
        if (!Object.hasOwn(moves, event.key)) return;
        event.preventDefault();
        const nextId = tabs[moves[event.key]].id;
        select(nextId);
        document.getElementById(`query-tab-${nextId}`)?.focus();
    }

    async function fileAction(save: boolean) {
        const { id, name, text } = active;
        try {
            if (save) {
                if (await saveQueryAs(name, text)) update(id, { savedText: text, notice: 'Query saved.' });
            } else {
                await copyQuery(text);
                update(id, { notice: 'Query copied.' });
            }
        } catch (reason) {
            update(id, { error: errorMessage(reason) });
        }
    }

    return <section className="query-workspace" aria-label="DAX query workspace">
        {profile && <ProfileReview request={profile}
            changed={!canRun || target?.server !== profile.target.server || target?.database !== profile.target.database}
            close={() => setProfile(undefined)} run={() => { setProfile(undefined); run('current', profile); }} />}
        {workspace.building && <QueryBuilder objects={objects} initial={active.spec}
            close={() => workspace.setBuilding(false)} open={(text, spec) => {
                workspace.setBuilding(false);
                workspace.add(text, undefined, spec);
            }} />}
        <h1 className="query-sr-only">DAX query</h1>
        <div className="query-tab-bar">
            <div className="query-tabs" role="tablist" aria-label="Query tabs">
                {tabs.map((tab, index) => <div key={tab.id} className={'query-tab' + (tab.id === active.id ? ' current' : '')}
                    onAuxClick={event => { if (event.button === 1 && renaming !== tab.id) workspace.close(tab); }}>
                    {renaming === tab.id ? <input autoFocus aria-label="Query tab name" className="tab-name"
                        defaultValue={tab.name} onFocus={event => event.currentTarget.select()}
                        onBlur={event => {
                            const name = event.currentTarget.value.trim();
                            if (name) update(tab.id, { name });
                            setRenaming(undefined);
                        }}
                        onKeyDown={event => {
                            if (event.key !== 'Enter' && event.key !== 'Escape') return;
                            event.preventDefault();
                            if (event.key === 'Escape') event.currentTarget.value = tab.name;
                            event.currentTarget.blur();
                            requestAnimationFrame(() => document.getElementById('query-tab-' + tab.id)?.focus());
                        }} /> : <button id={`query-tab-${tab.id}`} type="button" role="tab" aria-label={tab.name}
                        aria-selected={tab.id === active.id} aria-controls="query-editor-panel"
                        tabIndex={tab.id === active.id ? 0 : -1} title={tab.name}
                        onClick={() => select(tab.id)} onDoubleClick={() => setRenaming(tab.id)} onKeyDown={event => tabKeys(event, index)}>
                        {tab.running ? <LoaderCircle size={14} /> : <FileCode2 size={14} />}
                        <span>{tab.name}</span>
                        {tab.text !== tab.savedText && <i className="pending-dot" title="Unsaved query" />}
                    </button>}
                    <button className="close-query" type="button" aria-label={`Close ${tab.name}`}
                        title={tab.running ? 'Cancel the query before closing' : 'Close tab'} disabled={!!tab.running}
                        onClick={() => workspace.close(tab)}><X size={13} /></button>
                </div>)}
            </div>
            <button type="button" className="new-query" aria-label="New query"
                title={window.tomixModels ? (mac ? 'New query (⌘T)' : 'New query (Ctrl+T)') : 'New query'}
                onClick={() => workspace.add()}><Plus size={16} /></button>
            <button type="button" className="query-history" onClick={showHistory} title="Query history" aria-label="Query history">
                <History size={15}/><span>History</span>
            </button>
        </div>
        <div role="tabpanel" className="query-panel" id="query-editor-panel" aria-labelledby={`query-tab-${active.id}`}>
            <header className="query-header">
                <div className="query-actions" role="toolbar" aria-label="Query actions">
                    {active.running ? <button onClick={workspace.cancel} aria-label="Cancel query"><Square size={13} />Cancel query <Elapsed started={active.running.started} />
                        {active.running.total > 1 && <span role="status">{active.running.current} of {active.running.total}</span>}
                    </button>
                        : <div className="run-controls"><button className="primary" disabled={!canRun} onClick={event => run(event.shiftKey ? 'all' : 'selection')}
                            aria-label={runLabel === 'Run' ? 'Run query' : runLabel}
                            aria-keyshortcuts={mac ? 'Meta+Enter' : 'Control+Enter'}
                            title={`Run selection or script (${mac ? '⌘' : 'Ctrl+'}Enter) · Run all (${mac ? '⇧⌘' : 'Ctrl+Shift+'}Enter) · Separate queries with ;`}>
                            <Play size={14} />{runLabel}<kbd>{mac ? '⌘↵' : 'Ctrl+↵'}</kbd></button>
                            <ToolbarMenu compact label="Run options">
                                {capabilities.includes('query.profile') && <button role="menuitem" disabled={!canRun || !target}
                                    onClick={reviewProfile}><Timer size={15}/>Run with server timings…</button>}
                                <div className="row-limit-label">Row limit for this tab</div>
                                {[100, 500, 1000, 5000].map(maxRows =>
                                    <button key={maxRows} role="menuitem" onClick={() => update(active.id, { maxRows })}
                                        aria-description={active.maxRows === maxRows ? 'Current limit' : undefined}>
                                        <Check size={14} aria-hidden="true" visibility={active.maxRows === maxRows ? 'visible' : 'hidden'}/>
                                        {maxRows.toLocaleString()} rows
                                    </button>)}
                            </ToolbarMenu>
                        </div>}
                    {!active.running && statements.length > 1 && <button aria-label="Run current statement" disabled={!canRun}
                        aria-keyshortcuts={mac ? 'Meta+Alt+Enter' : 'Control+Alt+Enter'}
                        title={mac ? 'Run current statement (⌥⌘Enter)' : 'Run current statement (Ctrl+Alt+Enter)'}
                        onClick={() => run('current')}><ListVideo size={15} />Current</button>}
                    <button aria-label="Build query" onClick={() => workspace.setBuilding(true)}
                        title={active.spec ? 'Refine the original field choices in a new tab' : 'Build query'}>
                        <ListPlus size={16} /><span>Build query</span></button>
                    <button disabled={!canFormat} aria-label="Format document" title="Format document"
                        onClick={() => void active.document.format()}><AlignLeft size={15} /><span>Format</span></button>
                    <button disabled={!active.text.trim()} aria-label="Save query as…" title="Save query as…"
                        onClick={() => void fileAction(true)}><FileDown size={15} /><span>Save as…</span></button>
                    <button disabled={!active.text.trim()} aria-label="Copy query" title="Copy query"
                        onClick={() => void fileAction(false)}><Copy size={14} /><span>Copy query</span></button>
                    <button aria-pressed={resultsOpen} aria-label={resultsOpen ? 'Hide query results' : 'Show query results'}
                        title={resultsOpen ? 'Hide query results' : 'Show query results'}
                        onClick={() => panelSettings.change({ resultsOpen: !resultsOpen })}><PanelBottom size={15} /><span>Results</span></button>
                </div>
                <div className="query-connection" role="group" aria-label="Query connection" title={location || hint}>
                    <Database size={15} aria-hidden="true" />
                    <div>
                        <strong>{status ? connectionLabel : 'Connection'}{target && ' · ' + serverLabel(target.server)}</strong>
                        {location && <span className="query-target">{target?.database || location}</span>}
                        {hint && <span>{hint}</span>}
                        {active.maxRows !== 1000 && <span>Limit {active.maxRows.toLocaleString()} rows</span>}
                    </div>
                </div>
            </header>
            <div className="query-panel-body">
                {active.notice && <p className="query-feedback" role="status">{active.notice}</p>}
                {active.error && <div role="alert" className="banner error">{active.error}</div>}
                <Group orientation="vertical" defaultLayout={resultsOpen
                    ? { dax: 100 - height, results: height } : { dax: 100 }}
                    onLayoutChanged={(layout, meta) => {
                        if (resultsOpen && meta.isUserInteraction) panelSettings.change({ resultsHeight: layout.results });
                    }}>
                    <Panel id="dax" className="query-editor-pane" minSize="20%">
                        <Editor key={active.id} mode={mode} session={session} capabilities={capabilities} objects={objects}
                            queryMode label="DAX query" document={active.document} value={active.text} onRun={run}
                            onReveal={onReveal} onSelectionChange={setHasSelection}
                            onChange={text => update(active.id, { text, notice: undefined, error: undefined })} />
                    </Panel>
                    {resultsOpen && <Separator className="panel-divider vertical" aria-label="Resize query results" />}
                    {resultsOpen && <Panel id="results" panelRef={resultPanel} className="query-results-container" minSize={hasOutput ? "135px" : "54px"}>
                        <QueryResults key={active.id} views={active.gridViews} runs={tabRuns} batch={active.batch} selectedId={active.resultId}
                            target={target} pinned={workspace.pinned} pin={workspace.pin}
                            previous={active.previousResults}
                            edited={active.lastRunText !== undefined && active.text !== active.lastRunText}
                            openQuery={query => workspace.add(query)}
                            onSelect={resultId => update(active.id, { resultId })} running={!!active.running} />
                    </Panel>}
                </Group>
            </div>
        </div>
    </section>;
}
