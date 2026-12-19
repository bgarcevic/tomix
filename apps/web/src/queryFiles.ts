declare global {
    interface Window {
        tomixQueryFiles?: {
            open?(): Promise<{ name: string; text: string } | null>;
            exportCsv?(text: string): Promise<boolean>;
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
    return saveText(name + '.dax', text, 'DAX query', 'text/plain', '.dax');
}

export async function exportCsv(text: string) {
    if (window.tomixQueryFiles?.exportCsv) return window.tomixQueryFiles.exportCsv(text);
    return saveText('Query results.csv', text, 'CSV file', 'text/csv', '.csv');
}

async function saveText(suggestedName: string, text: string, description: string, mime: string, extension: string) {
    if (window.showSaveFilePicker) {
        try {
            const file = await window.showSaveFilePicker({
                suggestedName, types: [{ description, accept: { [mime]: [extension] } }],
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
    const url = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }));
    link.href = url;
    link.download = suggestedName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    // A browser download provides no completion signal. Keep the tab's unsaved-edit indicator.
    return false;
}
