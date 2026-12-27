import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Database, FolderSearch, Search, X } from 'lucide-react';
import { errorMessage } from './DeploymentFeedback';
import type { LiveSession } from './session';

type Catalog = 'workspaces' | 'models';
type Model = { name: string };
type Workspace = { id: string; name: string; server: string };
type WorkspaceListing = { workspaces: Workspace[]; hiddenCount: number };
type ModelListing = { server: string; models: Model[] };
declare global {
    interface Window {
        tomixCatalog?: {
            workspaces(): Promise<WorkspaceListing>;
            models(server: string, workspaceId?: string): Promise<ModelListing>;
            cancel(): void;
        };
    }
}
type Choice = Workspace | Model;
type Picker = {
    catalog: Catalog;
    options: Choice[];
    loading: boolean;
    hiddenCount?: number;
    error?: string;
};

function PickerResults({ id, picker, choose, dismiss }: {
    id: string;
    picker: Picker;
    choose(choice: Choice): void;
    dismiss(): void;
}) {
    const [filter, setFilter] = useState('');
    const search = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLUListElement>(null);
    const { catalog, options, loading, error, hiddenCount } = picker;
    const needle = filter.trim().toLowerCase();
    const visible = needle ? options.filter(option =>
        option.name.toLowerCase().includes(needle) || ('id' in option && option.id.toLowerCase().includes(needle))) : options;
    const nameCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const option of options) {
            const name = option.name.toLowerCase();
            counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        return counts;
    }, [options]);
    const Icon = catalog === 'workspaces' ? FolderSearch : Database;

    function keyboard(event: KeyboardEvent<HTMLElement>) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            dismiss();
            return;
        }
        if (event.key === 'Enter' && event.target === search.current) {
            event.preventDefault(); // Searching the catalog must not submit the destination form.
            if (visible.length) choose(visible[0]);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const buttons = Array.from(list.current?.querySelectorAll('button') ?? []);
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            if (event.target !== search.current && index === -1) return;
            event.preventDefault();
            const next = index + (event.key === 'ArrowDown' ? 1 : -1);
            if (next < 0) search.current?.focus();
            else buttons[Math.min(next, buttons.length - 1)]?.focus();
        }
    }

    return (
        <section id={id} aria-label={catalog === 'workspaces' ? 'Workspace picker' : 'Model picker'}
            className="workspace-picker" onKeyDown={keyboard}>
            <div className="workspace-picker-search">
                <Search size={15} aria-hidden="true" />
                <input type="search" autoFocus ref={search} aria-label={`Filter ${catalog}`}
                    placeholder={`Filter ${catalog}`} value={filter} onChange={event => setFilter(event.target.value)} />
                <button type="button" aria-label="Close picker" onClick={dismiss}><X size={15} /></button>
            </div>
            {error ? <p className="workspace-picker-error" role="alert">{error}</p> : (
                <>
                    <p className="workspace-picker-status" role="status">
                        {loading ? `Loading ${catalog}…` : !options.length
                            ? (catalog === 'workspaces' ? 'No workspaces with XMLA access found.' : 'No models found on this server.')
                            : !visible.length ? `No matching ${catalog}.`
                            : `${visible.length} ${visible.length === 1 ? catalog.slice(0, -1) : catalog}`}
                    </p>
                    {!!hiddenCount && <p className="workspace-picker-note">
                        {hiddenCount} {hiddenCount === 1 ? 'workspace has' : 'workspaces have'} no XMLA capacity.
                    </p>}
                    {!!visible.length && <ul ref={list} className="workspace-picker-list">
                        {visible.map(option => <li key={'id' in option ? option.id : option.name}>
                            <button type="button" onClick={() => choose(option)}>
                                <Icon size={15} aria-hidden="true" />
                                <span>
                                    {option.name}
                                    {'id' in option && (nameCounts.get(option.name.toLowerCase()) ?? 0) > 1 &&
                                        <small>{option.id}</small>}
                                </span>
                            </button>
                        </li>)}
                    </ul>}
                </>
            )}
        </section>
    );
}

