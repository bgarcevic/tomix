import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { QueryGrid } from './session';
import { cellValue, type Sort } from './queryData';

const min = 58, max = 1200;
function ColumnHandle({ name, width, change }: {
    name: string; width: number; change(width?: number): void;
}) {
    const drag = useRef<{ x: number; width: number } | null>(null);
    const resize = (width: number) => change(Math.max(min, Math.min(max, Math.round(width))));
    return <span role="separator" aria-orientation="vertical" aria-label={'Resize ' + name} title="Drag to resize · Double-click to fit"
        tabIndex={0} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
        onDoubleClick={() => change()}
        onPointerDown={event => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, width };
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onPointerMove={event => {
            if (drag.current) resize(drag.current.width + event.clientX - drag.current.x);
        }}
        onKeyDown={event => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault();
                resize(width + (event.key === 'ArrowRight' ? 12 : -12));
            }
            if (event.key === 'Enter') change();
        }} />;
}

export function ResultTable({ grid, rows, sort, onSort, onCopy }: {
    grid: QueryGrid; rows: unknown[][]; sort?: Sort; onSort(sort?: Sort): void; onCopy(value: string): void;
}) {
    const [sizes, setSizes] = useState<Record<number, number | undefined>>({});
    const [page, setPage] = useState(0);
    const scroller = useRef<HTMLDivElement>(null);
    // Keep wide tables responsive. Sorting, filtering and export use the full result.
    const pageSize = Math.max(25, Math.min(250, Math.floor(5000 / (grid.columns.length || 1))));
    const start = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1)) * pageSize;
    const natural = useMemo(() => grid.columns.map(({ name }, i) => {
        let length = 10;
        for (const row of grid.rows.slice(0, 40)) length = Math.max(length, cellValue(row[i]).length);
        return Math.min(400, Math.max(length * 8 + 24, name.length * 8 + 48));
    }), [grid]);
    const widths = natural.map((w, index) => sizes[index] ?? w);
    const go = (n: number) => {
        setPage(n);
        if (scroller.current) scroller.current.scrollTop = 0;
    };
    useLayoutEffect(() => {
        setPage(0);
        if (scroller.current) scroller.current.scrollTop = 0;
    }, [rows]);
    function keyDown(event: KeyboardEvent<HTMLTableCellElement>, value: unknown) {
        const key = event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && key === 'c' && window.getSelection()?.isCollapsed !== false) {
            event.preventDefault();
            onCopy(value == null ? '' : cellValue(value));
            return;
        }
        const td = event.currentTarget;
        const row = td.parentElement as HTMLTableRowElement;
        const next = key === 'arrowdown' ? row.nextElementSibling?.children[td.cellIndex] :
            key === 'arrowup' ? row.previousElementSibling?.children[td.cellIndex] :
            key === 'arrowleft' ? td.previousElementSibling :
            key === 'arrowright' ? td.nextElementSibling : undefined;
        if (next instanceof HTMLTableCellElement && next.tagName === 'TD') {
            event.preventDefault();
            next.focus();
        }
    }
    return <>
        <div className="results interactive-grid" ref={scroller}>
            <table style={{ width: 48 + widths.reduce((a, b) => a + b, 0) }}>
                <colgroup><col style={{ width: 48 }} />{widths.map((width, i) => <col key={i} style={{ width }} />)}</colgroup>
                <thead><tr>
                    <th className="row-number" scope="col" aria-label="Row number">#</th>
                    {grid.columns.map(({ name }, i) => {
                        const direction = sort?.column === i ? sort.direction : undefined;
                        const Icon = direction === 'ascending' ? ArrowUp : direction ? ArrowDown : ArrowUpDown;
                        return <th key={i} scope="col" aria-sort={direction ?? 'none'}>
                            <button aria-label={'Sort by ' + name} title={name + ' · Sort ascending, descending or original'}
                                onClick={() => {
                                    go(0);
                                    onSort(direction === 'descending' ? undefined :
                                        { column: i, direction: direction === 'ascending' ? 'descending' : 'ascending' });
                                }}><span>{name}</span><Icon size={13} /></button>
                            <ColumnHandle name={name} width={widths[i]} change={value => setSizes({ ...sizes, [i]: value })} />
                        </th>;
                    })}
                </tr></thead>
                <tbody>{rows.slice(start, start + pageSize).map((row, i) =>
                    <tr key={i}>
                        <th className="row-number" scope="row">{start + i + 1}</th>
                        {row.map((value, j) => {
                            const text = cellValue(value);
                            return <td key={j} title={text} data-type={value == null ? 'null' : typeof value}
                                tabIndex={!i && !j ? 0 : -1} onKeyDown={event => keyDown(event, value)}>{text}</td>;
                        })}
                    </tr>)}</tbody>
            </table>
        </div>
        {rows.length > pageSize && <div className="result-pages">
            <button disabled={start === 0} onClick={() => go(start / pageSize - 1)} aria-label="Previous results page"><ChevronLeft size={14} /></button>
            {start + 1}–{Math.min(rows.length, start + pageSize)} of {rows.length}
            <button disabled={start + pageSize >= rows.length} onClick={() => go(start / pageSize + 1)} aria-label="Next results page"><ChevronRight size={14} /></button>
        </div>}
    </>;
}
