import type { Detail, ModelObject } from './session';

export type Values = Record<string, string>;
export type Draft = { object: ModelObject; base: Values; values: Values };
export function propertyLabel(key: string) {
    if (key === 'databaseId') return 'Database ID';
    if (key === 'defaultPowerBIDataSourceVersion') return 'Default Power BI data source version';
    if (key.includes(':')) return key;
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

// The server filters writable properties by concrete object subtype (e.g. data vs calculated columns).
// Keep drafts limited to writable scalar values; display-only fields can include arrays and counts.
export function valuesOf(detail: Detail): Values {
    return Object.fromEntries(
        (detail.writableProperties ?? []).map((key) => {
            const value =
                key === 'name' && detail.relationshipName !== undefined
                    ? detail.relationshipName
                    : detail.properties[key];
            return [key, String(value ?? '')];
        }),
    );
}
export function changedKeys(draft: Draft): string[] {
    return Object.keys(draft.values).filter((key) => draft.base[key] !== draft.values[key]);
}
export function conflicting(draft: Draft, live: Values, keys = changedKeys(draft)): boolean {
    return keys.some((key) => draft.base[key] !== live[key]);
}

export function expressionField(detail: Detail) {
    const writable = detail.writableProperties ?? [];
    if (detail.type === 'TablePermission' && writable.includes('filterExpression')) return 'filterExpression';
    if (detail.type === 'RefreshPolicy' && writable.includes('sourceExpression')) return 'sourceExpression';
    return writable.includes('expression') ? 'expression' : undefined;
}
export function expressionLanguage(detail: Pick<Detail, 'type' | 'properties'>): 'dax' | 'powerquery' | 'plaintext' {
    if (detail.type === 'Expression')
        return String(detail.properties.kind).toLowerCase() === 'm' ? 'powerquery' : 'plaintext';
    if (detail.type === 'Partition' || detail.type === 'RefreshPolicy') return 'powerquery';
    return 'dax';
}
