const { app, BrowserWindow, dialog } = require('electron');
const { readdir, stat } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const extensions = ['bim', 'tmsl', 'pbip', 'pbism', 'tmdl'];
const page = path.join(__dirname, 'welcome', 'local-picker.html');
const pageUrl = pathToFileURL(page).href;
const isModelFile = name => extensions.includes(path.extname(name).slice(1).toLowerCase());

async function listDirectory(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const items = await Promise.all(entries.filter(entry => !entry.name.startsWith('.')).map(async entry => {
    const location = path.join(directory, entry.name);
    const info = entry.isSymbolicLink() ? await stat(location).catch(() => null) : entry;
    if (info?.isDirectory() || (info?.isFile() && isModelFile(entry.name)))
      return { name: entry.name, location, folder: info.isDirectory() };
  }));
  return {
    directory, parent: path.dirname(directory),
    items: items.filter(Boolean).sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)),
  };
}

// Electron's native chooser accepts both kinds on macOS, but becomes directory-only
// on Windows and Linux when both flags are set. Keep a single picker on those hosts.
async function chooseLocalPath(owner) {
  if (process.platform === 'darwin') {
    const result = await dialog.showOpenDialog(owner, {
      title: 'Open local model', buttonLabel: 'Open',
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: 'Tabular models', extensions }],
    });
    return result.canceled ? undefined : result.filePaths[0];
  }
  const picker = new BrowserWindow({
    parent: owner, modal: true, show: false, title: 'Open local model',
    width: 660, height: 480, minWidth: 400, minHeight: 310, autoHideMenuBar: true,
    backgroundColor: owner.getBackgroundColor(),
    webPreferences: {
      preload: path.join(__dirname, 'local-picker-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  picker.removeMenu();
  const contents = picker.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  let selected;
  const closed = new Promise(resolve => picker.once('closed', () => resolve(selected)));
  contents.ipc.handle('tomix:local-path', async (event, action, base, input) => {
    if (event.senderFrame !== contents.mainFrame || event.senderFrame.url !== pageUrl)
      throw new Error('Open the local model picker first.');
    try {
      const location = path.resolve(base || app.getPath('home'), input || '.');
      if (action === 'browse') return await listDirectory(location);
      if (action !== 'open') throw new Error('Unknown picker action.');
      const info = await stat(location);
      if (!info.isDirectory() && !(info.isFile() && isModelFile(location)))
        return { error: 'Choose a model folder or a BIM, TMSL, TMDL, PBIP, or PBISM file.' };
      if (!picker.isDestroyed()) {
        selected = location;
        picker.close();
      }
      return {};
    } catch (error) {
      return { error: error.message };
    }
  });
  try {
    await picker.loadFile(page);
    if (!picker.isDestroyed()) picker.show();
    return await closed;
  } finally {
    if (!picker.isDestroyed()) picker.destroy();
  }
}

module.exports = { chooseLocalPath };
