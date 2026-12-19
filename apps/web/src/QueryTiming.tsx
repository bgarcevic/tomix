import { ChartNoAxesColumn, Timer } from 'lucide-react';
import { Modal } from './Inspector';
import type { DataTarget, QueryTimings } from './session';
import type { QueryStatement } from './queryScript';

export type ProfileRequest = { statement: QueryStatement; target: DataTarget };

export function ProfileReview({ request, changed, close, run }: {
    request: ProfileRequest; changed: boolean; close(): void; run(): void;
}) {
    return <Modal title="Run with server timings?" close={close}>
        <p>Run this statement once with a temporary XMLA trace. Tomix keeps aggregate timings and leaves the server cache intact.</p>
        <div className="profile-review">
            <strong>{request.target.server} / {request.target.database}</strong>
            <pre>{request.statement.text}</pre>
        </div>
        {changed ? <p role="alert">The connection changed. Review the current destination and try again.</p> :
            <p className="hint">Tracing requires additional permissions and can take a few seconds to start.
                If tracing is unavailable, the query can still return rows.</p>}
        <div className="dialog-actions">
            <button onClick={close}>Cancel</button>
            <button className="primary" onClick={run} disabled={changed}><Timer size={15}/>Run with timings</button>
        </div>
    </Modal>;
}

const format = new Intl.NumberFormat();
const ms = (value: number) => format.format(value) + ' ms';

export function TimingSummary({ timings: t }: { timings: QueryTimings }) {
    const total = t.storageEngineMs + t.formulaEngineMs;
    const formula = total ? (100 * t.formulaEngineMs / total) : 0;
    return <section className="query-timing" aria-label="Server timings">
        <details>
            <summary>
                <span><ChartNoAxesColumn size={15} />Server <strong>{ms(t.totalMs)}</strong></span>
                {total > 0 && <span className="engine-ratio" aria-hidden="true">
                    <i style={{ width: formula + '%' }} />
                </span>}
                <span className="formula-time">Formula <strong>{ms(t.formulaEngineMs)}</strong></span>
                <span className="storage-time">Storage <strong>{ms(t.storageEngineMs)}</strong></span>
            </summary>
            <dl>
                <div><dt>Total CPU</dt><dd>{ms(t.totalCpuMs)}</dd></div>
                <div><dt>Storage CPU</dt><dd>{ms(t.storageEngineCpuMs)}</dd></div>
                <div><dt>Storage queries</dt><dd>{format.format(t.storageEngineQueryCount)}</dd></div>
                <div><dt>Cache hits</dt><dd>{format.format(t.storageEngineCacheHits)}</dd></div>
            </dl>
            <p>Formula time is estimated from server duration minus storage time. Parallel storage scans can overlap.</p>
        </details>
    </section>;
}
