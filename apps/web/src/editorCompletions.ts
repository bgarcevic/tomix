import { bracketed, quotedTable } from './daxQueries';
import { queryStatements } from './queryScript';
import { languages, Range, type editor, type Position } from 'monaco-editor/esm/vs/editor/editor.api.js';
import { language as mGrammar } from 'monaco-editor/esm/vs/basic-languages/powerquery/powerquery.js';
import type { LiveSession, ModelObject } from './session';

export type FormulaLanguage = 'dax' | 'powerquery';
type Vocabulary = { functions: string[]; keywords: string[] };
const vocabularies = new WeakMap<LiveSession, Promise<Vocabulary>>();
const kind = languages.CompletionItemKind;
const queryKeywords = new Set(['DEFINE', 'EVALUATE', 'MEASURE', 'COLUMN', 'TABLE', 'FUNCTION', 'MPARAMETER',
    'CALCULATIONGROUP', 'CALCULATIONITEM', 'ORDER', 'BY', 'START', 'AT', 'DENSIFY', 'WITH']);
const mKeywords = new Set<string>([
    ...mGrammar.keywords, ...mGrammar.operatorKeywords, ...mGrammar.typeKeywords, ...mGrammar.constants,
]);
const mFunctions: string[] = [...mGrammar.constructors, ...mGrammar.builtinFunctions];

function daxVocabulary(session: LiveSession) {
    let pending = vocabularies.get(session);
    if (!pending) {
        pending = session.call<Vocabulary>('dax.vocabulary').catch((error) => {
            vocabularies.delete(session);
            throw error;
        });
        vocabularies.set(session, pending);
    }
    return pending;
}

function mIdentifier(name: string, quoted: boolean) {
    if (!quoted && /^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(name) && !mKeywords.has(name)) return name;
    const escaped = name.replaceAll('#(', '#(#)(').replaceAll('"', '""').replaceAll('\r', '#(cr)').replaceAll('\n', '#(lf)');
    return `#"${escaped}"`;
}

export async function completeFormula(
    model: editor.ITextModel, position: Position, language: FormulaLanguage, objects: ModelObject[],
    vocabularySession: LiveSession | null, queryMode: boolean,
): Promise<languages.CompletionList> {
    const suggestions: languages.CompletionItem[] = [];
    if (queryMode) {
        const cursor = model.getOffsetAt(position);
        const statement = queryStatements(model.getValue()).find(s => cursor >= s.offset && cursor <= s.offset + s.text.length);
        if (statement?.dmv) return { suggestions };
    }
    const line = model.getLineContent(position.lineNumber);
    const prefix = line.slice(0, position.column - 1);
    const suffix = line.slice(position.column - 1);
    const dax = language === 'dax';
    // Replace both sides of an identifier when completion is invoked mid-word. Keep namespaces (Table., INFO.) intact.
    let before = prefix.match(/[#\p{L}\p{N}_.]*$/u)![0];
    let after = suffix.match(/^[\p{L}\p{N}_.]*/u)![0];
    const mQuoted = !dax && prefix.match(/#"(?:[^"]|"")*$/u);
    const member = dax && prefix.match(/\[((?:[^\[\]]|\]\])*)$/u);
    const table = dax && !member && prefix.match(/(?:^|[^'\p{L}\p{N}])('(?:[^']|'')*)$/u);
    if (mQuoted) {
        before = mQuoted[0];
        after = suffix.match(/^(?:[^"]|"")*"/u)?.[0] ?? '';
    } else if (member) {
        before = member[0];
        after = suffix.match(/^(?:[^\[\]]|\]\])*\]/u)?.[0] ?? '';
    } else if (table) {
        before = table[1];
        after = suffix.match(/^(?:[^']|'')*'/u)?.[0] ?? '';
    }
    const range = new Range(position.lineNumber, position.column - before.length, position.lineNumber, position.column + after.length);
    function add(label: string, type: languages.CompletionItemKind, detail: string, insertText = label, filterText = label) {
        suggestions.push({ label, kind: type, detail, insertText, filterText, range });
    }
    if (!dax) {
        if (!mQuoted) {
            for (const word of mKeywords) add(word, kind.Keyword, 'Power Query keyword');
            for (const fn of mFunctions) add(fn, kind.Function, 'Power Query function');
        }
        for (const object of objects) {
            if (object.type !== 'Expression') continue;
            const text = mIdentifier(object.name, !!mQuoted);
            add(object.name, kind.Reference, 'Shared expression', text, mQuoted ? text : object.name);
        }
        return { suggestions };
    }
    if (member) {
        const qualifier = prefix.slice(0, -before.length).match(/(?:'((?:[^']|'')*)'|([\p{L}_][\p{L}\p{N}_.]*))\s*$/u);
        const name = qualifier && (qualifier[1]?.replaceAll("''", "'") ?? qualifier[2]);
        const owner = name && objects.find(o => o.type === 'Table' && o.name.toLowerCase() === name.toLowerCase());
        const qualified = !!owner || !!qualifier && !/\s$/.test(qualifier[0]);
        for (const object of objects) {
            const measure = object.type === 'Measure';
            if (qualified && (!owner || !object.path.startsWith(owner.path + '/'))) continue;
            if (!qualified && !measure) continue;
            if (!measure && object.type !== 'Column' && object.type !== 'CalculatedColumn') continue;
            const text = bracketed(object.name);
            add(text, measure ? kind.Value : kind.Field, object.path);
        }
        return { suggestions };
    }
    for (const object of objects) {
        if (object.type === 'Table') {
            const text = quotedTable(object.name);
            add(object.name, kind.Class, 'Table', text, table ? text : object.name);
        } else if (!table && object.type === 'Measure') {
            add(object.name, kind.Value, object.path, bracketed(object.name));
        } else if (!table && object.type === 'Function') {
            add(object.name, kind.Function, 'Model function');
        }
    }
    if (!table && vocabularySession) {
        // A transport failure can still leave the current snapshot available for object completion.
        const vocab = await daxVocabulary(vocabularySession).catch(() => undefined);
        if (vocab) {
            for (const fn of vocab.functions) add(fn, kind.Function, 'DAX function');
            for (const word of vocab.keywords) {
                if (queryMode || !queryKeywords.has(word)) add(word, kind.Keyword, 'DAX keyword');
            }
        }
    }
    return { suggestions };
}
