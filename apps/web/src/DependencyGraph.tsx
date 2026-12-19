import { ArrowRight, Calculator } from 'lucide-react';
import type { Dependencies, Reference } from './session';
import './dependency-graph.css';

// A draft on another object can change the incoming references shown here.
export function DependencyScope() {
  return <span className="dependency-scope" title="Dependencies reflect the shared session. Apply edits to update them.">Excludes drafts</span>;
}

function Links({ count, incoming }: { count: number; incoming: boolean }) {
  return <svg className="graph-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    {Array.from({ length: count }, (_, i) => {
      const y = (i + 0.5) * 100 / count;
      const path = incoming ? `M0,${y} C50,${y} 50,50 100,50` : `M0,50 C50,50 50,${y} 100,${y}`;
      return <path key={i} d={path} vectorEffect="non-scaling-stroke" />;
    })}
  </svg>;
}

export function DependencyGraph({ name, deps, hasDrafts, inspect }: {
  name: string; deps: Dependencies; hasDrafts: boolean; inspect(path: string): void;
}) {
  function nodes(rows: Reference[], empty: string) {
    return <div className="graph-column">{rows.length ? rows.map(row =>
      <button key={row.path + row.objectType} className="graph-node" title={row.path} onClick={() => inspect(row.path)}>
        <small>{row.objectType}</small><strong>{row.objectName}</strong>
      </button>) : <span className="graph-empty">{empty}</span>}</div>;
  }
  return <div className="dependency-graph">
    <div className="graph-labels"><span>Uses</span><span>Selected object</span><span>Used by</span></div>
    <div className="graph-content">
      {nodes(deps.upstream, 'No inputs')}
      <Links count={deps.upstream.length} incoming />
      <div className="graph-selected"><Calculator size={16}/><strong>{name}</strong></div>
      <Links count={deps.downstream.length} incoming={false} />
      {nodes(deps.downstream, 'No dependents')}
    </div>
    <div className="graph-legend"><ArrowRight size={14}/> Inputs to dependents{hasDrafts && <DependencyScope/>}</div>
  </div>;
}
