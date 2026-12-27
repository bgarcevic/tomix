import { tablePath, type ModelObject } from './session';
import { queryStatements } from './queryScript';

type Token = { start: number; end: number; name: string; member: boolean; qualifier?: string };

// Read tokens up to the caret. Consuming comments and quoted literals first
// prevents text such as "[Sales]" being treated as an object reference.
function tokenAt(text: string, offset: number): Token | undefined {
    const tokens = /\/\/[^\r\n]*|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:""|[^"])*(?:"|$)|'(?:''|[^'])*(?:'|$)|\[(?:\]\]|[^\]])*(?:\]|$)|[\p{L}_][\p{L}\p{N}_]*|\S/gu;
    let previous: Token | undefined;
    for (const match of text.matchAll(tokens)) {
        const word = match[0];
        const start = match.index;
        if (start > offset) break;
        const end = start + word.length;
        if (/^(?:\/\/|--|\/\*)/.test(word)) continue;
        const member = word[0] === '[';
        const quoted = word[0] === "'";
        if (!member && !quoted && (!/^[\p{L}_]/u.test(word) || /^\s*\(/.test(text.slice(end, end + 16)))) {
            previous = undefined;
            continue;
        }
        if ((member && !word.endsWith(']')) || (quoted && !word.endsWith("'"))) return;
        const name = member ? word.slice(1, -1).replaceAll(']]', ']') :
            quoted ? word.slice(1, -1).replaceAll("''", "'") : word;
        const qualifier: string | undefined = member && previous && !previous.member ? previous.name : undefined;
        previous = { start, end, name, member, qualifier };
        if (end > offset || (end === offset && text[offset] !== '[')) return previous;
    }
}

export function daxObjectAt(text: string, cursor: number, objects: ModelObject[], queryMode: boolean) {
    const statement = queryMode ? queryStatements(text).find(s => cursor >= s.offset && cursor <= s.offset + s.text.length) :
        { text, offset: 0, dmv: false };
    if (!statement || statement.dmv) return;
    const token = tokenAt(statement.text, cursor - statement.offset);
    if (!token) return;
    const name = token.name.toLowerCase();
    const owner = token.qualifier?.toLowerCase();
    const table = owner && objects.find(o => o.type === 'Table' && o.name.toLowerCase() === owner);
    const candidates = objects.filter(o => o.name.toLowerCase() === name &&
        (token.member ? ['Measure', 'Column', 'CalculatedColumn'].includes(o.type) : o.type === 'Table'));
    // Keywords like RETURN can also precede a bare [Measure]. Only use actual
    // table names for qualification. Never guess between same-named columns.
    const matches = table ? candidates.filter(o => tablePath(o.path) === table.path) :
        owner && !['return', 'evaluate', 'by', 'in', 'not'].includes(owner) ? [] : candidates;
    const object = matches.length === 1 ? matches[0] : !table ? matches.find(o => o.type === 'Measure') : undefined;
    if (object) return { object, start: statement.offset + token.start, end: statement.offset + token.end };
}
