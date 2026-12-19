import { Activity, useState, type ReactNode } from 'react';
import { GripVertical, PanelLeft, PanelRight } from 'lucide-react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { PanelSettings } from './panelPreferences';

type Side = 'explorer' | 'properties';
const names = { explorer: 'Model explorer', properties: 'Properties' };
const mac = navigator.platform.includes('Mac');

export function PanelToggle({ side, settings, disabled }: { side: Side; settings: PanelSettings; disabled?: boolean }) {
    const { panels, change } = settings;
    const field = side === 'explorer' ? 'explorerOpen' : 'propertiesOpen';
    const Icon = (side === 'explorer') === panels.explorerRight ? PanelRight : PanelLeft;
    const label = (panels[field] && !disabled ? 'Hide ' : 'Show ') + names[side];
    const hint = side === 'explorer' ? (mac ? ' (⇧⌘S)' : ' (Ctrl+Shift+S)') : '';
    return <button type="button" className="panel-toggle" disabled={disabled}
        aria-label={label} title={label + hint} aria-pressed={panels[field] && !disabled}
        aria-keyshortcuts={side === 'explorer' ? (mac ? 'Meta+Shift+S' : 'Control+Shift+S') : undefined}
        onClick={() => change({ [field]: !panels[field] })}><Icon size={17} /></button>;
}

export function WorkspacePanels({ explorer, properties, children, settings, bottom }: {
    explorer: (handle: ReactNode) => ReactNode;
    properties?: (handle: ReactNode) => ReactNode;
    children: ReactNode;
    bottom?: ReactNode;
    settings: PanelSettings;
}) {
    const { panels, change } = settings;
    const [drag, setDrag] = useState<Side | null>(null);
    const [over, setOver] = useState('');
    const right = (side: Side) => (side === 'explorer') === panels.explorerRight;
    const visible = { explorer: panels.explorerOpen, properties: !!properties && panels.propertiesOpen };
    const widths: Record<string, number> = {};
    if (visible.explorer) widths.explorer = panels.explorerWidth;
    if (visible.properties) widths.properties = panels.propertiesWidth;
    widths.document = 100 - (widths.explorer || 0) - (widths.properties || 0);
    function finish() { setDrag(null); setOver(''); }
    function sidebar(side: Side) {
        const render = side === 'explorer' ? explorer : properties;
        const label = 'Move ' + names[side] + ' to the ' + (right(side) ? 'left' : 'right');
        const handle = <button type="button" className="dock-grip" draggable title={label + ' · Drag or click'}
            aria-label={label} onClick={() => change({ explorerRight: !panels.explorerRight })}
            onDragStart={event => {
                event.dataTransfer.setData('application/x-tomix-sidebar', side);
                event.dataTransfer.effectAllowed = 'move';
                setDrag(side);
            }} onDragEnd={finish}><GripVertical size={14} /></button>;
        return <Activity key={side} mode={visible[side] ? 'visible' : 'hidden'}>
            <Panel id={side} className="workspace-pane" minSize="15%" maxSize="40%">
                {render?.(handle)}
            </Panel>
        </Activity>;
    }
    const left = panels.explorerRight ? 'properties' : 'explorer';
    const rightSide = left === 'properties' ? 'explorer' : 'properties';
    const divider = (side: Side) => visible[side] && <Separator key={side + '-divider'} className={right(side) ? 'panel-divider right' : 'panel-divider'}
        aria-label={'Resize ' + names[side]} />;
    return <main className="workspace">
        <Group orientation="horizontal" defaultLayout={widths} onLayoutChanged={(layout, meta) => {
            if (!meta.isUserInteraction) return;
            change({ ...(visible.explorer && { explorerWidth: layout.explorer }),
                ...(visible.properties && { propertiesWidth: layout.properties }) });
        }}>
            {[sidebar(left), divider(left), <Panel key="document" id="document" minSize="20%" className="workspace-pane">
                <Group orientation="vertical">
                    <Panel id="canvas" className="workspace-pane" minSize="25%">{children}</Panel>
                    {bottom && <Separator className="panel-divider vertical" aria-label="Resize model checks" />}
                    {bottom && <Panel id="checks" defaultSize="33%" minSize="135px" maxSize="70%" className="workspace-pane">
                        {bottom}
                    </Panel>}
                </Group>
            </Panel>, divider(rightSide), sidebar(rightSide)]}
        </Group>
        {drag && <div className="panel-drop-zones">{(['left', 'right'] as const).map(edge =>
            <div key={edge} className={'panel-drop-zone ' + (over === edge ? 'over' : '')}
                onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setOver(edge); }}
                onDrop={event => {
                    event.preventDefault();
                    change({ explorerRight: (edge === 'right') === (drag === 'explorer') });
                    finish();
                }}>Dock {names[drag]} {edge}</div>)}</div>}
    </main>;
}
