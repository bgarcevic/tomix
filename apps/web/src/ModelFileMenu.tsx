import { FileCode2, FolderOpen, PanelLeftClose } from 'lucide-react';
import { ToolbarMenu } from './ToolbarMenu';

declare global {
    interface Window {
        tomixModels?: {
            open(): Promise<void>;
            close(): void;
            onShortcuts?(show: () => void): () => void;
        };
    }
}

export function ModelFileMenu({ onError, openQuery }: { onError: (message: string) => void; openQuery(): void }) {
    const desktop = window.tomixModels;
    if (!desktop) return null;

    return <ToolbarMenu label="File">
        <button role="menuitem" onClick={() => {
            void desktop.open().catch(error => onError(error instanceof Error ? error.message : String(error)));
        }}><FolderOpen size={16}/>Open model…</button>
        {window.tomixQueryFiles?.open && <button role="menuitem" onClick={openQuery} aria-keyshortcuts="Control+Shift+O Meta+Shift+O">
            <FileCode2 size={16}/>Open DAX query…</button>}
        <button role="menuitem" onClick={() => desktop.close()}><PanelLeftClose size={16}/>Close model</button>
    </ToolbarMenu>;
}
