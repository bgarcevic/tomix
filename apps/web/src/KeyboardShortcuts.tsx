import { useState } from 'react';
import { Keyboard, Search } from 'lucide-react';
import { Modal } from './Inspector';
import './shortcuts.css';

const mac = navigator.platform.includes('Mac');
const mod = mac ? '⌘' : 'Ctrl+';
const shift = mac ? '⇧⌘' : 'Ctrl+Shift+';
const option = mac ? '⌥' : 'Alt+';

export function KeyboardShortcuts({ close }: { close(): void }) {
    const [filter, setFilter] = useState('');
    const groups: { title: string; rows: string[][] }[] = [
        { title: 'Workspace', rows: [
            ['Quick access', mod + 'P'],
            ['Find an action', shift + 'P'],
            ['Actions on a Quick access result', mod + 'K'],
            ['Search the explorer', mod + 'K'],
            ['Toggle the explorer', shift + 'S'],
            ['Keyboard shortcuts', '?'],
            ...window.tomixModels ? [
                ['Open a model', mod + 'O'],
                ['Close model', mod + 'W'],
            ] : [],
        ] },
        { title: 'Model editor', rows: [
            ['Back or forward', option + '← / →'],
            ['Keep object open', 'Double-click'],
            ...window.tomixModels ? [
                ['Next object tab', 'Ctrl+Tab'],
                ['Previous object tab', 'Ctrl+Shift+Tab'],
            ] : [],
            ['Close focused object tab', 'Delete'],
            ['Object menu', 'Shift+F10'],
            ['Rename object', 'F2'],
            ['Find a property', 'F4'],
            ['Check model', shift + 'M'],
            ['Apply draft to session', mod + 'Enter'],
            ['Save model and sync mirror', mod + 'S'],
        ] },
        { title: 'Queries', rows: [
            ...window.tomixModels ? [
                ['New query tab', mod + 'T'],
                ['Next query tab', 'Ctrl+Tab'],
                ['Previous query tab', 'Ctrl+Shift+Tab'],
                ['Open DAX file', shift + 'O'],
            ] : [],
            ['Rename focused tab', 'F2'],
            ['Run selection or script', mod + 'Enter'],
            ['Run whole script', shift + 'Enter'],
            ['Run statement at cursor', option + mod + 'Enter'],
        ] },
        { title: 'Editing', rows: [
            ['Go to DAX object', 'F12'],
            ['Show suggestions', 'Ctrl+Space'],
            ['Toggle line comment', mod + '/'],
            ['Undo', mod + 'Z'],
            ['Redo', mod + 'Y'],
        ] },
        { title: 'Results', rows: [
            ['Extend selection', 'Shift+Arrows'],
            ['Select all filtered rows', mod + 'A'],
            ['Copy selection', mod + 'C'],
            ['Copy with column headers', shift + 'C'],
            ['Clear selection', 'Esc'],
        ] },
    ];
    const words = filter.toLowerCase().trim().split(/\s+/);
    const matches = groups.map(({ title, rows }) => ({
        title,
        rows: rows.filter(([name, keys]) => {
            const text = (title + ' ' + name + ' ' + keys + ' ' +
                keys.replace('⌘', 'cmd command ').replace('⇧', 'shift ').replace('⌥', 'alt option ')).toLowerCase();
            return words.every(word => text.includes(word));
        }),
    })).filter(group => group.rows.length);
    return <Modal title="Keyboard shortcuts" icon={Keyboard} close={close}>
        <label className="shortcut-filter"><Search size={16}/>
            <input autoFocus type="search" aria-label="Filter keyboard shortcuts" value={filter}
                onKeyDown={event => {
                    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        close();
                    }
                }}
                onChange={event => setFilter(event.target.value)} placeholder="Find an action or key" />
        </label>
        <div className="shortcut-list">
            {matches.map(({ title, rows }) => <section key={title}>
                <h3>{title}</h3>
                <dl>{rows.map(([name, keys]) => <div key={name}>
                    <dt>{name}</dt><dd><kbd>{keys}</kbd></dd>
                </div>)}</dl>
            </section>)}
            {!matches.length && <p className="hint" role="status">No matching shortcuts</p>}
        </div>
        <div className="dialog-actions"><button onClick={close}>Close</button></div>
    </Modal>;
}
