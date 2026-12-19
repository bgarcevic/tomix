import { tablePath, type ModelObject } from './session';

export interface StorageStats {
    totalSize: number;
    tableCount: number;
    columnCount: number;
    tables: {tableName: string; rowCount: number; columnCount: number; partitionCount: number; tableSize: number}[];
    columns: {
        tableName: string; columnName: string; cardinality: number; totalSize: number; dictionarySize: number;
        dataSize: number; encoding: string; dataType: string; isRowNumber: boolean;
    }[];
    partitions: {
        tableName: string; partitionName: string; dataSize: number; rowCount: number; mode: string; state: string;
        segmentCount: number;
    }[];
    relationships: {
        relationshipName: string; fromTable: string; toTable: string; fromColumn: string; toColumn: string;
        usedSize: number; missingKeys: number; invalidRows: number; isActive: boolean;
    }[];
}

export const dimensions = ['Tables', 'Columns', 'Relationships', 'Partitions'] as const;
export type Dimension = (typeof dimensions)[number];
export type StorageRow = { name: string; table?: string; object?: ModelObject; size: number; values: (string | number)[] };
export const headings: Record<Dimension, string[]> = {
    Tables: ['Table', 'Size', 'Rows', 'Columns', 'Partitions'],
    Columns: ['Column', 'Size', 'Cardinality', 'Dictionary', 'Data', 'Type', 'Encoding'],
    Relationships: ['Relationship', 'Size', 'Missing keys', 'Invalid rows', 'State'],
    Partitions: ['Partition', 'Size', 'Rows', 'Segments', 'Mode', 'State'],
};

const key = (table: string, name: string) => table + '\0' + name;

export function storageRows(stats: StorageStats, group: Dimension, objects: ModelObject[]): StorageRow[] {
    const tables = objects.filter(o => o.type === 'Table');
    if (group === 'Tables') {
        const byName = new Map(tables.map(t => [t.name, t]));
        return stats.tables.map(t => ({
            name: t.tableName, object: byName.get(t.tableName), size: t.tableSize,
            values: [t.rowCount, t.columnCount, t.partitionCount],
        }));
    }
    if (group === 'Relationships') {
        const byName = new Map(objects.filter(o => o.type === 'Relationship').map(o => [o.name, o]));
        return stats.relationships.map(r => {
            const from = r.fromTable + r.fromColumn.slice(r.fromTable.length + 2);
            const to = r.toTable + r.toColumn.slice(r.toTable.length + 2);
            const name = from + ' -> ' + to;
            return { name, object: byName.get(name), size: r.usedSize,
                values: [r.missingKeys, r.invalidRows, r.isActive ? 'Active' : 'Inactive'] };
        });
    }
    const names = new Map(tables.map(t => [t.path, t.name]));
    const indexed = new Map<string, ModelObject>();
    for (const o of objects) {
        if (group === 'Partitions' ? o.type !== 'Partition' : o.type !== 'Column' && o.type !== 'CalculatedColumn') continue;
        const table = names.get(tablePath(o.path));
        if (table) indexed.set(key(table, o.name), o);
    }
    if (group === 'Partitions') return stats.partitions.map(p => ({
        name: p.partitionName, table: p.tableName, object: indexed.get(key(p.tableName, p.partitionName)),
        size: p.dataSize, values: [p.rowCount, p.segmentCount, p.mode, p.state],
    }));
    return stats.columns.map(c => ({
        name: c.columnName, table: c.tableName,
        object: c.isRowNumber ? undefined : indexed.get(key(c.tableName, c.columnName)),
        size: c.totalSize, values: [c.cardinality, c.dictionarySize, c.dataSize, c.dataType, c.encoding],
    }));
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
export function bytes(value: number) {
    let n = 0;
    while (value >= 1024 && n + 1 < units.length) { value /= 1024; n++; }
    return number.format(value) + ' ' + units[n];
}

export function printMetric(column: string, value: string | number) {
    if (typeof value !== 'number') return value || '—';
    return column === 'Dictionary' || column === 'Data' ? bytes(value) : number.format(value);
}
