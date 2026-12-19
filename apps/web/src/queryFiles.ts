declare global {
    interface Window {
        tomixQueryFiles?: {
            copy(text: string): Promise<void>;
            saveAs(name: string, text: string): Promise<boolean>;
        };
        showSaveFilePicker?(options: {
            suggestedName: string;
            types: { description: string; accept: Record<string, string[]> }[];
        }): Promise<{ createWritable(): Promise<FileSystemWritableFileStream> }>;
    }
}

export async function copyQuery(text: string) {
    if (window.tomixQueryFiles) await window.tomixQueryFiles.copy(text);
    else await navigator.clipboard.writeText(text);
}

export async function saveQueryAs(name: string, text: string): Promise<boolean> {
    if (window.tomixQueryFiles) return window.tomixQueryFiles.saveAs(name, text);
    const suggestedName = name + '.dax';
    if (window.showSaveFilePicker) {
        try {
            const file = await window.showSaveFilePicker({
                suggestedName, types: [{ description: 'DAX query', accept: { 'text/plain': ['.dax'] } }],
            });
            const stream = await file.createWritable();
            await stream.write(text);
            await stream.close();
            return true;
        } catch (reason) {
            if (reason instanceof DOMException && reason.name === 'AbortError') return false;
            throw reason;
        }
    }
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    link.href = url;
    link.download = suggestedName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    // A browser download provides no completion signal. Keep the tab's unsaved-edit indicator.
    return false;
}
