import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Calculator, Copy, Hash, PencilLine, Pin, RefreshCw, SlidersHorizontal, SquareTerminal, Table2, TextCursorInput } from 'lucide-react';
import { canInsertReference, previewLimit } from './daxQueries';
import type { ModelObject } from './session';
import { moveMenuFocus } from './ToolbarMenu';
import './explorer-menu.css';

const actions = [
    { key: 'preview', label: 'Preview data', Icon: Table2 },
    { key: 'queryPreview', label: `Preview ${previewLimit} rows in DAX`, Icon: SquareTerminal },
    { key: 'queryCount', label: 'Count rows in DAX', Icon: Hash },
    { key: 'refresh', label: 'Refresh table', Icon: RefreshCw },
    { key: 'newMeasure', label: 'New measure', Icon: Calculator },
] as const;

export type TableAction = (typeof actions)[number]['key'];
export type TableActionAvailability = Record<TableAction, boolean>;

export type ObjectAction = 'keep' | 'properties' | 'rename' | 'copyPath' | 'copyReference' | 'insert' | 'test' | 'values';

export interface MenuAnchor {
    id: string;
    opener: HTMLButtonElement;
    x: number;
    y: number;
    above: number;
}

export function ExplorerMenu({ anchor, object, available, close, perform, onObjectAction, query, hasDraft, kept }: {
    anchor: MenuAnchor;
    object: ModelObject;
    query: boolean;
    hasDraft: boolean;
    kept: boolean;
    onObjectAction(action: ObjectAction, object: ModelObject): void;
    available?: TableActionAvailability;
    close(): void;
    perform(action: TableAction, table: ModelObject): void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const menu = ref.current!;
        menu.showPopover();
        const bounds = menu.getBoundingClientRect();
        const margin = 4;
        menu.style.left = Math.max(margin, Math.min(anchor.x, window.innerWidth - bounds.width - margin)) + 'px';
        const top = anchor.y + bounds.height + margin <= window.innerHeight ? anchor.y : anchor.above - bounds.height;
        menu.style.top = Math.max(margin, top) + 'px';
        (menu.querySelector<HTMLButtonElement>('button:enabled') ?? menu).focus({ preventScroll: true });

        const outside = (e: PointerEvent) => {
            if (e.target instanceof Element && !menu.contains(e.target) &&
                e.target.closest('[aria-controls="explorer-table-actions"]') === null) close();
        };
        const scrollArea = anchor.opener.closest('.tree-scroll');
        const initialScroll = scrollArea?.scrollTop;
        const scrolled = () => {
            if (scrollArea?.scrollTop !== initialScroll) close();
        };
        scrollArea?.addEventListener('scroll', scrolled);
        document.addEventListener('pointerdown', outside, true);
        window.addEventListener('resize', close);
        return () => {
            scrollArea?.removeEventListener('scroll', scrolled);
            document.removeEventListener('pointerdown', outside, true);
            window.removeEventListener('resize', close);
        };
    }, [anchor, close]);

    function dismiss() {
        anchor.opener.focus({ preventScroll: true });
        close();
    }

    function keyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Tab' || event.key === 'Escape') {
            if (event.key === 'Escape') event.preventDefault();
            dismiss();
            return;
        }
        moveMenuFocus(event);
    }

    function item(action: ObjectAction, label: string, Icon: typeof Copy) {
        return <button type="button" role="menuitem" onClick={() => {
            dismiss();
            onObjectAction(action, object);
        }}><Icon size={15} aria-hidden="true" />{label}</button>;
    }
    const reference = canInsertReference(object);
    return <div id="explorer-table-actions" ref={ref} className="explorer-table-menu" popover="manual"
        role="menu" aria-label={`Actions for ${object.path}`} tabIndex={-1} onKeyDown={keyDown}
        onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget) &&
                !(event.relatedTarget instanceof Element && event.relatedTarget.matches('[aria-controls="explorer-table-actions"]'))) close();
        }}>
        {available && actions.map(({ key, label, Icon }) =>
            <button type="button" key={key} role="menuitem" disabled={!available[key]} onClick={() => {
                dismiss();
                perform(key, object);
            }}><Icon size={15} aria-hidden="true" />{label}</button>)}
        {object.type === 'Measure' && item('test', hasDraft ? 'Test draft in DAX' : 'Test measure in DAX', SquareTerminal)}
        {(object.type === 'Column' || object.type === 'CalculatedColumn') && item('values', 'Preview distinct values in DAX', SquareTerminal)}
        {query && reference && item('insert', 'Insert in query', TextCursorInput)}
        {reference && item('copyReference', 'Copy DAX reference', Copy)}
        {item('copyPath', 'Copy object path', Copy)}
        <hr />
        {!kept && item('keep', 'Keep open in tab', Pin)}
        {item('properties', 'Show properties', SlidersHorizontal)}
        {reference && item('rename', 'Rename…', PencilLine)}
    </div>;
}
