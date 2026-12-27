import { useState } from 'react';

const defaults = {
    explorerOpen: true,
    propertiesOpen: true,
    explorerRight: false,
    explorerWidth: 21,
    propertiesWidth: 21,
    resultsOpen: true,
    // Zero lets the empty pane stay compact until the user resizes it.
    resultsHeight: 0,
};

export type PanelPreferences = typeof defaults;
type Patch = Partial<PanelPreferences>;
const key = 'tomix.panel-layout.v1';

declare global {
    interface Window {
        tomixPanels?: { read(): Patch | null; write(patch: Patch): Promise<void> };
    }
}

function read(): PanelPreferences {
    const initial = { ...defaults, propertiesOpen: window.innerWidth > 760 };
    try {
        const saved = window.tomixPanels ? window.tomixPanels.read() : JSON.parse(localStorage.getItem(key) || '{}');
        for (const field of ['explorerOpen', 'propertiesOpen', 'explorerRight', 'resultsOpen'] as const) {
            if (typeof saved?.[field] === 'boolean') initial[field] = saved[field];
        }
        for (const field of ['explorerWidth', 'propertiesWidth', 'resultsHeight'] as const) {
            const size = saved?.[field];
            if (Number.isFinite(size) && size > 0 && size < 100) initial[field] = size;
        }
    } catch { /* Use the default layout when preferences are unavailable. */ }
    return initial;
}

export function usePanelPreferences() {
    const [panels, setPanels] = useState(read);
    function change(patch: Patch) {
        setPanels(previous => ({ ...previous, ...patch }));
        if (window.tomixPanels) {
            void window.tomixPanels.write(patch).catch(error => console.warn('Could not save panel layout.', error));
        } else {
            try { localStorage.setItem(key, JSON.stringify({ ...read(), ...patch })); }
            catch { /* The layout can still change in this window. */ }
        }
    }
    return { panels, change };
}

export type PanelSettings = ReturnType<typeof usePanelPreferences>;
