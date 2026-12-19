import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { LiveSession } from './session';

export type ReadProps = { session: LiveSession | null; version?: number };

export function useObject<T>({ session, version }: ReadProps, path: string, type?: string) {
    const [result, setResult] = useState<{ data?: T; error?: string }>({});
    useEffect(() => {
        setResult({});
        if (!session) return;
        const request = new AbortController();
        const signal = request.signal;
        session.call<T>('object.get', { path, type }, { signal }).then(data => {
            if (!signal.aborted) setResult({ data });
        }).catch(reason => {
            if (!signal.aborted) setResult({ error: reason instanceof Error ? reason.message : String(reason) });
        });
        return () => request.abort();
    }, [session, version, path, type]);
    return result;
}

export function ReadStatus({ error }: { error?: string }) {
    return error ? <p className="hint" role="alert">{error}</p> :
        <span className="column-loading" role="status"><LoaderCircle size={14} />Loading…</span>;
}
