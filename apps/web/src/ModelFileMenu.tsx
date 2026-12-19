import { FolderOpen, PanelLeftClose } from 'lucide-react';
import { ToolbarMenu } from './ToolbarMenu';

declare global {
    interface Window {
        tomixModels?: {
            open(): Promise<void>;
            close(): void;
        };
    }
}

export function ModelFileMenu({ onError }: { onError: (message: string) => void }) {
    const desktop = window.tomixModels;
    if (!desktop) return null;

    return <ToolbarMenu label="File">
        <button role="menuitem" onClick={() => {
            void desktop.open().catch(error => onError(error instanceof Error ? error.message : String(error)));
        }}><FolderOpen size={16}/>Open model…</button>
        <button role="menuitem" onClick={() => desktop.close()}><PanelLeftClose size={16}/>Close model</button>
    </ToolbarMenu>;
}
