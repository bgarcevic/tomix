const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('tomixLocalPicker', {
    browse: (base, location) => ipcRenderer.invoke('tomix:local-path', 'browse', base, location),
    open: (base, location) => ipcRenderer.invoke('tomix:local-path', 'open', base, location),
  });
}
