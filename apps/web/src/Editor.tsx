import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Appearance } from './useAppearance';
import type { LiveSession, ModelObject } from './session';
import { completeFormula, type FormulaLanguage } from './editorCompletions';
import { daxDragType, daxReference } from './daxQueries';
import { daxObjectAt } from './daxNavigation';
import { queryStatements } from './queryScript';
import './editor-tools.css';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/esm/vs/editor/contrib/comment/browser/comment.js';
import { conf as mConfig, language as mGrammar } from 'monaco-editor/esm/vs/basic-languages/powerquery/powerquery.js';
import 'monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css';
import 'monaco-editor/esm/vs/editor/browser/services/markerDecorations.js';
import 'monaco-editor/esm/vs/editor/contrib/format/browser/formatActions.js';
import 'monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';

Object.assign(self, { MonacoEnvironment: { getWorker: () => new EditorWorker() } });
monaco.languages.register({ id: 'powerquery' });
monaco.languages.setLanguageConfiguration('powerquery', mConfig);
monaco.languages.setMonarchTokensProvider('powerquery', {
    ...mGrammar,
    tokenizer: {
        ...mGrammar.tokenizer,
        // A quoted step name can contain punctuation and doubled quotes even before the user finishes it.
        root: [[/#"/, 'identifier.quote', '@quotedStep'], ...mGrammar.tokenizer.root],
        quotedStep: [
            [/""/, 'identifier.string'],
            [/"/, 'identifier.quote', '@pop'],
            [/[^"]+/, 'identifier.string'],
        ],
    },
});
monaco.languages.register({ id: 'dax' });
const daxBrackets: monaco.languages.CharacterPair[] = [['(', ')'], ['[', ']'], ['{', '}']];
monaco.languages.setLanguageConfiguration('dax', {
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    brackets: daxBrackets,
    autoClosingPairs: [...daxBrackets, ['"', '"'], ["'", "'"]].map(([open, close]) => ({
        open, close, notIn: ['string', 'comment'],
    })),
});
monaco.languages.setMonarchTokensProvider('dax', {
    tokenizer: {
        root: [
            [/\/\/.*$|--.*$/, 'comment'],
            [/\/\*/, 'comment', '@comment'],
            [/"/, 'string', '@text'],
            [/'/, 'identifier.quote', '@table'],
            [/\[/, 'variable', '@member'],
            [/\b(?:EVALUATE|VAR|RETURN|DEFINE|MEASURE|ORDER|BY|ASC|DESC|START|AT|TRUE|FALSE)\b/i, 'keyword'],
            [/[a-z_][\w.]*(?=\s*\()/i, 'keyword'],
            [/\b\d+(?:\.\d+)?\b/, 'number'],
        ],
        comment: [
            [/[^*/]+/, 'comment'],
            [/\*\//, 'comment', '@pop'],
            [/[*/]/, 'comment'],
        ],
        text: [
            [/""/, 'string.escape'],
            [/"/, 'string', '@pop'],
            [/[^"]+/, 'string'],
        ],
        // The delimiter ends the identifier, so typing [ after 'Sales' can start a new pair.
        table: [
            [/''/, 'identifier.string'],
            [/'/, 'identifier.quote', '@pop'],
            [/[^']+/, 'identifier.string'],
        ],
        member: [
            [/\]\]/, 'variable.string'],
            [/\]/, 'variable', '@pop'],
            [/[^\]]+/, 'variable.string'],
        ],
    },
});
const editorPalettes = {
    light: {
        canvas: '#FFFFFF', ink: '#34454C', muted: '#50626A', accent: '#007190',
        panel: '#EDF2F3', border: '#CBD6D9', selection: '#CFE7EC', selectionInk: '#174D5B',
        textSelection: '#DDEEF2', inactiveSelection: '#E3EBED',
        string: '#8B4F16', member: '#5C4E79', number: '#27598B',
    },
    dark: {
        canvas: '#203039', ink: '#E6EDF0', muted: '#A5B6BF', accent: '#82CCDC',
        panel: '#293A43', border: '#43545C', selection: '#007190', selectionInk: '#F1FAFC',
        textSelection: '#284A58', inactiveSelection: '#34454C',
        string: '#F4CC8D', member: '#CED0F1', number: '#A2CDED',
    },
};

for (const mode of ['light', 'dark'] as const) {
    const color = editorPalettes[mode];
    monaco.editor.defineTheme(`tomix-${mode}`, {
        base: mode === 'light' ? 'vs' : 'vs-dark',
        inherit: true,
        rules: [
            { token: 'keyword', foreground: color.accent, fontStyle: 'bold' },
            { token: 'variable', foreground: color.member },
            { token: 'string', foreground: color.string },
            { token: 'number', foreground: color.number },
            { token: 'number.hex', foreground: color.number },
            { token: 'constant', foreground: color.number },
            { token: 'type', foreground: color.accent },
            { token: 'delimiter', foreground: color.ink },
            { token: 'comment', foreground: color.muted },
        ],
        colors: {
            'foreground': color.ink,
            'focusBorder': color.accent,
            'editor.background': color.canvas,
            'editor.foreground': color.ink,
            'diffEditor.insertedLineBackground': color.accent + '19',
            'diffEditor.insertedTextBackground': color.accent + '38',
            'diffEditor.removedLineBackground': mode === 'dark' ? '#E0785926' : '#BD4A2D14',
            'diffEditor.removedTextBackground': mode === 'dark' ? '#E078594D' : '#BD4A2D35',
            'editorCursor.foreground': color.accent,
            'editorLineNumber.foreground': color.muted,
            'editorLineNumber.activeForeground': color.ink,
            'editor.lineHighlightBackground': color.panel,
            'editor.selectionBackground': color.textSelection,
            'editor.inactiveSelectionBackground': color.inactiveSelection,
            'editorBracketHighlight.foreground1': color.accent,
            'editorBracketHighlight.foreground2': color.member,
            'editorBracketHighlight.foreground3': color.number,
            'editorBracketMatch.border': color.accent,
            'editor.findMatchBackground': color.textSelection,
            'editor.findMatchBorder': color.accent,
            'editor.findMatchHighlightBackground': color.accent + '24',
            'editorWidget.background': color.panel,
            'editorWidget.border': color.border,
            'input.background': color.canvas,
            'input.border': color.border,
            'editorSuggestWidget.selectedBackground': color.selection,
            'editorSuggestWidget.selectedForeground': color.selectionInk,
            'editorSuggestWidget.selectedIconForeground': color.selectionInk,
            'editorSuggestWidget.highlightForeground': color.accent,
            'editorSuggestWidget.focusHighlightForeground': color.selectionInk,
        },
    });
}

function addModelNavigation(instance: monaco.editor.IStandaloneCodeEditor, queryMode: boolean,
    objects: () => ModelObject[], reveal: (object?: ModelObject) => void) {
    const model = instance.getModel()!;
    const at = (position: monaco.IPosition) =>
        daxObjectAt(model.getValue(), model.getOffsetAt(position), objects(), queryMode);
    const mac = navigator.platform.includes('Mac');
    const go = instance.addAction({
        id: 'tomix.show-object',
        label: 'Show model object',
        keybindings: [monaco.KeyCode.F12],
        keybindingContext: 'editorTextFocus',
        run() {
            const position = instance.getPosition();
            if (position) reveal(at(position)?.object);
        },
    });
    const mouse = instance.onMouseDown(({ event, target }) => {
        if (!event.leftButton || !(mac ? event.metaKey : event.ctrlKey) ||
            target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT || !target.position) return;
        const match = at(target.position);
        if (!match) return;
        event.preventDefault();
        event.stopPropagation();
        reveal(match.object);
    });
    const hover = monaco.languages.registerHoverProvider({ language: 'dax', pattern: model.uri.fsPath }, {
        provideHover(document, position) {
            if (model !== document) return;
            const match = at(position);
            if (!match) return;
            const { object, start, end } = match;
            const metadata = [object.type, object.dataType, object.isHidden && 'Hidden'].filter(Boolean).join(' · ');
            // Model names are data. Keep them out of links and Markdown commands.
            const path = object.path.replace(/[^\p{L}\p{N} ]/gu, char => '\\' + char);
            return {
                range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
                contents: [{ value: '**' + path + '**  \n' + metadata, isTrusted: false },
                    { value: 'Show model object · F12 or ' + (mac ? '⌘' : 'Ctrl') + '+click' }],
            };
        },
    });
    return { dispose() { hover.dispose(); mouse.dispose(); go.dispose(); } };
}

// An open tab keeps its model and undo stack when its editor leaves the screen.
export class EditorDocument {
    private model?: monaco.editor.ITextModel;
    private editor?: monaco.editor.IStandaloneCodeEditor;
    private view?: monaco.editor.ICodeEditorViewState | null;

    attach(editor: monaco.editor.IStandaloneCodeEditor, value: string, language: string) {
        this.model ??= monaco.editor.createModel(value, language);
        if (this.model.getLanguageId() !== language) monaco.editor.setModelLanguage(this.model, language);
        this.editor = editor;
        editor.setModel(this.model);
        if (this.view) editor.restoreViewState(this.view);
    }

    detach(editor: monaco.editor.IStandaloneCodeEditor) {
        if (editor !== this.editor) return;
        this.view = editor.saveViewState();
        editor.setModel(null);
        this.editor = undefined;
    }

    focus() { this.editor?.focus(); }

    cursorOffset() {
        const pos = this.editor?.getPosition();
        return pos && this.model ? this.model.getOffsetAt(pos) : 0;
    }

    selectedText() {
        const range = this.editor?.getSelection();
        return range && !range.isEmpty() ? this.model?.getValueInRange(range) : undefined;
    }

    insert(text: string, position?: monaco.Position) {
        const editor = this.editor;
        const range = position ? monaco.Range.fromPositions(position) : editor?.getSelection();
        if (!editor || !range || !this.model) return;
        editor.focus();
        const start = this.model.getOffsetAt(range.getStartPosition());
        editor.pushUndoStop();
        editor.executeEdits('tomix.insert-reference', [{ range, text, forceMoveMarkers: true }]);
        const end = this.model.getPositionAt(start + text.length);
        editor.setPosition(end);
        editor.revealPositionInCenterIfOutsideViewport(end);
        editor.pushUndoStop();
    }

    format() {
        this.focus();
        return this.editor?.getAction('editor.action.formatDocument')?.run();
    }

    undo() {
        this.focus();
        this.editor?.trigger('query', 'undo', null);
    }

    redo() {
        this.focus();
        this.editor?.trigger('query', 'redo', null);
    }

    dispose() {
        if (this.editor) this.detach(this.editor);
        this.model?.dispose();
        this.model = undefined;
        this.view = undefined;
    }
}

// DMV statements can share a script with DAX, but don't use DAX language tools.
function formulaParts(text: string, queryMode: boolean) {
    return queryMode ? queryStatements(text).filter(part => !part.dmv) : [{ text, offset: 0 }];
}

export function Editor({
    mode,
    value,
    onChange,
    label,
    readOnly = false,
    language = 'dax',
    session,
    objects,
    capabilities,
    queryMode = false,
    document: editorDocument,
    onRun,
    onReveal,
    onSelectionChange,
}: {
    mode: Appearance;
    value: string;
    onChange(value: string): void;
    label: string;
    readOnly?: boolean;
    language?: FormulaLanguage | 'plaintext';
    session: LiveSession | null;
    objects: ModelObject[];
    capabilities: string[];
    queryMode?: boolean;
    document?: EditorDocument;
    onRun?(mode: 'selection' | 'all' | 'current'): void;
    onSelectionChange?(selected: boolean): void;
    onReveal?(object?: ModelObject): void;
}) {
    const container = useRef<HTMLDivElement>(null);
    const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const callback = useRef(onChange);
    callback.current = onChange;
    const runQuery = useRef(onRun);
    runQuery.current = onRun;
    const reveal = useRef(onReveal);
    reveal.current = onReveal;
    const completions = useRef(objects);
    completions.current = objects;
    const [formatError, setFormatError] = useState('');
    const [lintMessage, setLintMessage] = useState('');
    const activeLanguage = language !== 'plaintext';
    const canFormat = activeLanguage && !!session && capabilities.includes('dax.format');
    const canLint = activeLanguage && !!session && capabilities.includes('expression.diagnose');
    const hasVocabulary = capabilities.includes('dax.vocabulary');
    useLayoutEffect(() => {
        const instance = (editor.current = monaco.editor.create(container.current!, {
            ...(editorDocument ? { model: null } : { value, language }),
            theme: `tomix-${mode}`,
            ariaLabel: label,
            readOnly,
            automaticLayout: true,
            fontFamily: '"SFMono-Regular", Consolas, monospace',
            fontSize: 15,
            lineHeight: 25,
            padding: { top: 16, bottom: 12 },
            minimap: { enabled: false },
            folding: false,
            lineNumbersMinChars: 3,
            glyphMargin: false,
            wordWrap: 'on',
            scrollBeyondLastLine: false,
            renderLineHighlight: 'line',
            overviewRulerLanes: 0,
            fixedOverflowWidgets: true,
            scrollbar: { alwaysConsumeMouseWheel: false },
            accessibilitySupport: 'auto',
            tabFocusMode: true,
            acceptSuggestionOnEnter: 'smart',
            wordBasedSuggestions: 'off',
        }));
        editorDocument?.attach(instance, value, language);
        const navigation = language === 'dax' && reveal.current
            ? addModelNavigation(instance, queryMode, () => completions.current, object => reveal.current?.(object)) : null;
        const selectionChanged = () => {
            const range = instance.getSelection();
            onSelectionChange?.(!!range && !range.isEmpty());
        };
        selectionChanged();
        const selectionListener = onSelectionChange && instance.onDidChangeCursorSelection(selectionChanged);
        const run = queryMode && instance.addAction({
            id: 'tomix.run-query', label: 'Run selection or query', keybindingContext: 'editorTextFocus',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
            run: () => runQuery.current?.('selection'),
        });
        const runCurrent = queryMode && instance.addAction({
            id: 'tomix.run-current', label: 'Run current statement', keybindingContext: 'editorTextFocus',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.Enter],
            run: () => runQuery.current?.('current'),
        });
        const runAll = queryMode && instance.addAction({
            id: 'tomix.run-all', label: 'Run all queries', keybindingContext: 'editorTextFocus',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter],
            run: () => runQuery.current?.('all'),
        });
        // Monaco already binds Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z. Add Cmd+Y on macOS too.
        const redo = instance.addAction({
            id: 'tomix.redo', label: 'Redo text edit', keybindingContext: 'editorTextFocus && !editorReadonly',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY],
            run: () => instance.trigger('keyboard', 'redo', null),
        });
        const listener = instance.onDidChangeModelContent((change) => {
            setFormatError('');
            // setValue also fires this event when an edit arrives from the shared session.
            if (!change.isFlush) callback.current(instance.getValue());
        });
        return () => {
            listener.dispose();
            navigation?.dispose();
            selectionListener?.dispose();
            if (run) run.dispose();
            if (runAll) runAll.dispose();
            if (runCurrent) runCurrent.dispose();
            redo.dispose();
            editorDocument?.detach(instance);
            instance.dispose();
            editor.current = null;
        };
    }, [label, language, editorDocument, queryMode, onSelectionChange]);
    useLayoutEffect(() => {
        monaco.editor.setTheme(`tomix-${mode}`);
    }, [mode]);
    useLayoutEffect(() => {
        // Synchronize external changes during the commit. A deferred effect can
        // replay stale text after the next keystroke, resetting the caret and undo.
        if (!queryMode && editor.current && editor.current.getValue() !== value) editor.current.setValue(value);
    }, [value, editorDocument, queryMode]);
    useEffect(() => {
        editor.current?.updateOptions({ readOnly });
    }, [readOnly]);
    useEffect(() => {
        const model = editor.current?.getModel();
        if (!model || language === 'plaintext') return;
        let active = true;
        const selector = { language, pattern: model.uri.fsPath };
        const provider = monaco.languages.registerCompletionItemProvider(selector, {
            triggerCharacters: language === 'dax' ? ['[', "'", '.'] : ['.', '#'],
            async provideCompletionItems(document, position, _context, token) {
                const version = document.getVersionId();
                const result = await completeFormula(document, position, language, completions.current, hasVocabulary ? session : null, queryMode);
                if (!active || token.isCancellationRequested || editor.current?.getModel() !== document || document.getVersionId() !== version)
                    return { suggestions: [] };
                return result;
            },
        });
        return () => {
            active = false;
            provider.dispose();
        };
    }, [label, language, session, hasVocabulary, queryMode, editorDocument]);
    useEffect(() => {
        const model = editor.current?.getModel();
        if (!model || !session || !canFormat || readOnly) return;
        const lifetime = new AbortController();
        const selector = { language, pattern: model.uri.fsPath };
        const provider = monaco.languages.registerDocumentFormattingEditProvider(selector, {
            async provideDocumentFormattingEdits(document, _options, token) {
                const expression = document.getValue();
                const version = document.getVersionId();
                if (token.isCancellationRequested || !expression.trim()) return [];
                const request = new AbortController();
                const cancel = token.onCancellationRequested(() => request.abort());
                const signal = AbortSignal.any([request.signal, lifetime.signal]);
                try {
                    setFormatError('');
                    const edits: monaco.languages.TextEdit[] = [];
                    for (const { text, offset } of formulaParts(expression, queryMode)) {
                        const { formatted } = await session.call<{ formatted: string }>('dax.format', {
                            lang: language === 'dax' ? 'dax' : 'm', expression: text,
                        }, { signal });
                        if (signal.aborted || editor.current?.getModel() !== document || document.getVersionId() !== version) return [];
                        const range = monaco.Range.fromPositions(document.getPositionAt(offset), document.getPositionAt(offset + text.length));
                        edits.push({ range, text: formatted });
                    }
                    return edits;
                } catch (error) {
                    if (!signal.aborted) setFormatError(error instanceof Error ? error.message : String(error));
                    return [];
                } finally {
                    cancel.dispose();
                }
            },
        });
        return () => {
            lifetime.abort();
            provider.dispose();
        };
    }, [label, language, session, canFormat, readOnly, editorDocument, queryMode]);
    useEffect(() => {
        const model = editor.current?.getModel();
        setLintMessage('');
        if (!model || !session || !canLint || !value.trim()) return;
        const request = new AbortController();
        const version = model.getVersionId();
        const timer = setTimeout(async () => {
            try {
                type Diagnostic = { start: number; length: number; message: string; code: string };
                const markers: monaco.editor.IMarkerData[] = [];
                for (const { text, offset } of formulaParts(model.getValue(), queryMode)) {
                    const { diagnostics } = await session.call<{ diagnostics: Diagnostic[] }>('expression.diagnose', {
                        lang: language === 'dax' ? 'dax' : 'm', expression: text,
                    }, { signal: request.signal });
                    if (request.signal.aborted || model.isDisposed() || model.getVersionId() !== version) return;
                    for (const issue of diagnostics) {
                        const start = offset + issue.start;
                        markers.push({
                            ...monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(start + issue.length)),
                            severity: monaco.MarkerSeverity.Error,
                            message: issue.message,
                            code: issue.code,
                        });
                    }
                }
                monaco.editor.setModelMarkers(model, 'tomix', markers);
                const first = markers[0];
                if (first) setLintMessage(`Line ${first.startLineNumber}, column ${first.startColumn} · ${first.message}`);
            } catch (error) {
                if (!request.signal.aborted && !model.isDisposed() && model.getVersionId() === version) {
                    setLintMessage(`Syntax check unavailable. ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        }, 350);
        return () => {
            clearTimeout(timer);
            request.abort();
            if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'tomix', []);
        };
    }, [label, language, session, canLint, value, editorDocument, queryMode]);
    const format = () => {
        const instance = editor.current;
        instance?.focus();
        void instance?.getAction('editor.action.formatDocument')?.run();
    };
    return (
        <>
            <div className="monaco-host" ref={container}
                onDragOverCapture={event => {
                    if (!editorDocument || !event.dataTransfer.types.includes(daxDragType)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = 'copy';
                }}
                onDropCapture={event => {
                    if (!editorDocument || !event.dataTransfer.types.includes(daxDragType)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const id = event.dataTransfer.getData(daxDragType);
                    const object = objects.find(candidate => candidate.id === id);
                    const text = object && daxReference(object, objects);
                    const target = editor.current?.getTargetAtClientPoint(event.clientX, event.clientY);
                    if (text && target?.position) editorDocument.insert(text, target.position);
                }} />
            {activeLanguage && (
                <div className="formula-tools">
                    <span role="status">{formatError || lintMessage}</span>
                    {!editorDocument && <button type="button" disabled={readOnly || !canFormat || !value.trim()} onClick={format}>
                        Format document
                    </button>}
                </div>
            )}
        </>
    );
}
