import { Fragment, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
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

export interface ObjectCommand {
    label: string;
    Icon: typeof Copy;
    disabled?: boolean;
    divider?: boolean;
    execute(): void;
}

// Explorer and Quick access share both the commands and the availability rules.
export function objectCommands(object: ModelObject, context: {
    query: boolean;
    hasDraft: boolean;
    kept: boolean;
    available?: TableActionAvailability;
    onTableAction(action: TableAction, table: ModelObject): void;
    onObjectAction(action: ObjectAction, object: ModelObject): void;
}) {
    const commands: ObjectCommand[] = [];
    const reference = canInsertReference(object);
    const add = (action: ObjectAction, label: string, Icon: typeof Copy) => {
        commands.push({ label, Icon, execute: () => context.onObjectAction(action, object) });
    };
    if (context.available) {
        for (const { key, label, Icon } of actions) {
            commands.push({ label, Icon, disabled: !context.available[key], execute: () => context.onTableAction(key, object) });
        }
    }
    if (object.type === 'Measure') add('test', context.hasDraft ? 'Test draft in DAX' : 'Test measure in DAX', SquareTerminal);
    if (object.type === 'Column' || object.type === 'CalculatedColumn') add('values', 'Preview distinct values in DAX', SquareTerminal);
    if (context.query && reference) add('insert', 'Insert in query', TextCursorInput);
    if (reference) add('copyReference', 'Copy DAX reference', Copy);
    add('copyPath', 'Copy object path', Copy);
    const divider = commands.length;
    if (!context.kept) add('keep', 'Keep open in tab', Pin);
    add('properties', 'Show properties', SlidersHorizontal);
    if (reference) add('rename', 'Rename…', PencilLine);
    commands[divider].divider = true;
    return commands;
}

export function ExplorerMenu({ anchor, object, commands, close }: {
    anchor: MenuAnchor;
    object: ModelObject;
    commands: ObjectCommand[];
    close(): void;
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

    return <div id="explorer-table-actions" ref={ref} className="explorer-table-menu" popover="manual"
        role="menu" aria-label={`Actions for ${object.path}`} tabIndex={-1} onKeyDown={keyDown}
        onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget) &&
                !(event.relatedTarget instanceof Element && event.relatedTarget.matches('[aria-controls="explorer-table-actions"]'))) close();
        }}>
        {commands.map(({ label, Icon, divider, disabled, execute }) => <Fragment key={label}>
            {divider && <hr />}
            <button type="button" role="menuitem" disabled={disabled} onClick={() => {
                dismiss();
                execute();
            }}><Icon size={15} aria-hidden="true" />{label}</button>
        </Fragment>)}
    </div>;
}
