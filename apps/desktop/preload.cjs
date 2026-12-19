const { contextBridge, ipcRenderer, webUtils } = require('electron');

if (process.isMainFrame) {
  let mode = ipcRenderer.sendSync('tomix:get-appearance');
  const listeners = new Set();
  ipcRenderer.on('tomix:appearance-changed', (_event, current) => {
    if (mode === current) return;
    mode = current;
    for (const listener of listeners) listener(mode);
  });
  contextBridge.exposeInMainWorld('tomixAppearance', {
    get: () => mode,
    set: choice => ipcRenderer.invoke('tomix:set-appearance', choice),
    onChange: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });

  // The same native window navigates between the bundled chooser and the loopback editor.
  // Main-process IPC also checks the exact frame URL for each privileged operation.
  if (location.protocol === 'file:') {
    contextBridge.exposeInMainWorld('tomixWorkspace', {
      openModel: () => ipcRenderer.invoke('tomix:open-model'),
      onChooseLocal: listener => ipcRenderer.on('tomix:choose-local', () => listener()),
      dropModel: file => ipcRenderer.invoke('tomix:drop-model', webUtils.getPathForFile(file)),
      recent: (action, value) => ipcRenderer.invoke('tomix:recent', action, value),
      connection: (action, fields) => ipcRenderer.invoke('tomix:connection', action, fields),
      onShowConnections: listener => ipcRenderer.on('tomix:show-connections', () => listener()),
      onShowHome: listener => ipcRenderer.on('tomix:show-home', () => listener()),
      onError: listener => ipcRenderer.on('tomix:open-error', (_event, message) => listener(message)),
    });
  } else if (location.protocol === 'http:' && location.hostname === '127.0.0.1') {
    contextBridge.exposeInMainWorld('tomixPanels', {
      read: () => ipcRenderer.sendSync('tomix:get-panel-layout'),
      write: patch => ipcRenderer.invoke('tomix:set-panel-layout', patch),
    });
    contextBridge.exposeInMainWorld('tomixModels', {
      open: () => ipcRenderer.invoke('tomix:open-chooser'),
      close: () => ipcRenderer.send('tomix:close-model'),
      onShortcuts: listener => {
        const show = () => listener();
        ipcRenderer.on('tomix:keyboard-shortcuts', show);
        return () => { ipcRenderer.off('tomix:keyboard-shortcuts', show); };
      },
    });
    contextBridge.exposeInMainWorld('tomixQueryFiles', {
      copy: text => ipcRenderer.invoke('tomix:copy-query', text),
      open: () => ipcRenderer.invoke('tomix:open-query'),
      exportCsv: text => ipcRenderer.invoke('tomix:export-results', text),
      saveAs: (name, text) => ipcRenderer.invoke('tomix:save-query-as', name, text),
    });
    // An editor can join an older live host that has no catalog RPCs. The installed
    // desktop backend can still list connections without modifying that session.
    async function catalog(action, fields) {
      const { data, error } = await ipcRenderer.invoke('tomix:catalog', action, fields);
      if (error) throw new Error(error);
      return data;
    }
    contextBridge.exposeInMainWorld('tomixCatalog', {
      workspaces: () => catalog('workspaces'),
      models: (server, workspaceId) => catalog('models', { server, workspaceId }),
      cancel: () => ipcRenderer.send('tomix:cancel-catalog'),
    });
  }
}
