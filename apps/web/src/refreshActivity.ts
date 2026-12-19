import type { DataTarget, RefreshProgress } from './session';

export type RefreshScope = { kind: 'model' } | { kind: 'table'; table: string };
export interface RefreshMetrics { rows: number; queryMs: number; readMs: number; totalMs: number }
export interface TableMetrics extends RefreshMetrics {
    table: string;
    processMs: number;
    partitions?: (RefreshMetrics & { partition: string })[] | null;
}
export interface RefreshResult {
    durationMs: number;
    tables: TableMetrics[];
    totals?: (RefreshMetrics & { processMs: number }) | null;
    phases?: { phase: string; count: number; durationMs: number }[] | null;
}
export interface RefreshRun {
    id: number;
    scope: RefreshScope;
    target: DataTarget;
    mirror: boolean;
    state: 'running' | 'canceling' | 'canceled' | 'done' | 'failed' | 'unknown';
    canCancel: boolean;
    activity: RefreshActivity;
    finishedAt?: number;
    result?: RefreshResult;
    error?: string;
}

export function refreshInProgress(state?: RefreshRun['state']) {
    return state === 'running' || state === 'canceling';
}

interface TableActivity {
    started?: number;
    finishedAt?: number;
    phase: string;
    partition?: string;
    rows?: number;
}

const phaseLabels: Record<string, string> = {
    query: 'Querying source', read: 'Reading rows', compress: 'Compressing',
    hierarchies: 'Hierarchies', 'calculated columns': 'Calculated columns',
    calculatedColumns: 'Calculated columns', relationships: 'Relationships', calculationScript: 'Calculation script',
    sequencePoint: 'Sequence point', load: 'Data load', committing: 'Committing', commit: 'Commit', done: 'Finished',
};
export function phaseLabel(phase: string) { return phaseLabels[phase] ?? phase; }

// The log samples this request's trace independently so row events don't rerender the editor.
export class RefreshActivity {
    readonly started = Date.now();
    readonly tables = new Map<string, TableActivity>();
    readonly events: { time: number; text: string }[] = [];
    omittedEvents = 0;
    private stage?: string;

    report = (message: string, event?: RefreshProgress) => {
        const time = Date.now();
        const table = event?.table;
        let text: string;
        if (table && event) {
            const previous = this.tables.get(table);
            const phase = event.completed ? 'done' : event.phase ?? 'Processing';
            this.tables.set(table, { started: previous?.started ?? (event.completed ? undefined : time), finishedAt: event.completed ? time : undefined,
                phase, partition: event.partition, rows: event.rowsRead ?? previous?.rows });
            if (previous?.phase === phase && previous.partition === event.partition) return;
            text = [table, event.partition, phaseLabel(phase)].filter(Boolean).join(' · ');
        } else {
            text = event?.phase ? phaseLabel(event.phase) : message;
            if (this.stage === text) return;
            this.stage = text;
            if (event?.completed) {
                for (const activity of this.tables.values()) activity.finishedAt ??= time;
            }
        }
        if (this.events.length === 500) { this.events.shift(); this.omittedEvents++; }
        this.events.push({ time, text });
    };
}

// When tracing is unavailable, the host still names the tables in scope with all-zero counters.
export function hasMeasurements(table: TableMetrics) {
    return !!table.partitions?.length || !!(table.rows || table.queryMs || table.readMs || table.totalMs || table.processMs);
}
