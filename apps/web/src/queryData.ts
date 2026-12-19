import type { QueryGrid } from './session';

export function cellValue(value: unknown): string {
    return value == null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export type Sort = { column: number; direction: 'ascending' | 'descending' };
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function displayRows(grid: QueryGrid, search: string, sort?: Sort) {
    const rows = search ? grid.rows.filter(row =>
        row.some(value => cellValue(value).toLocaleLowerCase().includes(search))) : grid.rows;
    if (!sort) return rows;
    const sign = sort.direction === 'ascending' ? 1 : -1;
    return [...rows].sort((a, b) => {
        const first = a[sort.column], second = b[sort.column];
        if (first === second) return 0;
        if (first == null || second == null) return first == null ? 1 : -1;
        if (typeof first === 'number' && typeof second === 'number') return sign * (first - second);
        return sign * collator.compare(cellValue(first), cellValue(second));
    });
}

// Treat spreadsheet formula prefixes in model text (including column names) as
// text in multi-cell exports. Preserve true numbers, including negative values.
function spreadsheetCell(value: unknown, csv: boolean) {
    if (value == null) return '';
    let text = cellValue(value);
    if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+@\-＝＋－＠])/.test(text)) text = "'" + text;
    if (/[\t\r\n"]/.test(text) || (csv && text.includes(','))) return '"' + text.replaceAll('"', '""') + '"';
    return text;
}

export function serializeRows(grid: QueryGrid, rows: unknown[][], format: 'csv' | 'tsv') {
    const csv = format === 'csv';
    const data = [grid.columns.map(column => column.name), ...rows];
    const text = data.map(row => row.map(value => spreadsheetCell(value, csv)).join(csv ? ',' : '\t'))
        .join(csv ? '\r\n' : '\n');
    return csv ? '\uFEFF' + text + '\r\n' : text;
}
