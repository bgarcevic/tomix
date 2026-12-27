import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

const enabledItems = '[role="menuitem"]:not(:disabled)';

export function moveMenuFocus(event: KeyboardEvent<HTMLElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(enabledItems));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next;
    switch (event.key) {
        case 'Home': next = 0; break;
        case 'End': next = items.length - 1; break;
        case 'ArrowDown': next = (current + 1) % items.length; break;
        case 'ArrowUp': next = current <= 0 ? items.length - 1 : current - 1; break;
        default: return;
    }
    event.preventDefault();
    items[next].focus();
}

export function ToolbarMenu({ label, children, compact }: { label: string; children: ReactNode; compact?: boolean }) {
    const id = useId();
    const menu = useRef<HTMLDivElement>(null);
    return <div className="toolbar-menu">
        <button id={id} className="menu-trigger" aria-label={compact ? label : undefined} title={compact ? label : undefined}
            popoverTarget={id + '-menu'} aria-haspopup="menu"
            onKeyDown={event => {
                if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    menu.current?.showPopover();
                }
            }}>
            {!compact && label}<ChevronDown size={13} aria-hidden="true" />
        </button>
        <div ref={menu} id={id + '-menu'} className="toolbar-menu-popup" popover="auto"
            role="menu" aria-labelledby={id} tabIndex={-1}
            onKeyDown={event => {
                if (!event.currentTarget.contains(event.target as Node)) return;
                if (event.key === 'Tab') menu.current?.hidePopover();
                else moveMenuFocus(event);
            }}
            onClick={event => {
                const item = (event.target as Element).closest('[role="menuitem"]');
                if (item && event.currentTarget.contains(item)) menu.current?.hidePopover();
            }}
            onToggle={event => {
                if (event.newState === 'open') {
                    const first = event.currentTarget.querySelector<HTMLButtonElement>(enabledItems);
                    (first ?? event.currentTarget).focus();
                }
            }}>
            {children}
        </div>
    </div>;
}
