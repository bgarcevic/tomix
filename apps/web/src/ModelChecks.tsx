import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCheck, ChevronRight, CircleAlert, Info, LoaderCircle, RefreshCw, X } from 'lucide-react';
import type { LiveSession, ModelObject, Snapshot, Status } from './session';
import './model-checks.css';

interface Issue { objectName: string; code: string; message: string }
interface Validation { errors: Issue[]; warnings: Issue[] }
interface BestPractices {
    rulesEvaluated: number;
    ruleErrors: number;
    results: {
        severityLabel: string; objectType: string; objectPath: string; ruleId: string; ruleName: string; description: string;
    }[];
}
type Finding = {
    source: 'Validation' | 'Best practices';
    level: 'Error' | 'Warning' | 'Info';
    path: string;
    type?: string;
    code: string;
    message: string;
    description?: string;
};
type Report = { findings: Finding[]; problems: string[]; rules?: number };
const levelOrder = { Error: 0, Warning: 1, Info: 2 };

async function check(session: LiveSession, version: number, methods: string[], signal: AbortSignal) {
    const report: Report = { findings: [], problems: [] };
    const options = { signal };
    // These are independent reads of the published session. Report a failed check
    // separately so it never looks like a clean bill of health.
    async function validation() {
        const { data, version: checked } = await session.readVersioned<Validation>('dax.check', {}, options);
        if (checked !== version) throw new Error('The model changed during validation. Run the checks again.');
        for (const [level, issues] of [['Error', data.errors], ['Warning', data.warnings]] as const) {
            for (const issue of issues) report.findings.push({
                source: 'Validation', level, path: issue.objectName, code: issue.code, message: issue.message,
            });
        }
    }
    async function practices() {
        const { data, version: checked } = await session.readVersioned<BestPractices>('bpa.run', {}, options);
        if (checked !== version) throw new Error('The model changed during the rule check. Run the checks again.');
        report.rules = data.rulesEvaluated;
        if (data.ruleErrors) report.problems.push(`${data.ruleErrors} best practice rules could not run.`);
        for (const item of data.results) report.findings.push({
            source: 'Best practices',
            level: item.severityLabel === 'Error' || item.severityLabel === 'Warning' ? item.severityLabel : 'Info',
            path: item.objectPath, type: item.objectType, code: item.ruleId,
            message: item.ruleName, description: item.description,
        });
    }
    const checks: Promise<void>[] = [];
    if (methods.includes('dax.check')) checks.push(validation());
    else report.problems.push('Validation is unavailable in this session.');
    if (methods.includes('bpa.run')) checks.push(practices());
    else report.problems.push('Best practice rules are unavailable in this session.');
    for (const result of await Promise.allSettled(checks))
        if (result.status === 'rejected') report.problems.push(result.reason?.message ?? String(result.reason));
    report.findings.sort((a, b) => levelOrder[a.level] - levelOrder[b.level] || a.path.localeCompare(b.path));
    return report;
}

export function ModelChecks({ session, status, model, capabilities, pendingDraft, select, close }: {
    session: LiveSession | null; status?: Status; model: Snapshot; capabilities: string[]; pendingDraft: boolean;
    select(object: ModelObject): void; close(): void;
}) {
    const [report, setReport] = useState<Report>();
    const [revision, setRevision] = useState(0);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('All');
    const [limit, setLimit] = useState(100);
    const version = status?.version;
    const transaction = !!status?.transaction;
    const ready = !!session && version !== undefined && !transaction;

    useEffect(() => {
        setReport(undefined);
        if (!session || version === undefined || transaction) return;
        const request = new AbortController();
        // Coalesce the bursts of edits emitted by a connected agent.
        const timer = setTimeout(async () => {
            const result = await check(session, version, capabilities, request.signal);
            if (!request.signal.aborted) setReport(result);
        }, 200);
        return () => { clearTimeout(timer); request.abort(); };
    }, [session, version, transaction, capabilities, revision]);

    const byPath = useMemo(() => {
        const paths = new Map<string, ModelObject[]>();
        for (const o of model.objects) {
            if (!paths.has(o.path)) paths.set(o.path, []);
            paths.get(o.path)!.push(o);
        }
        return paths;
    }, [model]);
    const findings = report?.findings ?? [];
    const words = query.trim().toLowerCase().split(/\s+/);
    const matches = findings.filter(f => {
        if (filter !== 'All' && filter !== f.level && filter !== f.source) return false;
        const text = [f.path, f.code, f.message, f.description].join(' ').toLowerCase();
        return words.every(word => text.includes(word));
    });
    function render(f: Finding, index: number) {
        const objects = byPath.get(f.path);
        const object = f.type === 'Model' ? model.root : f.type ? objects?.find(o => o.type === f.type)
            : objects?.length === 1 ? objects[0] : undefined;
        const Icon = f.level === 'Error' ? CircleAlert : f.level === 'Warning' ? AlertTriangle : Info;
        const content = <>
            <Icon data-level={f.level} size={15} aria-label={f.level} />
            <strong>{f.path}</strong>
            <span>{f.message}<small>{f.code}</small></span>
            {object && <ChevronRight size={14} />}
        </>;
        return object
            ? <button className="finding" key={index} onClick={() => select(object)} title={f.description}>{content}</button>
            : <div className="finding" key={index} title={f.description}>{content}</div>;
    }
    return <section className="model-checks" aria-label="Model checks">
        <div className="checks-head">
            <h2>Model checks</h2>
            <select aria-label="Show findings" value={filter} onChange={e => { setFilter(e.target.value); setLimit(100); }}>
                <option value="All">All ({findings.length})</option>
                {['Error', 'Warning', 'Info', 'Validation', 'Best practices'].map(label =>
                    <option key={label} value={label}>{label} ({findings.filter(f => f.level === label || f.source === label).length})</option>)}
            </select>
            <input type="search" aria-label="Filter findings" placeholder="Filter findings" value={query}
                onChange={e => { setQuery(e.target.value); setLimit(100); }} />
            <button disabled={!ready || !report} onClick={() => setRevision(r => r + 1)}
                title="Run checks again" aria-label="Run checks again"><RefreshCw size={14} /></button>
            <button onClick={close} title="Close model checks" aria-label="Close model checks"><X size={15} /></button>
        </div>
        <div className="checks-summary" role="status">
            {report ? <>{matches.length} of {findings.length} findings{report.rules !== undefined && ` · ${report.rules} rules evaluated`}</>
                : !session ? 'Waiting for the session…' : transaction ? 'Waiting for edits to finish…'
                : <><LoaderCircle size={13} />Checking the model…</>}
            {pendingDraft && <span>Draft edits are excluded</span>}
        </div>
        <div className="findings-list" key={filter + query}>
            {report?.problems.map((issue, i) => <p role="alert" key={i}>{issue}</p>)}
            {report && !matches.length && (findings.length ? <p>No matching findings</p> :
                !report.problems.length && <p><CheckCheck size={16}/>No issues found</p>)}
            {matches.slice(0, limit).map(render)}
            {matches.length > limit && <button onClick={() => setLimit(n => n + 100)}>Show more findings</button>}
        </div>
    </section>;
}
