import { useEffect, useRef, useState } from 'react';
import type { DataTarget, LiveSession } from './session';

type Parameter = { name: string; type: string; expression: string };
type Values = Record<string, string>;
type Catalog = { parameters: Parameter[]; overrides: Values; revision?: string };
type Review = { catalog: Catalog; values: Values };

export function useParameterOverrides(session: LiveSession, source: string, scope: 'mirror' | 'deployment') {
    const request = useRef<AbortController | undefined>(undefined);
    const [review, setReview] = useState<Review>();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    function clear() {
        request.current?.abort();
        request.current = undefined;
        setReview(undefined);
        setLoading(false);
        setError('');
    }

    useEffect(() => {
        clear();
        return () => request.current?.abort();
    }, [session, source, scope]);

    async function load(target: DataTarget) {
        clear();
        const controller = new AbortController();
        request.current = controller;
        setLoading(true);
        try {
            const method = scope === 'mirror' ? 'workspace.parameters' : 'deploy.parameters';
            const catalog = await session.call<Catalog>(method, target, { signal: controller.signal });
            if (!controller.signal.aborted) setReview({ catalog, values: catalog.overrides });
        } catch (reason) {
            if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            if (request.current === controller) {
                request.current = undefined;
                setLoading(false);
            }
        }
    }

    function change(name: string, value?: string) {
        setReview(current => {
            if (!current) return current;
            if (value !== undefined) return { ...current, values: { ...current.values, [name]: value } };
            const values = { ...current.values };
            delete values[name];
            return { ...current, values };
        });
    }

    const changed = scope === 'mirror' && review && (Object.keys(review.values).length !== Object.keys(review.catalog.overrides).length ||
        Object.entries(review.values).some(([name, value]) => !Object.hasOwn(review.catalog.overrides, name) || review.catalog.overrides[name] !== value));
    const mirrorUpdate = changed ? { parameterOverrides: review.values, expectedParameterRevision: review.catalog.revision } : undefined;
    return { scope, review, loading, error, load, clear, change, mirrorUpdate };
}

function valueHint(type: string) {
    switch (type.toLowerCase()) {
        case 'date': return 'YYYY-MM-DD';
        case 'datetime': return 'YYYY-MM-DDTHH:mm:ss';
        case 'datetimezone': return 'YYYY-MM-DDTHH:mm:ss±HH:mm';
        case 'time': return 'HH:mm:ss';
        case 'duration': return 'd.hh:mm:ss';
        case 'any': return 'JSON scalar, e.g. "Sandbox"';
        default: return '';
    }
}

export function ParameterOverrides({ editor, target, disabled }: {
    editor: ReturnType<typeof useParameterOverrides>; target: DataTarget; disabled: boolean;
}) {
    const { review, loading, error, change } = editor;
    const [expanded, setExpanded] = useState(!!review);
    const mirror = editor.scope === 'mirror';
    const valueLabel = mirror ? 'Mirror value' : 'Deployment value';
    const orphaned = review && Object.keys(review.values).filter(name => !review.catalog.parameters.some(p => p.name === name));
    return <details className="mirror-parameters" open={expanded} onToggle={event => {
        const open = event.currentTarget.open;
        setExpanded(open);
        if (open && !disabled && !review && !loading && !error) void editor.load(target);
    }}>
        <summary aria-disabled={disabled} onClick={event => { if (disabled) event.preventDefault(); }}>
            {mirror ? 'Mirror parameter overrides' : 'Parameter overrides'}
        </summary>
        <p>{mirror
            ? 'Checked values apply to this mirror on deploy and sync. The primary keeps its own values.'
            : 'Checked values apply to this deployment only. Your local model keeps its own values.'}</p>
        {!mirror && review && Object.keys(review.catalog.overrides).length > 0 &&
            <p>The initial selections come from this mirror’s saved overrides.</p>}
        {loading && <p role="status">Reading parameters from the saved primary…</p>}
        {error && <p role="alert" className="banner error">{error}</p>}
        {error && <button type="button" disabled={disabled} onClick={() => void editor.load(target)}>Retry</button>}
        {review && !review.catalog.parameters.length && <p>No supported Power Query parameters in the saved primary.</p>}
        {review?.catalog.parameters.map(parameter => {
            const { name, type, expression } = parameter;
            const checked = Object.hasOwn(review.values, name);
            const logical = ['logical', 'true/false'].includes(type.toLowerCase());
            const defaultValue = logical ? String(expression !== 'false') : '';
            const initialValue = Object.hasOwn(review.catalog.overrides, name) ? review.catalog.overrides[name] : defaultValue;
            return <div key={name} className="mirror-parameter">
                <label className="mirror-parameter-name">
                    <input type="checkbox" checked={checked} disabled={disabled} aria-label={`Override ${name}`}
                        onChange={event => change(name, event.target.checked ? initialValue : undefined)} />
                    <strong>{name}</strong><small>{type}</small>
                </label>
                <span className="parameter-primary">Primary <code>{expression}</code></span>
                {checked && <label>{valueLabel}
                    {logical ? <select aria-label={`${valueLabel} for ${name}`} value={review.values[name].toLowerCase()} disabled={disabled}
                        onChange={event => change(name, event.target.value)}>
                        <option value="true">True</option><option value="false">False</option>
                    </select> : <input aria-label={`${valueLabel} for ${name}`} value={review.values[name]} disabled={disabled}
                        autoComplete="off" spellCheck={false} placeholder={valueHint(type)}
                        onChange={event => change(name, event.target.value)} />}
                </label>}
            </div>;
        })}
        {orphaned?.map(name => <div key={name} className="mirror-parameter">
            <label className="mirror-parameter-name"><input type="checkbox" checked disabled={disabled}
                aria-label={`Override ${name}`} onChange={() => change(name)} /><strong>{name}</strong></label>
            <span className="parameter-primary">This parameter is missing or unsupported. Uncheck it to remove its override.</span>
        </div>)}
    </details>;
}
