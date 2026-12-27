import { useState } from 'react';
import type { LiveSession, ModelObject } from './session';
import type { Appearance } from './useAppearance';
import { Editor } from './Editor';
import type { FormulaLanguage } from './editorCompletions';

type Input = {
    key: string;
    label: string;
    required?: boolean;
    language?: FormulaLanguage;
    options?: string[];
    date?: boolean;
};
type Kind = { label: string; modelType?: string; parent?: string; inputs?: Input[] };
const dax: Input = { key: 'expression', label: 'DAX expression', required: true, language: 'dax' };
const m: Input = { key: 'expression', label: 'Power Query M expression', required: true, language: 'powerquery' };
const endpoint: Input = { key: 'endpoint', label: 'Server', required: true };
const database: Input = { key: 'sourceDatabase', label: 'Database', required: true };
const kinds: Record<string, Kind> = {
    Measure: { label: 'Measure', parent: 'Table', inputs: [dax] },
    Table: {
        label: 'Table',
        inputs: [
            { key: 'columns', label: 'Column names (comma-separated)' },
            { ...m, key: 'partitionExpression', required: false },
        ],
    },
    CalcTable: { label: 'Calculated table', modelType: 'Table', inputs: [dax] },
    DataColumn: {
        label: 'Data column',
        parent: 'Table',
        modelType: 'Column',
        inputs: [
            { key: 'expression', label: 'Source column (defaults to name)' },
            {
                key: 'dataType',
                label: 'Data type',
                options: ['String', 'Int64', 'Double', 'Decimal', 'Boolean', 'DateTime', 'Binary'],
            },
        ],
    },
    CalcColumn: { label: 'Calculated column', parent: 'Table', modelType: 'CalculatedColumn', inputs: [dax] },
    Relationship: { label: 'Relationship' },
    Expression: { label: 'Shared expression', inputs: [m] },
    Function: { label: 'DAX function', inputs: [dax] },
    Hierarchy: { label: 'Hierarchy', parent: 'Table' },
    Level: { label: 'Hierarchy level', parent: 'Hierarchy' },
    CalcGroup: { label: 'Calculation group', modelType: 'Table' },
    CalcItem: { label: 'Calculation item', parent: 'Table', modelType: 'CalculationItem', inputs: [dax] },
    KPI: {
        label: 'KPI',
        modelType: 'Kpi',
        parent: 'Measure',
        inputs: [{ ...dax, label: 'DAX target expression' }],
    },
    Calendar: { label: 'Calendar', parent: 'Table' },
    MPartition: { label: 'M partition', modelType: 'Partition', parent: 'Table', inputs: [m] },
    EntityPartition: {
        label: 'Entity partition',
        modelType: 'Partition',
        parent: 'Table',
        inputs: [
            { key: 'sourceTable', label: 'Source table', required: true },
            { key: 'sourceSchema', label: 'Source schema' },
        ],
    },
    PolicyRangePartition: {
        label: 'Policy range partition',
        modelType: 'Partition',
        parent: 'Table',
        inputs: [
            { key: 'rangeStart', label: 'Range start', date: true, required: true },
            { key: 'rangeEnd', label: 'Range end', date: true, required: true },
            { key: 'rangeGranularity', label: 'Granularity', options: ['Day', 'Month', 'Quarter', 'Year'] },
        ],
    },
    Perspective: { label: 'Perspective' },
    Culture: { label: 'Culture' },
    Role: { label: 'Role' },
    Member: { label: 'Role member', parent: 'Role', modelType: 'RoleMember' },
    TablePermission: {
        label: 'Table permission',
        parent: 'Role',
        inputs: [{ ...dax, label: 'DAX row filter', required: false }],
    },
    ProviderDataSource: {
        label: 'Provider data source',
        modelType: 'DataSource',
        inputs: [{ key: 'source', label: 'Provider', required: true }, endpoint, database],
    },
    StructuredDataSource: {
        label: 'Structured data source',
        modelType: 'DataSource',
        inputs: [{ key: 'sourceType', label: 'Connection protocol', required: true }, endpoint, database],
    },
};

// Removal accepts the model kinds (Column, Partition, etc.), whereas creation distinguishes their subtypes.
const names = Object.fromEntries(
    Object.entries(kinds).map(([type, kind]) => [kind.modelType || type, kind.label]),
);
Object.assign(names, {
    Table: 'Table',
    Partition: 'Partition',
    DataSource: 'Data source',
    RefreshPolicy: 'Refresh policy',
    Column: 'Column',
});
export const objectLabel = (type: string) => names[type] || type;
export const canRemove = (type: string) => Object.hasOwn(names, type);
export type AddRequest = { type: string; path: string; [key: string]: unknown };
export type CreateInput = { params: AddRequest; modelType: string; label: string; expectedDisplay: string };

