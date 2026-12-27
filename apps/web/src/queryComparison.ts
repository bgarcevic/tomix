import type { QueryGrid } from './session';

export type RowChange = 'added' | 'removed' | 'changed' | 'unchanged';
export interface ComparedRow {
    before?: unknown[];
    after?: unknown[];
    kind: RowChange;
    key: unknown;
}
interface Comparison {
    rows: ComparedRow[];
    totals: Record<RowChange, number>;
    // Each index is a baseline column. Its value is the corresponding current column.
    columns: number[];
}

export function sameCell(a: unknown, b: unknown) {
    return a === b || (a != null && b != null && typeof a === 'object' && typeof b === 'object' &&
        JSON.stringify(a) === JSON.stringify(b));
}

function indexRows(rows: unknown[][], column: number) {
    const index = new Map<unknown, unknown[]>();
    for (const [i, row] of rows.entries()) {
        const key = column < 0 ? i + 1 : row[column];
        if (key == null || key === '' || typeof key === 'object')
            return 'This column has blank or non-scalar keys. Choose a unique column or use row position.';
        if (index.has(key)) return 'This column has duplicate keys. Choose a unique column or use row position.';
        index.set(key, row);
    }
    return index;
}

// Use raw, typed cells in server order. Grid sorting, filtering and pagination are presentation only.
export function compareGrids(before: QueryGrid, after: QueryGrid, keyColumn: number): Comparison | string {
    const names = before.columns.map(c => c.name);
    const current = new Map(after.columns.map((c, i) => [c.name, i]));
    if (new Set(names).size !== names.length || current.size !== after.columns.length)
        return 'These results have duplicate column names. Give each column a unique alias to compare them.';
    if (names.length !== current.size || names.some(name => !current.has(name)))
        return 'These results have different columns. Use the same column names on both sides to compare rows.';
    const columns = names.map(name => current.get(name)!);
    const left = indexRows(before.rows, keyColumn);
    if (typeof left === 'string') return left;
    const right = indexRows(after.rows, keyColumn < 0 ? -1 : columns[keyColumn]);
    if (typeof right === 'string') return right;

    const rows: ComparedRow[] = [];
    const totals = { added: 0, removed: 0, changed: 0, unchanged: 0 };
    for (const [key, a] of left) {
        const b = right.get(key);
        const kind = !b ? 'removed' : columns.every((j, i) => sameCell(a[i], b[j])) ? 'unchanged' : 'changed';
        rows.push({ key, kind, before: a, after: b });
        totals[kind]++;
    }
    for (const [key, b] of right) {
        if (left.has(key)) continue;
        rows.push({ key, kind: 'added', after: b });
        totals.added++;
    }
    return { rows, totals, columns };
}
