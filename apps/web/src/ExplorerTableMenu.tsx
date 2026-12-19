import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Calculator, Hash, RefreshCw, SquareTerminal, Table2 } from 'lucide-react';
import { previewLimit } from './daxQueries';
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

export interface TableMenuAnchor {
    tableId: string;
    opener: HTMLButtonElement;
    x: number;
    y: number;
    above: number;
}

export function ExplorerTableMenu({ anchor, table, available, close, perform }: {
    anchor: TableMenuAnchor;
    table: ModelObject;
    available: TableActionAvailability;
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

    return <div id="explorer-table-actions" ref={ref} className="explorer-table-menu" popover="manual"
        role="menu" aria-label={`Actions for ${table.name}`} tabIndex={-1} onKeyDown={keyDown}
        onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget) &&
                !(event.relatedTarget instanceof Element && event.relatedTarget.matches('[aria-controls="explorer-table-actions"]'))) close();
        }}>
        {actions.map(({ key, label, Icon }) =>
            <button type="button" key={key} role="menuitem" disabled={!available[key]} onClick={() => {
                dismiss();
                perform(key, table);
            }}><Icon size={15} aria-hidden="true" />{label}</button>)}
    </div>;
}