// The add parser accepts literal quoted path segments, including names that coincide with keywords.
const literal = (name: string) => `'${name.replaceAll("'", "''")}'`;

export function CreateObject({
    objects,
    selected,
    measureTableId,
    mode,
    session,
    capabilities,
    disabled,
    close,
    dirty,
    create,
}: {
    objects: ModelObject[];
    selected?: ModelObject;
    measureTableId?: string;
    mode: Appearance;
    session: LiveSession | null;
    capabilities: string[];
    disabled: boolean;
    close(): void;
    dirty(value: boolean): void;
    create(input: CreateInput): void;
}) {
    const [type, setType] = useState(measureTableId ? 'Measure' : 'Table');
    const [name, setName] = useState('');
    const [parentId, setParent] = useState(measureTableId ?? '');
    const [values, setValues] = useState<Record<string, string>>({});
    const kind = kinds[type];
    const parents = objects.filter((o) => o.type === kind.parent);
    const parent = parentId
        ? parents.find(o => o.id === parentId)
        : parents.find(o => o.id === selected?.id || selected?.path.startsWith(o.path + '/')) || parents[0];
    const tableList = objects.filter((o) => o.type === 'Table');
    const columnList = objects.filter((o) => ['Column', 'CalculatedColumn'].includes(o.type));
    const columnOwner = (o: ModelObject) => tableList.find((t) => o.path.startsWith(t.path + '/'))?.name;
    const columnRef = (o: ModelObject) => `${columnOwner(o)}[${o.name}]`;
    // tx add accepts a quoted table plus bracket-delimited column for relationship endpoints.
    // Its parser cannot escape an apostrophe in a table or a closing bracket in a column.
    const canAddressEndpoint = (o: ModelObject) => {
        const owner = columnOwner(o);
        return owner !== undefined && !owner.includes("'") && !o.name.includes(']');
    };
    const endpointPath = (o: ModelObject) => `'${columnOwner(o)}'[${o.name}]`;
    const update = (key: string, value: string) => {
        setValues((old) => ({ ...old, [key]: value }));
        dirty(true);
    };
    const inputValue = (f: Input) => values[f.key] ?? f.options?.[0] ?? '';
    const relation = type === 'Relationship';
    const needsName = !['KPI', 'Relationship', 'TablePermission'].includes(type);
    const permittedColumns =
        type === 'Level'
            ? columnList.filter((o) => parent?.path.startsWith(o.path.slice(0, o.path.lastIndexOf('/') + 1)))
            : columnList;
    const from = columnList.find((o) => o.id === values.from);
    const to = columnList.find((o) => o.id === values.to);
    const valid =
        (!needsName || !!name.trim()) &&
        (!kind.parent || !!parent) &&
        (!relation || (from && to && from.id !== to.id)) &&
        (!['Level', 'TablePermission'].includes(type) || !!values.binding) &&
        (kind.inputs || []).every((f) => !f.required || !!inputValue(f).trim());

    function submit(event: React.FormEvent) {
        event.preventDefault();
        if (!valid || disabled) return;
        const objectName = type === 'TablePermission' ? values.binding : name.trim();
        let owner = parent?.path;
        // Role paths in the snapshot include the Roles container. Other parents carry their table path.
        if (parent?.type === 'Role' || parent?.type === 'Table') owner = literal(parent.name);
        let path = owner ? `${owner}/${literal(objectName)}` : literal(objectName);
        let expectedDisplay = owner
            ? `${parent!.type === 'Role' ? parent!.name : parent!.path}/${objectName}`
            : objectName;
        if (type === 'KPI') expectedDisplay = path = parent!.path;
        if (relation) {
            path = `${endpointPath(from!)} -> ${endpointPath(to!)}`;
            expectedDisplay = `${columnRef(from!)} -> ${columnRef(to!)}`;
        }
        const params: AddRequest = { type, path };
        const set: Record<string, string> = {};
        for (const f of kind.inputs || []) {
            const value = inputValue(f);
            if (!value) continue;
            if (f.key === 'dataType') set.dataType = value;
            else params[f.key] = value;
        }
        if (relation) {
            if (name.trim()) set.name = name.trim();
            set.isActive = values.isActive ?? 'true';
        }
        if (type === 'Level') params.expression = values.binding;
        if (Object.keys(set).length) params.set = set;
        create({ params, label: kind.label, modelType: kind.modelType || type, expectedDisplay });
    }

    function objectSelect(
        key: string,
        label: string,
        list: ModelObject[],
        optionLabel: (o: ModelObject) => string,
        optionValue: (o: ModelObject) => string,
    ) {
        return (
            <label>
                {label}
                <select
                    aria-label={label}
                    required
                    value={values[key] || ''}
                    onChange={(e) => update(key, e.target.value)}
                >
                    <option value="">Choose…</option>
                    {list.map((o) => (
                        <option
                            key={o.id}
                            disabled={relation && !canAddressEndpoint(o)}
                            value={optionValue(o)}
                        >
                            {optionLabel(o)}
                        </option>
                    ))}
                </select>
            </label>
        );
    }
    return (
        <form onSubmit={submit}>
            <fieldset disabled={disabled} className="create-fields">
                {!measureTableId && (
                    <label>
                        Object type
                        <select
                            aria-label="Object type"
                            value={type}
                            onChange={(e) => {
                                setType(e.target.value);
                                setParent('');
                                setValues({});
                                dirty(true);
                            }}
                        >
                            {Object.entries(kinds).map(([k, spec]) => (
                                <option key={k} value={k}>
                                    {spec.label}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                {kind.parent && (
                    <label>
                        {kind.parent}
                        <select
                            aria-label={kind.parent}
                            required
                            value={parent?.id || ''}
                            onChange={(e) => {
                                setParent(e.target.value);
                                update('binding', '');
                            }}
                        >
                            {!parent && (
                                <option value="">{parents.length ? 'Choose…' : `No ${kind.parent.toLowerCase()} available`}</option>
                            )}
                            {parents.map((o) => (
                                <option key={o.id} value={o.id}>
                                    {kind.parent === 'Table' ? o.name : o.path}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                {(needsName || relation) && (
                    <label>
                        {relation ? 'Name (optional)' : 'Name'}
                        <input
                            aria-label={relation ? 'Name (optional)' : 'Name'}
                            required={needsName}
                            autoFocus={!!measureTableId}
                            value={name}
                            onChange={(e) => {
                                setName(e.target.value);
                                dirty(true);
                            }}
                        />
                    </label>
                )}
                {relation && (
                    <>
                        {objectSelect('from', 'From column (many)', columnList, columnRef, (o) => o.id)}
                        {objectSelect('to', 'To column (one)', columnList, columnRef, (o) => o.id)}
                        <label>
                            Active
                            <select
                                aria-label="Active"
                                value={values.isActive || 'true'}
                                onChange={(e) => update('isActive', e.target.value)}
                            >
                                <option value="true">Yes</option>
                                <option value="false">No</option>
                            </select>
                        </label>
                    </>
                )}
                {type === 'Level' &&
                    objectSelect(
                        'binding',
                        'Column',
                        permittedColumns,
                        (o) => o.name,
                        (o) => o.name,
                    )}
                {type === 'TablePermission' &&
                    objectSelect(
                        'binding',
                        'Table',
                        tableList,
                        (o) => o.name,
                        (o) => o.name,
                    )}
                {kind.inputs?.map((f) => f.language ? (
                    <div className="create-expression" key={f.key}>
                        <span>{f.label}</span>
                        <div className="editor-card">
                            <Editor
                                mode={mode}
                                value={inputValue(f)}
                                label={f.label}
                                language={f.language}
                                objects={objects}
                                readOnly={disabled}
                                session={session}
                                capabilities={capabilities}
                                onChange={(value) => update(f.key, value)}
                            />
                        </div>
                    </div>
                ) : (
                    <label key={f.key}>
                        {f.label}
                        {f.options ? (
                            <select
                                aria-label={f.label}
                                value={inputValue(f)}
                                onChange={(e) => update(f.key, e.target.value)}
                            >
                                {f.options.map((option) => (
                                    <option key={option}>{option}</option>
                                ))}
                            </select>
                        ) : (
                            <input
                                aria-label={f.label}
                                type={f.date ? 'date' : 'text'}
                                required={f.required}
                                value={inputValue(f)}
                                onChange={(e) => update(f.key, e.target.value)}
                            />
                        )}
                    </label>
                ))}
            </fieldset>
            <div className="dialog-actions">
                <button type="button" onClick={close} disabled={disabled}>
                    Cancel
                </button>
                <button className="primary" disabled={!valid || disabled}>
                    {measureTableId ? 'Create measure' : 'Create object'}
                </button>
            </div>
        </form>
    );
}
