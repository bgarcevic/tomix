// Monaco publishes its M grammar as JavaScript. Register that grammar with the editor API we already use.
declare module 'monaco-editor/esm/vs/basic-languages/powerquery/powerquery.js' {
    import type { languages } from 'monaco-editor/esm/vs/editor/editor.api.js';
    export const language: languages.IMonarchLanguage;
    export const conf: languages.LanguageConfiguration;
}
