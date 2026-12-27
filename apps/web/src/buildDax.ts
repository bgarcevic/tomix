import { bracketed, quotedTable } from './daxQueries';
import { tablePath, type ModelObject } from './session';

export type Operator = '==' | '<>' | '>' | '>=' | '<' | '<=' | 'blank' | 'set' | 'contains';
export interface Predicate { id: string; op: Operator; value: string }
export interface QuerySpec {
    fields: string[];
    filters: Predicate[];
    sort: string;
    direction: 'ASC' | 'DESC';
    rows: string;
}
export const emptySpec: QuerySpec = { fields: [], filters: [], sort: '', direction: 'ASC', rows: '100' };
export interface Field extends ModelObject { ref: string; table: string }

export function fieldsFor(objects: ModelObject[]): Field[] {
    const tables = new Map(objects.filter(o => o.type === 'Table').map(o => [o.path, o.name]));
    const fields: Field[] = [];
    for (const o of objects) {
        if (!['Column', 'CalculatedColumn', 'Measure'].includes(o.type)) continue;
        const table = tables.get(tablePath(o.path));
        if (table) fields.push({ ...o, table, ref: (o.type === 'Measure' ? '' : quotedTable(table)) + bracketed(o.name) });
    }
    return fields.sort((a, b) => a.table.localeCompare(b.table) || a.name.localeCompare(b.name));
}

export function fieldKind(field: Field) {
    switch (field.dataType?.toLowerCase()) {
        case 'double': case 'decimal': case 'int64': case 'currency': return 'number';
        case 'datetime': case 'date': return 'date';
        case 'boolean': return 'boolean';
        default: return 'text';
    }
}

function quoted(text: string) {
    return '"' + text.replaceAll('"', '""') + '"';
}

// Values typed into the form are data, never DAX fragments. Avoid locale-dependent
// conversion, in particular on models with a non-English source culture.
function valueFor(field: Field, input: string) {
    const value = input.trim();
    switch (fieldKind(field)) {
        case 'number':
            return /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value)) ? value : undefined;
        case 'boolean':
            return value === 'true' ? 'TRUE()' : value === 'false' ? 'FALSE()' : undefined;
        case 'date': {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1900) return;
            const date = new Date(value + 'T00:00:00Z');
            if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(value))
                return 'DATE(' + value.split('-').map(Number).join(', ') + ')';
            return;
        }
        case 'text': return input ? quoted(input) : undefined;
    }
}

function filterFor(field: Field, filter: Predicate) {
    const ref = field.ref;
    const value = valueFor(field, filter.value);
    let condition: string;
    if (filter.op === 'blank') condition = 'ISBLANK(' + ref + ')';
    else if (filter.op === 'set') condition = 'NOT ISBLANK(' + ref + ')';
    else if (value === undefined) return;
    else if (filter.op === 'contains') {
        if (fieldKind(field) !== 'text') return;
        condition = 'CONTAINSSTRING(' + ref + ', ' + quoted(filter.value.replace(/[~*?]/g, '~$&')) + ')';
    } else if (filter.op === '<>') condition = 'NOT (' + ref + ' == ' + value + ')';
    else condition = ref + ' ' + filter.op + ' ' + value;
    return 'KEEPFILTERS(FILTER(ALL(' + ref + '), ' + condition + '))';
}

function call(name: string, args: string[]) {
    return name + '(\n    ' + args.join(',\n').replaceAll('\n', '\n    ') + '\n)';
}

interface Generated { text?: string; problem?: string; warning?: string }
export function buildDax(spec: QuerySpec, fields: Map<string, Field>): Generated {
    const output = spec.fields.map(id => fields.get(id)).filter(field => field !== undefined);
    if (output.length !== spec.fields.length || spec.filters.some(filter => !fields.has(filter.id)))
        return { problem: 'A field was removed. Remove it here or reset the builder.' };
    if (!output.length) return { problem: 'Add a column or measure to start a query.' };
    const filters: string[] = [];
    for (const predicate of spec.filters) {
        const field = fields.get(predicate.id)!;
        const filter = filterFor(field, predicate);
        if (!filter) {
            const type = fieldKind(field);
            return { problem: 'Enter ' + (type === 'number' ? 'a number' : type === 'date' ? 'a valid date' : 'a value') + ' for ' + field.name + '.' };
        }
        filters.push(filter);
    }

    const columns = output.filter(f => f.type !== 'Measure');
    const measures = output.filter(f => f.type === 'Measure');
    const aliases = new Set(columns.map(c => c.name.toLowerCase()));
    const orderRefs = new Map(columns.map(c => [c.id, c.ref]));
    const metrics = measures.map(measure => {
        let label = measure.name;
        let suffix = 1;
        while (aliases.has(label.toLowerCase())) label = measure.name + ' (' + ++suffix + ')';
        aliases.add(label.toLowerCase());
        orderRefs.set(measure.id, bracketed(label));
        return quoted(label) + ', ' + measure.ref;
    });
    if (!columns.length) {
        const row = call('ROW', metrics);
        return { text: 'EVALUATE\n' + (filters.length ? call('CALCULATETABLE', [row, ...filters]) : row) };
    }
    if (!/^\d+$/.test(spec.rows) || +spec.rows < 1 || +spec.rows > 1000)
        return { problem: 'Choose between 1 and 1,000 rows.' };
    const summary = call('SUMMARIZECOLUMNS', [...columns.map(c => c.ref), ...filters, ...metrics]);
    // TOPN alone doesn't guarantee display order, and ties can return more than N.
    const sortId = orderRefs.has(spec.sort) ? spec.sort : columns[0].id;
    const order = [sortId, ...columns.map(c => c.id).filter(id => id !== sortId)];
    const sortList = (separator: string) => order.map(id => orderRefs.get(id) + separator + (id === sortId ? spec.direction : 'ASC'));
    const top = call('TOPN', [String(Number(spec.rows)), summary, ...sortList(', ')]);
    const crossJoin = !measures.length && new Set(columns.map(c => c.table)).size > 1;
    return {
        text: 'EVALUATE\n' + top + '\nORDER BY\n    ' + sortList(' ').join(',\n    '),
        warning: crossJoin ? 'Grouping across tables without a measure can produce a large cross join.' : undefined,
    };
}
