export interface QueryStatement {
    text: string;
    offset: number;
    end: number;
    dmv: boolean;
}

// One query.run returns one grid. Keep the original offsets for Monaco edits and markers.
export function queryStatements(source: string): QueryStatement[] {
    const statements: QueryStatement[] = [];
    let start = 0;
    let firstToken = -1;
    let depth = 0;

    function finish(end: number) {
        if (firstToken >= 0) {
            const raw = source.slice(start, end);
            const text = start === 0 && end === source.length ? raw : raw.trim();
            const offset = start + raw.indexOf(text);
            const dmv = /^SELECT\b/i.test(source.slice(firstToken, firstToken + 7));
            statements.push({ text, offset, end, dmv });
        }
        start = end + 1;
        firstToken = -1;
    }

    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (/\s/.test(c)) continue;
        if ((c === '/' || c === '-') && source[i + 1] === c) {
            while (i + 1 < source.length && !/[\r\n]/.test(source[i + 1])) i++;
            continue;
        }
        if (c === '/' && source[i + 1] === '*') {
            const end = source.indexOf('*/', i + 2);
            if (end < 0) break;
            i = end + 1;
            continue;
        }
        if (c === ';' && depth === 0) {
            finish(i);
            continue;
        }
        if (firstToken < 0) firstToken = i;
        if (c === '"' || c === "'" || c === '[') {
            const close = c === '[' ? ']' : c;
            while (++i < source.length) {
                if (source[i] !== close) continue;
                if (source[i + 1] !== close) break;
                i++; // Doubled quote or closing bracket inside a name.
            }
        } else if (c === '(' || c === '{') depth++;
        else if (c === ')' || c === '}') depth = Math.max(0, depth - 1);
    }
    finish(source.length);
    return statements;
}

// A caret on a separator belongs to the preceding statement. Whitespace after
// it targets the next statement, and a final empty separator keeps the last one.
export function statementAt(statements: QueryStatement[], offset: number) {
    return statements.find(part => offset <= part.end) ?? statements.at(-1);
}
