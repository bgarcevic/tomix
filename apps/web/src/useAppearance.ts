import { useLayoutEffect, useState } from 'react';

export type Appearance = 'light' | 'dark';

declare global {
    interface Window {
        tomixAppearance?: {
            get(): Appearance;
            set(mode: Appearance): Promise<void>;
            onChange(listener: (mode: Appearance) => void): () => void;
        };
    }
}

const storageKey = 'tomix.appearance';
const system = window.matchMedia('(prefers-color-scheme: dark)');

function browserMode(): Appearance {
    try {
        const saved = localStorage.getItem(storageKey);
        if (saved === 'light' || saved === 'dark') return saved;
    } catch { /* The browser may disable storage. */ }
    return system.matches ? 'dark' : 'light';
}

export function useAppearance() {
    const desktop = window.tomixAppearance;
    const [mode, setMode] = useState<Appearance>(() => desktop?.get() ?? browserMode());

    useLayoutEffect(() => {
        const sync = () => setMode(desktop?.get() ?? browserMode());
        if (desktop) {
            const unsubscribe = desktop.onChange(setMode);
            sync();
            return unsubscribe;
        }
        const storageChanged = (event: StorageEvent) => {
            if (event.key === storageKey || event.key === null) sync();
        };
        system.addEventListener('change', sync);
        window.addEventListener('storage', storageChanged);
        sync();
        return () => {
            system.removeEventListener('change', sync);
            window.removeEventListener('storage', storageChanged);
        };
    }, [desktop]);

    useLayoutEffect(() => {
        document.documentElement.dataset.theme = mode;
    }, [mode]);

    async function choose(next: Appearance) {
        if (desktop) {
            await desktop.set(next);
            setMode(desktop.get());
        } else {
            try { localStorage.setItem(storageKey, next); }
            catch { /* The current window can still change its appearance. */ }
            setMode(next);
        }
    }
    return { mode, choose };
}
