import { Fragment, useEffect, useState } from 'react';
import { Ban, Check, CircleAlert, CircleHelp, History, LoaderCircle, Square, X } from 'lucide-react';
import type { DataRefresh } from './DataRefresh';
import { hasMeasurements, phaseLabel, refreshInProgress, type RefreshRun } from './refreshActivity';
import './refresh-log.css';

const number = new Intl.NumberFormat();
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const statusText = { running: 'Running', canceling: 'Canceling', canceled: 'Canceled', done: 'Completed', failed: 'Failed', unknown: 'Outcome unknown' };
const statusIcon = { running: LoaderCircle, canceling: LoaderCircle, canceled: Ban, done: Check, failed: CircleAlert, unknown: CircleHelp };

function duration(ms: number | undefined) {
    if (ms === undefined) return '—';
    if (ms < 1000) return ms ? `${ms} ms` : '0s';
    if (ms < 10000) return `${+(ms / 1000).toFixed(1)}s`;
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const tail = String(seconds % 60).padStart(2, '0') + 's';
    return minutes < 60 ? `${minutes}m ${tail}` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ${tail}`;
}

function runLabel(run: RefreshRun) {
    return run.scope.kind === 'model' ? 'Whole model' : run.scope.table;
}

export function RefreshLogButton({ refresh }: { refresh: DataRefresh }) {
    const state = refresh.operation?.state;
    return <button id="refresh-log-button" className="refresh-log-button" aria-expanded={refresh.logOpen}
        aria-controls="refresh-log" onClick={() => refresh.setLogOpen(!refresh.logOpen)}>
        <History size={14} />Refresh log
        {state && state !== 'done' && <span className={`refresh-status ${state}`}>{statusText[state]}</span>}
    </button>;
}

export function RefreshLog({ refresh }: { refresh: DataRefresh }) {
    if (!refresh.logOpen) return null;
    const run = refresh.runs.find(run => run.id === refresh.selectedId) ?? refresh.operation;
    function close() {
        refresh.setLogOpen(false);
        document.getElementById('refresh-log-button')?.focus();
    }
    return <section className="refresh-log" id="refresh-log" aria-label="Refresh log" onKeyDown={event => {
        if (event.key === 'Escape' && event.target instanceof HTMLElement && event.target.tagName !== 'SELECT') {
            event.stopPropagation();
            close();
        }
    }}>
        <div className="refresh-log-bar">
            <h2><History size={16} />Refresh log</h2>
            {run && <select aria-label="Refresh history" value={run.id} onChange={event => refresh.setSelectedId(Number(event.target.value))}>
                {refresh.runs.map(item => <option key={item.id} value={item.id}>
                    {clock.format(item.activity.started)} · {runLabel(item)} · {item.target.database} · {statusText[item.state]}
                </option>)}
            </select>}
            <button type="button" className="icon" aria-label="Hide refresh log" title="Hide refresh log" onClick={close}><X size={15} /></button>
        </div>
        {run ? <RunDetails key={run.id} run={run} cancel={refresh.cancel} /> : <p className="refresh-log-empty">No refreshes in this window yet.</p>}
    </section>;
}

function RunDetails({ run, cancel }: { run: RefreshRun; cancel(id: number): void }) {
    const { activity, result } = run;
    const [now, setNow] = useState(Date.now);
    const running = refreshInProgress(run.state);
    useEffect(() => {
        if (!running) return;
        const timer = window.setInterval(() => setNow(Date.now()), 250);
        return () => window.clearInterval(timer);
    }, [running]);
    const end = run.finishedAt ?? now;
    const measured = new Map(result?.tables.map(table => [table.table, table]));
    const names = new Set([...measured.keys(), ...activity.tables.keys()]);
    const latestEvent = activity.events.at(-1);
    const Icon = statusIcon[run.state];
    const summaryTotals = result?.totals && result.tables.some(hasMeasurements) ? result.totals : undefined;
    const allReported = result?.tables.every(hasMeasurements) && names.size === measured.size;
    return <div className="refresh-log-body">
        <div className="refresh-run-summary">
            <strong className={`refresh-status ${run.state}`} role="status"><Icon size={15} />{statusText[run.state]}</strong>
            <span>{run.mirror ? 'Workspace mirror' : 'Primary server'}</span>
            <strong>{run.target.database}</strong>
            <span className="refresh-server">{run.target.server}</span>
            <span role="timer" aria-label="Refresh elapsed time" title={running ? 'Time since this request started' : 'Refresh duration'}>Elapsed <b>{duration(result?.durationMs ?? Math.max(0, end - activity.started))}</b></span>
            {running && run.canCancel && <button type="button" className="cancel-refresh" disabled={run.state === 'canceling'}
                onClick={() => cancel(run.id)}><Square size={12} />Cancel refresh</button>}
        </div>
        {running && latestEvent && <div className="refresh-latest"><time>{clock.format(latestEvent.time)}</time>{latestEvent.text}</div>}
        {run.error && <p className="refresh-error" role="alert">{run.error}</p>}
        {names.size ? <div className="refresh-table-scroll"><table className="refresh-stats" aria-label="Refresh statistics">
            <thead><tr><th>Table / partition</th><th>Activity</th><th>Rows</th><th>Query</th><th>Read</th><th>Process</th>
                <th title="Server-reported duration, or time between observed table events">Time</th><th>Rows/s</th></tr></thead>
            <tbody>{[...names].map(name => {
                const live = activity.tables.get(name);
                const table = measured.get(name);
                const stats = table && hasMeasurements(table) ? table : undefined;
                const rows = stats?.rows ?? live?.rows;
                const observedMs = live?.started === undefined ? undefined : Math.max(0, (live.finishedAt ?? end) - live.started);
                const phase = stats || live?.finishedAt !== undefined ? 'Finished' : live ? phaseLabel(live.phase) : '—';
                return <Fragment key={name}><tr>
                    <th scope="row">{name}</th>
                    <td>{phase}{running && live?.partition && <small>{live.partition}</small>}</td>
                    <td>{rows === undefined ? '—' : number.format(rows)}</td>
                    <td>{duration(stats?.queryMs)}</td><td>{duration(stats?.readMs)}</td><td>{duration(stats?.processMs)}</td>
                    <td title={stats || !live ? undefined : 'Elapsed since the first observed event'}>{duration(stats?.totalMs ?? observedMs)}</td>
                    <td>{stats && stats.totalMs > 0 ? number.format(Math.round(stats.rows * 1000 / stats.totalMs)) : '—'}</td>
                </tr>{stats?.partitions && stats.partitions.length > 1 && stats.partitions.map(part => <tr key={part.partition} className="refresh-partition">
                    <th scope="row">{part.partition}</th><td></td><td>{number.format(part.rows)}</td>
                    <td>{duration(part.queryMs)}</td><td>{duration(part.readMs)}</td><td>—</td><td>{duration(part.totalMs)}</td><td>—</td>
                </tr>)}</Fragment>;
            })}</tbody>
            {summaryTotals && <tfoot><tr><th scope="row">{allReported ? 'Total' : 'Reported total'}</th><td></td>
                <td>{number.format(summaryTotals.rows)}</td><td>{duration(summaryTotals.queryMs)}</td><td>{duration(summaryTotals.readMs)}</td>
                <td>{duration(summaryTotals.processMs)}</td><td>{duration(summaryTotals.totalMs)}</td><td></td></tr></tfoot>}
        </table></div> : <p className="refresh-log-empty">{running ? 'Waiting for table activity from the server…' : 'No table statistics reported.'}</p>}
        {!!result?.phases?.length && <details className="refresh-disclosure"><summary>Processing phases ({result.phases.length})</summary>
            <table className="refresh-stats" aria-label="Processing phases"><thead><tr><th>Phase</th><th>Objects</th><th>Time</th></tr></thead>
                <tbody>{result.phases.map(p => <tr key={p.phase}><th scope="row">{phaseLabel(p.phase)}</th>
                    <td>{number.format(p.count)}</td><td>{duration(p.durationMs)}</td></tr>)}</tbody></table>
        </details>}
        <details className="refresh-disclosure"><summary>Activity log</summary>
            <ol className="refresh-events" aria-label="Refresh events">
                <li><time>{clock.format(activity.started)}</time>Refresh requested · {runLabel(run)}</li>
                {!!activity.omittedEvents && <li>{number.format(activity.omittedEvents)} earlier events omitted</li>}
                {activity.events.map((event, i) => <li key={i}><time>{clock.format(event.time)}</time>{event.text}</li>)}
                {run.finishedAt !== undefined && <li><time>{clock.format(run.finishedAt)}</time>{statusText[run.state]}</li>}
            </ol>
        </details>
    </div>;
}
