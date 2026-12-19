import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Columns2 } from 'lucide-react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import { Modal } from './Inspector';
import { expressionLanguage, propertyLabel, type Draft } from './properties';
import type { Appearance } from './useAppearance';

// The diff has its own read-only text models. Closing it must leave the live
// expression's undo stack and selection alone.
export function CompareProperty({ draft, field, label, mode, close }: {
    draft: Draft;
    field: string;
    label: string;
    mode: Appearance;
    close(): void;
}) {
    const host = useRef<HTMLDivElement>(null);
    const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null);
    const [blocks, setBlocks] = useState<number>();
    const before = draft.base[field] ?? '';
    const after = draft.values[field] ?? '';
    const lines = Math.max(before.split('\n').length, after.split('\n').length);
    const language = field.toLowerCase().endsWith('expression')
        ? expressionLanguage({ type: draft.object.type, properties: draft.values }) : 'plaintext';
    useEffect(() => {
        const original = monaco.editor.createModel(before, language);
        const modified = monaco.editor.createModel(after, language);
        const diff = editor.current = monaco.editor.createDiffEditor(host.current!, {
            theme: 'tomix-' + mode,
            readOnly: true, domReadOnly: true, originalEditable: false,
            renderMarginRevertIcon: false, renderGutterMenu: false, renderOverviewRuler: lines > 25,
            originalAriaLabel: 'Before', modifiedAriaLabel: label,
            renderSideBySide: true, useInlineViewWhenSpaceIsLimited: true, renderSideBySideInlineBreakpoint: 720,
            minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false,
            fontFamily: '"SFMono-Regular", Consolas, monospace', fontSize: 14, lineHeight: 23,
            tabFocusMode: true, folding: false, lineNumbersMinChars: 3, lineDecorationsWidth: 18,
            diffWordWrap: 'on', ignoreTrimWhitespace: false, padding: { top: 12, bottom: 12 },
        });
        const listener = diff.onDidUpdateDiff(() => {
            const count = diff.getLineChanges()?.length;
            setBlocks(count);
            if (count) diff.revealFirstDiff();
        });
        diff.setModel({ original, modified });
        return () => {
            listener.dispose();
            diff.dispose();
            original.dispose();
            modified.dispose();
            editor.current = null;
        };
    }, [before, after, label, language, mode]);
    return <Modal title={'Compare ' + propertyLabel(field).toLowerCase()} icon={Columns2} close={close}>
        <div className="property-comparison">
            <div className="comparison-tools">
                <strong title={draft.object.path}>{draft.object.path}</strong>
                <span role="status">{blocks == null ? 'Comparing…' : blocks + (blocks === 1 ? ' changed block' : ' changed blocks')}</span>
                <button aria-label="Previous change" title="Previous change" disabled={!blocks}
                    onClick={() => editor.current?.goToDiff('previous')}><ArrowUp size={15}/></button>
                <button aria-label="Next change" title="Next change" disabled={!blocks}
                    onClick={() => editor.current?.goToDiff('next')}><ArrowDown size={15}/></button>
            </div>
            <div className="diff-captions"><span>Before</span><span>{label}</span></div>
            <div ref={host} className="diff-host" style={{ height: Math.max(220, (lines + 4) * 23) }}/>
            <div className="dialog-actions"><button onClick={close}>Close</button></div>
        </div>
    </Modal>;
}
