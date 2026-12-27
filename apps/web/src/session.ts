// The protocol single-quotes path segments containing a slash and doubles embedded quotes.
export function tablePath(path: string) {
    return path.match(/^'(?:''|[^'])*'(?=\/|$)|^[^/]+/)?.[0] ?? path;
}

export interface ModelObject {
    id: string;
    type: string;
    path: string;
    name: string;
    isHidden?: boolean;
    dataType?: string;
    displayFolder?: string;
}
export interface Snapshot {
    name: string;
    root?: ModelObject;
    objects: ModelObject[];
}
export interface DataTarget {
    server: string;
    database: string;
}
// Short presentation label only. Requests and connection checks always use the full server string.
export function serverLabel(server: string) {
    const name = /^powerbi:\/\/api\.powerbi\.com\/v1\.0\/myorg\/([^/?#]+)\/?$/i.exec(server)?.[1];
    if (!name) return server;
    try { return decodeURIComponent(name); } catch { return name; }
}

export interface Status {
    workspace?: DataTarget;
    dataTarget?: DataTarget;
    unsavedTables?: string[];
    database?: string;
    model: string;
    source: string;
    dirty: boolean;
    state: string;
    version: number;
    canReload: boolean;
    sourceUnavailable: boolean;
    undoSteps: number;
    redoSteps: number;
    transaction: { client: string } | null;
}
export interface HistoryStep {
    transaction: string;
    label: string;
    changes: number;
    undone: boolean;
}
export interface Detail extends Omit<ModelObject, 'name'> {
    properties: Record<string, unknown>;
    writableProperties?: string[];
    propertyChoices?: Record<string, string[]>;
    relationshipName?: string;
}
export interface Reference {
    objectName: string;
    objectType: string;
    path: string;
}
export interface Dependencies {
    upstream: Reference[];
    downstream: Reference[];
}
export interface QueryTimings {
    totalMs: number;
    totalCpuMs: number;
    formulaEngineMs: number;
    storageEngineMs: number;
    storageEngineCpuMs: number;
    storageEngineQueryCount: number;
    storageEngineCacheHits: number;
}
export interface QueryGrid {
    server: string;
    database: string;
    columns: { name: string }[];
    rows: unknown[][];
    truncated: boolean;
    durationMs?: number;
    timings?: QueryTimings;
}
export interface CompletedQuery {
    timingWarning?: string;
    client: string;
    query: string;
    result: QueryGrid;
}
export interface QueryRun extends CompletedQuery {
    id: number;
    tabId?: number;
}
export interface QueryLogItem {
    id: number;
    time: number;
    query: string;
    client: string;
    database: string;
    rows: number;
    truncated: boolean;
    durationMs?: number;
}
export interface Change {
    id?: string;
    path: string;
    oldPath?: string;
    change: string;
    properties?: string[];
}
export interface SessionEvent {
    transaction?: string;
    changes?: Change[];
    origin?: { kind: string };
    version?: number;
}
interface Init {
    capabilities: { methods: string[]; notifications?: string[]; refreshCancellation?: boolean };
}
interface Reply<T> {
    data: T;
    diagnostics?: { code?: string; message: string }[];
    version: number;
}
export interface RefreshProgress {
    table?: string;
    partition?: string;
    phase?: string;
    rowsRead?: number;
    completed: boolean;
}
type ProgressCallback = (message: string, refresh?: RefreshProgress, stage?: string) => void;
interface RequestOptions {
    signal?: AbortSignal;
    onProgress?: ProgressCallback;
    /** Keep receiving progress and the terminal reply when cancellation is requested. */
    waitForCancelReply?: boolean;
}
interface PendingRequest {
    resolve(value: unknown): void;
    reject(reason: Error): void;
    onProgress?: ProgressCallback;
}

// Query replies and query.completed notifications both carry raw JSON numbers.
// Chromium exposes the original token to the reviver, before IEEE-754 rounding.
function parseMessage(raw: string) {
    if (!raw.includes('"rows"') || !/\d{16}/.test(raw)) return JSON.parse(raw);
    return JSON.parse(raw, function (this: unknown, _key, value, context?: { source?: string }) {
        if (typeof value === 'number' && !Number.isSafeInteger(value) && Array.isArray(this) &&
            context?.source && /^-?\d+$/.test(context.source)) return BigInt(context.source);
        return value;
    });
}

export class LiveSession {
    private socket: WebSocket;
    private sequence = 0;
    private reportsProgress = false;
    supportsRefreshCancellation = false;
    private pending = new Map<number, PendingRequest>();
    readonly ready: Promise<Init>;

    constructor(
        onEvent: (method: string, event: SessionEvent) => void,
        onClose: () => void,
        onQuery: (run: CompletedQuery) => void,
    ) {
        const url = new URL('/ws', location.href);
        url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        url.searchParams.set('token', new URLSearchParams(location.search).get('token') || '');
        const socket = (this.socket = new WebSocket(url));
        this.ready = new Promise((resolve, reject) => {
            socket.onopen = () =>
                this.request<Init>('initialize', {
                    protocolVersion: '0',
                    clientInfo: { name: 'tomix-editor' },
                    capabilities: { queryResults: true },
                }).then(init => {
                    this.reportsProgress = init.capabilities.notifications?.includes('$/progress') ?? false;
                    this.supportsRefreshCancellation = init.capabilities.refreshCancellation === true;
                    resolve(init);
                }, reject);
            socket.onclose = () => {
                const reason = Object.assign(new Error('Disconnected from the Tomix session.'), { code: 'TOMIX_SESSION_DISCONNECTED' });
                reject(reason);
                this.pending.forEach((waiter) => waiter.reject(reason));
                this.pending.clear();
                onClose();
            };
        });
        socket.onmessage = (event) => {
            const message = parseMessage(event.data);
            if (message.method === '$/progress') {
                const progress = message.params;
                if (typeof progress?.message === 'string')
                    this.pending.get(progress.token)?.onProgress?.(progress.message, progress.refresh, progress.stage);
                return;
            }
            if (message.method === 'query.completed') {
                onQuery(message.params);
                return;
            }
            if (message.method) {
                onEvent(message.method, message.params || {});
                return;
            }
            const waiter = this.pending.get(message.id);
            if (!waiter) return;
            this.pending.delete(message.id);
            if (message.error) {
                const { message: msg, data } = message.error;
                waiter.reject(message.error.code === -32800 ? new DOMException(msg, 'AbortError')
                    : Object.assign(new Error([msg, data?.hint].filter(Boolean).join(' ')), { code: data?.code }));
            } else waiter.resolve(message.result);
        };
    }

    close() {
        this.socket.close();
    }

    private request<T>(method: string, params: object, { signal, onProgress, waitForCancelReply }: RequestOptions = {}): Promise<T> {
        signal?.throwIfAborted();
        if (this.socket.readyState !== WebSocket.OPEN)
            return Promise.reject(new Error('The model session is disconnected.'));
        const id = ++this.sequence;
        const cancel = () => {
            const waiter = this.pending.get(id);
            if (!waiter) return;
            if (!waitForCancelReply) {
                this.pending.delete(id);
                waiter.reject(new DOMException('The request was canceled.', 'AbortError'));
            }
            if (this.socket.readyState === WebSocket.OPEN)
                this.socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } }));
        };
        return new Promise<T>((resolve, reject) => {
            this.pending.set(id, { resolve: (value) => resolve(value as T), reject, onProgress });
            signal?.addEventListener('abort', cancel, { once: true });
            const payload = onProgress && this.reportsProgress ? { ...params, progressToken: id } : params;
            this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params: payload }));
        }).finally(() => {
            this.pending.delete(id);
            signal?.removeEventListener('abort', cancel);
        });
    }

    readVersioned<T>(method: string, params: object = {}, options?: RequestOptions) {
        return this.request<Reply<T>>(method, params, options);
    }

    async call<T>(method: string, params: object = {}, options?: RequestOptions): Promise<T> {
        return (await this.readVersioned<T>(method, params, options)).data;
    }
}
