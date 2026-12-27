import { useRef, useState } from 'react';
import { Check, Layers3 } from 'lucide-react';
import type { LiveSession, ModelObject } from './session';
import './bulk-panel.css';

type Props = {
  measures: ModelObject[]; session: LiveSession; disabled: boolean;
  setBusy(value: boolean): void; onDirtyChange(value: boolean): void; onDone(): void;
};
const properties = [
  { key: 'displayFolder', label: 'Display folder' },
  { key: 'formatString', label: 'Format string' },
] as const;
type Property = typeof properties[number]['key'];

export function BulkPanel({ measures, session, disabled, setBusy, onDirtyChange, onDone }: Props) {
  // An absent key leaves the property alone. An explicitly empty value clears it.
  const [updates, setUpdates] = useState<Partial<Record<Property, string>>>({});
  const [error, setError] = useState('');
  const applying = useRef(false);
  const dirty = Object.keys(updates).length > 0;
  function update(key: Property, value?: string) {
    const next = { ...updates };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setUpdates(next);
    onDirtyChange(Object.keys(next).length > 0);
    setError('');
  }
  async function apply() {
    if (!dirty || disabled || applying.current || measures.length < 2) return;
    applying.current = true;
    setBusy(true);
    setError('');
    let transaction = false;
    try {
      await session.call('transaction.begin', { label: `Edit ${measures.length} measures` });
      transaction = true;
      for (const measure of measures)
        await session.call('object.set', { id: measure.id, type: 'Measure', set: updates });
      await session.call('transaction.commit');
      transaction = false;
      setUpdates({});
      onDirtyChange(false);
      onDone();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (transaction) {
        try { await session.call('transaction.rollback'); }
        catch (rollback) {
          setError(`${message} · ${rollback instanceof Error ? rollback.message : String(rollback)}. Check the session history before retrying.`);
          return;
        }
      }
      setError(message);
    } finally { applying.current = false; setBusy(false); }
  }
  return <section className="sheet bulk-panel">
    <div className="breadcrumb">Model / Selection</div>
    <div className="page-heading"><div className="heading-icon"><Layers3/></div><h1>{measures.length} measures selected</h1></div>
    <div className="bulk-fields">{properties.map(({ key, label }) => <div key={key} className="bulk-field">
      <label><input type="checkbox" checked={key in updates} disabled={disabled}
        onChange={event => update(key, event.target.checked ? '' : undefined)}/>{label}</label>
      {key in updates && <input aria-label={`New ${label.toLowerCase()}`} disabled={disabled} value={updates[key] ?? ''}
        placeholder="Leave empty to clear this property" onChange={event => update(key, event.target.value)}/>}
    </div>)}</div>
    {error && <div role="alert" className="banner error">{error}</div>}
    <div className="action-row"><button className="primary" disabled={!dirty || disabled} onClick={apply}><Check size={15}/>Apply to {measures.length} measures</button></div>
    <details className="bulk-list"><summary>Selected measures ({measures.length})</summary><ul>{measures.map(o => <li key={o.id}>{o.path}</li>)}</ul></details>
  </section>;
}