export function DeploymentTargetFields({ session, capabilities, server, database, disabled, databaseLabel,
    onServerChange, onDatabaseChange }: {
    session: LiveSession;
    capabilities: string[];
    server: string;
    database: string;
    disabled: boolean;
    databaseLabel: string;
    onServerChange(value: string): void;
    onDatabaseChange(value: string): void;
}) {
    const [workspaceId, setWorkspaceId] = useState<string>();
    const [picker, setPicker] = useState<Picker>();
    const discovery = useRef<{ session: LiveSession; controller: AbortController } | null>(null);
    const workspaceButton = useRef<HTMLButtonElement>(null);
    const modelButton = useRef<HTMLButtonElement>(null);
    const databaseInput = useRef<HTMLInputElement>(null);
    const formId = useId();
    const desktopCatalog = window.tomixCatalog;
    const canBrowseWorkspaces = capabilities.includes('workspace.list') || !!desktopCatalog;
    const canBrowseModels = capabilities.includes('workspace.models') || !!desktopCatalog;

    useEffect(() => () => {
        if (discovery.current?.session === session) discovery.current.controller.abort();
    }, [session]);
    useEffect(() => {
        if (disabled) cancelBrowse();
    }, [disabled]);

    function cancelBrowse() {
        discovery.current?.controller.abort();
        setPicker(undefined);
    }
    async function browse(catalog: Catalog, endpoint = server.trim(), id = workspaceId) {
        discovery.current?.controller.abort();
        const request = new AbortController();
        discovery.current = { session, controller: request };
        // A running session from an earlier release can use the current desktop CLI for discovery.
        // Keep configuration and all model edits on the session that owns the pending changes.
        const method = catalog === 'workspaces' ? 'workspace.list' : 'workspace.models';
        const fallback = capabilities.includes(method) ? undefined : desktopCatalog;
        const cancelFallback = () => {
            if (discovery.current?.controller === request) fallback?.cancel();
        };
        if (fallback) request.signal.addEventListener('abort', cancelFallback, { once: true });
        setPicker({ catalog, options: [], loading: true });
        try {
            let result: Picker;
            if (catalog === 'workspaces') {
                const { workspaces, hiddenCount } = fallback
                    ? await fallback.workspaces()
                    : await session.call<WorkspaceListing>(method, {}, { signal: request.signal });
                result = { catalog, options: workspaces, hiddenCount, loading: false };
            } else {
                const { models } = fallback
                    ? await fallback.models(endpoint, id)
                    : await session.call<ModelListing>(method, { server: endpoint, workspaceId: id }, { signal: request.signal });
                result = { catalog, options: models, loading: false };
            }
            if (!request.signal.aborted) setPicker(result);
        } catch (reason) {
            if (!request.signal.aborted)
                setPicker({ catalog, options: [], loading: false, error: errorMessage(reason) });
        } finally {
            request.signal.removeEventListener('abort', cancelFallback);
            if (discovery.current?.controller === request) discovery.current = null;
        }
    }
    function changeServer(value: string) {
        cancelBrowse();
        setWorkspaceId(undefined);
        onServerChange(value);
    }
    function changeDatabase(value: string) {
        cancelBrowse();
        onDatabaseChange(value);
    }
    function choose(option: Choice) {
        if ('server' in option) {
            changeServer(option.server);
            setWorkspaceId(option.id);
            if (canBrowseModels) void browse('models', option.server, option.id);
            else databaseInput.current?.focus();
        } else {
            changeDatabase(option.name);
            databaseInput.current?.focus();
        }
    }
    function togglePicker(catalog: Catalog) {
        if (picker?.catalog === catalog) cancelBrowse();
        else void browse(catalog);
    }
    function results(catalog: Catalog) {
        if (picker?.catalog !== catalog) return null;
        return <PickerResults key={catalog} id={`${formId}-${catalog}`} picker={picker} choose={choose}
            dismiss={() => {
                cancelBrowse();
                (catalog === 'workspaces' ? workspaceButton : modelButton).current?.focus();
            }} />;
    }

    return <>
        <div className="workspace-target">
            <label htmlFor={`${formId}-server`}>Workspace or XMLA server</label>
            <div className="workspace-field-action">
                <input id={`${formId}-server`} autoFocus required value={server} disabled={disabled}
                    placeholder="Workspace name or server address" onChange={event => changeServer(event.target.value)} />
                {canBrowseWorkspaces && (
                    <button type="button" ref={workspaceButton} disabled={disabled}
                        aria-expanded={picker?.catalog === 'workspaces'}
                        aria-controls={picker?.catalog === 'workspaces' ? `${formId}-workspaces` : undefined}
                        onClick={() => togglePicker('workspaces')}>Browse workspaces</button>
                )}
            </div>
            {results('workspaces')}
        </div>
        <div className="workspace-target">
            <label htmlFor={`${formId}-database`}>{databaseLabel}</label>
            <div className="workspace-field-action">
                <input id={`${formId}-database`} ref={databaseInput} required value={database} disabled={disabled}
                    placeholder="Existing or new database name" onChange={event => changeDatabase(event.target.value)} />
                {canBrowseModels && (
                    <button type="button" ref={modelButton} disabled={disabled || !server.trim()}
                        aria-expanded={picker?.catalog === 'models'}
                        aria-controls={picker?.catalog === 'models' ? `${formId}-models` : undefined}
                        onClick={() => togglePicker('models')}>Browse models</button>
                )}
            </div>
            {results('models')}
        </div>
    </>;
}
