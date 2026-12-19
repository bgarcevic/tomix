import type { ModelObject } from './session';

export function searchObjects<T extends ModelObject>(objects: T[], search: string) {
    const term = search.trim().toLowerCase();
    if (!term) return objects;
    const words = term.split(/\s+/);
    const matches: { object: T; score: number }[] = [];
    for (const object of objects) {
        const name = object.name.toLowerCase();
        const path = object.path.toLowerCase();
        const text = [name, path, object.displayFolder, object.type, object.type === 'Model' ? 'model properties' : ''].join(' ').toLowerCase();
        if (!words.every(word => text.includes(word))) continue;
        const score = name === term || path === term ? 0 : name.startsWith(term) ? 1 :
            name.includes(term) ? 2 : path.includes(term) ? 3 : 4;
        matches.push({ object, score });
    }
    return matches.sort((a, b) => a.score - b.score).map(match => match.object);
}

export interface DisplayGroup {
    folders: Map<string, DisplayGroup>;
    members: ModelObject[];
    count: number;
}

export function displayPaths(object: ModelObject) {
    const names = new Set((object.displayFolder ?? '').split(';').map(name => name.trim()).filter(Boolean));
    return [...names].map(name => name.split('\\').filter(Boolean)).filter(path => path.length);
}

export function displayTree(objects: ModelObject[]): DisplayGroup {
    const group = (): DisplayGroup => ({ folders: new Map(), members: [], count: 0 });
    const root = group();
    for (const object of objects) {
        const paths = displayPaths(object);
        if (!paths.length) root.members.push(object);
        for (const path of paths) {
            let parent = root;
            for (const name of path) {
                if (!parent.folders.has(name)) parent.folders.set(name, group());
                parent = parent.folders.get(name)!;
                parent.count++;
            }
            parent.members.push(object);
        }
    }
    return root;
}
