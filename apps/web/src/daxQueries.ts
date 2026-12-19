import { tablePath, type ModelObject } from './session';

export const bracketed = (name: string) => `[${name.replaceAll(']', ']]')}]`;
export const quotedTable = (name: string) => `'${name.replaceAll("'", "''")}'`;

export const previewLimit = 100;
export type PreviewColumn = { name: string; format: string };

export function previewQuery(table: string, column?: PreviewColumn) {
    const source = quotedTable(table);
    const sample = `SAMPLE(${previewLimit}, ${source}, 1, ASC)`;
    if (!column) return 'EVALUATE\n' + sample;

    // Let the model engine interpret custom formats in the model's culture.
    const value = source + bracketed(column.name);
    const format = column.format.replaceAll('"', '""');
    const displayed = format
        ? `IF(ISBLANK(${value}), BLANK(), FORMAT(${value}, "${format}"))`
        : value;
    return `EVALUATE SELECTCOLUMNS(${sample}, "Stored value", ${value}, "Displayed as", ${displayed})`;
}

export function countQuery(table: string) {
    return `EVALUATE\nROW("Row count", COALESCE(COUNTROWS(${quotedTable(table)}), 0))`;
}

export const daxDragType = 'application/x-tomix-object';

export function canInsertReference(object: ModelObject) {
    return ['Table', 'Column', 'CalculatedColumn', 'Measure'].includes(object.type);
}

export function daxReference(object: ModelObject, objects: ModelObject[]) {
    if (!canInsertReference(object)) return;
    if (object.type === 'Table') return quotedTable(object.name);
    if (object.type === 'Measure') return bracketed(object.name);
    const owner = tablePath(object.path);
    const table = objects.find(candidate => candidate.type === 'Table' && candidate.path === owner);
    if (table) return quotedTable(table.name) + bracketed(object.name);
}

export function measureQuery(name: string, table: string, expression?: string) {
    const reference = bracketed(name);
    const definition = expression ? 'DEFINE\n    MEASURE ' + quotedTable(table) + reference + ' =\n        ' +
        expression.trim() + '\n\n' : '';
    return definition + 'EVALUATE\nROW(\n    "' + name.replaceAll('"', '""') + '",\n    ' + reference + '\n)';
}

export function distinctQuery(reference: string) {
    return 'EVALUATE\nTOPN(' + previewLimit + ', DISTINCT(' + reference + '), ' + reference + ', ASC)\nORDER BY ' + reference;
}
