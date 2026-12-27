import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cellValue, serializeSelection } from './queryData';
import type { QueryGrid } from './session';

interface Cell { row: number; column: number }
interface Selection { anchor: Cell; end: Cell }

function bounds({ anchor, end }: Selection) {
    return {
        top: Math.min(anchor.row, end.row), bottom: Math.max(anchor.row, end.row),
        left: Math.min(anchor.column, end.column), right: Math.max(anchor.column, end.column),
    };
}

const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 12 });
const integer = new Intl.NumberFormat();

export function useGridSelection(grid: QueryGrid, rows: unknown[][], start: number, onCopy: (text: string, notice: string) => void) {
    const [range, setRange] = useState<Selection>();
    const dragging = useRef(false);
    useLayoutEffect(() => { setRange(undefined); dragging.current = false; }, [rows, start]);
    useLayoutEffect(() => {
        function release() { dragging.current = false; }
        window.addEventListener('pointerup', release);
        window.addEventListener('pointercancel', release);
        window.addEventListener('blur', release);
        return () => {
            window.removeEventListener('pointerup', release);
            window.removeEventListener('pointercancel', release);
            window.removeEventListener('blur', release);
        };
    }, []);
    const area = range && bounds(range);
    const count = area && (area.right - area.left + 1) * (area.bottom - area.top + 1);

    function summary() {
        if (!area || !count || count < 2) return;
        let sum = 0, numbers = 0, whole = 0n, hasBigInt = false, hasFraction = false;
        for (let r = area.top; r <= area.bottom; r++) {
            for (let c = area.left; c <= area.right; c++) {
                const value = rows[r]?.[c];
                if (typeof value === 'bigint') {
                    whole += value;
                    hasBigInt = true;
                } else if (typeof value === 'number' && Number.isFinite(value)) {
                    sum += value;
                    if (Number.isSafeInteger(value)) whole += BigInt(value);
                    else hasFraction = true;
                } else continue;
                numbers++;
            }
        }
        const label = number.format(count) + ' cells';
        if (hasBigInt) {
            if (hasFraction) return label;
            const divisor = BigInt(numbers);
            const average = whole % divisor === 0n ? integer.format(whole / divisor) : '≈ ' + number.format(Number(whole) / numbers);
            return label + ' · Sum ' + integer.format(whole) + ' · Average ' + average;
        }
        return numbers ? label + ' · Sum ' + number.format(sum) + ' · Average ' + number.format(sum / numbers) : label;
    }

    function position(cell: HTMLTableCellElement) {
        const tr = cell.parentElement as HTMLTableRowElement;
        return { row: start + tr.sectionRowIndex, column: cell.cellIndex - 1 };
    }
    function choose(cell: HTMLTableCellElement, extend: boolean) {
        const end = position(cell);
        const anchor = extend && range ? range.anchor : end;
        setRange({ anchor, end });
        cell.focus({ preventScroll: true });
        cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    function pointerDown(event: PointerEvent<HTMLTableCellElement>) {
        if (event.button !== 0 || event.pointerType === 'touch') return;
        event.preventDefault();
        dragging.current = true;
        choose(event.currentTarget, event.shiftKey);
    }
    function pointerOver(event: PointerEvent<HTMLTableCellElement>) {
        if (!event.buttons) dragging.current = false;
        if (dragging.current && event.buttons === 1) choose(event.currentTarget, true);
    }
    function keyDown(event: KeyboardEvent<HTMLTableCellElement>) {
        const key = event.key.toLowerCase();
        const modifier = event.metaKey || event.ctrlKey;
        const cell = event.currentTarget;
        if (modifier && key === 'c') {
            event.preventDefault();
            const here = position(cell);
            const { top, bottom, left, right } = area ?? bounds({ anchor: here, end: here });
            if (top === bottom && left === right && !event.shiftKey) {
                const value = rows[top][left];
                onCopy(value == null ? '' : cellValue(value), 'Cell copied');
            } else {
                const data = rows.slice(top, bottom + 1).map(row => row.slice(left, right + 1));
                if (event.shiftKey) data.unshift(grid.columns.slice(left, right + 1).map(c => c.name));
                onCopy(serializeSelection(data), event.shiftKey ? 'Selection copied with headers' : 'Selection copied');
            }
            return;
        }
        if (modifier && key === 'a') {
            event.preventDefault();
            setRange({ anchor: { row: 0, column: 0 }, end: { row: rows.length - 1, column: grid.columns.length - 1 } });
            return;
        }
        if (key === 'escape') {
            setRange(undefined);
            return;
        }
        const row = cell.parentElement as HTMLTableRowElement;
        const next = key === 'arrowdown' ? row.nextElementSibling?.children[cell.cellIndex] :
            key === 'arrowup' ? row.previousElementSibling?.children[cell.cellIndex] :
            key === 'arrowleft' ? cell.previousElementSibling :
            key === 'arrowright' ? cell.nextElementSibling :
            key === 'home' ? row.cells[1] : key === 'end' ? row.lastElementChild : undefined;
        if (next instanceof HTMLTableCellElement && next.tagName === 'TD') {
            event.preventDefault();
            if (event.shiftKey && !range) {
                setRange({ anchor: position(cell), end: position(next) });
                next.focus();
            } else choose(next, event.shiftKey);
        }
    }

    return {
        summary: summary(),
        cellEvents: { onKeyDown: keyDown, onPointerDown: pointerDown, onPointerOver: pointerOver },
        selected: (row: number, col: number) => !!area && row >= area.top && row <= area.bottom && col >= area.left && col <= area.right,
    };
}
