const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, session, shell } = require("electron");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { mkdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const { lstat, readFile, rename, unlink, writeFile } = require("node:fs/promises");
const { cliData, launchSession } = require("./model-session.cjs");
const { recentModels } = require("./recent-models.cjs");
const { localEntry, startupModel } = require("./model-path.cjs");
const { chooseLocalPath } = require("./local-picker.cjs");

const icon = path.join(__dirname, "icons", "tomix.png");
const welcomePath = path.join(__dirname, "welcome", "index.html");
const welcomeUrl = pathToFileURL(welcomePath).href;
const preload = path.join(__dirname, "preload.cjs");
const editorUrls = new WeakMap();
const windowSignals = new WeakMap();
const welcomeLoads = new WeakMap();
const connecting = new WeakSet();
const browseRequests = new WeakMap();
// Once the editor is connected, closing its socket lets tx apply its own grace
// period. Terminating it here could discard a draft or disconnect another client.
const starting = new Set();
let quitting = false;
let recents;

function windowBackground() {
  // Match the page surface while the welcome screen or model editor is loading.
  return nativeTheme.shouldUseDarkColors ? "#19262f" : "#f6f8f8";
}

function fromEditor(event) {
  const frame = event.senderFrame;
  return frame && frame === event.sender.mainFrame && editorUrls.get(event.sender) === frame.url;
}

function fromAppWindow(event) {
  return fromWelcome(event) || fromEditor(event);
}

function initializeAppearance() {
  const directory = app.getPath("userData");
  const file = path.join(directory, "appearance");
  try {
    const saved = readFileSync(file, "utf8").trim();
    if (saved === "dark" || saved === "light") nativeTheme.themeSource = saved;
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Could not read the saved appearance.", error.message);
  }
  nativeTheme.on("updated", () => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.setBackgroundColor(windowBackground());
      win.webContents.send("tomix:appearance-changed", nativeTheme.shouldUseDarkColors ? "dark" : "light");
    }
  });
  ipcMain.on("tomix:get-appearance", event => {
    // The sandboxed preload reads this once before the page paints, including on reload.
    event.returnValue = fromAppWindow(event) ? (nativeTheme.shouldUseDarkColors ? "dark" : "light") : null;
  });
  ipcMain.handle("tomix:set-appearance", (event, mode) => {
    if (!fromAppWindow(event)) throw new Error("Appearance can only be changed from a Tomix window.");
    if (mode !== "light" && mode !== "dark") throw new Error("Choose light or dark mode.");

    // Atomically persist this small setting before changing the appearance of every window.
    mkdirSync(directory, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, mode + "\n");
    renameSync(temporary, file);
    nativeTheme.themeSource = mode;
  });
}

function initializePanelLayout() {
  const file = path.join(app.getPath("userData"), "panel-layout.json");
  let saved = {};
  try { saved = JSON.parse(readFileSync(file, "utf8")) || {}; }
  catch (error) {
    if (error.code !== "ENOENT") console.warn("Could not read the panel layout.", error.message);
  }
  ipcMain.on("tomix:get-panel-layout", event => { event.returnValue = fromEditor(event) ? saved : null; });
  ipcMain.handle("tomix:set-panel-layout", (event, patch) => {
    if (!fromEditor(event)) throw new Error("A model editor is required.");
    const next = { ...saved };
    for (const key of ["explorerOpen", "propertiesOpen", "explorerRight", "resultsOpen"]) {
      if (typeof patch?.[key] === "boolean") next[key] = patch[key];
    }
    for (const key of ["explorerWidth", "propertiesWidth", "resultsHeight"]) {
      const size = patch?.[key];
      if (Number.isFinite(size) && size > 0 && size < 100) next[key] = size;
    }
    writeFileSync(file + ".tmp", JSON.stringify(next));
    renameSync(file + ".tmp", file);
    saved = next;
  });
}

function closeIfIdle() {
  if (process.platform !== "darwin" && !starting.size && !BrowserWindow.getAllWindows().length) app.quit();
}

function updateCloseMenu(win) {
  const item = Menu.getApplicationMenu()?.getMenuItemById("close-model");
  if (item) item.label = editorUrls.has(win.webContents) ? "Close Model" : "Close Window";
  const shortcuts = Menu.getApplicationMenu()?.getMenuItemById("shortcut-help");
  if (shortcuts) shortcuts.enabled = editorUrls.has(win.webContents);
}

function createWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  const display = focused ? screen.getDisplayMatching(focused.getBounds()) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.min(1440, area.width);
  const height = Math.min(900, area.height);
  const win = new BrowserWindow({
    width, height, minWidth: Math.min(800, width), minHeight: Math.min(540, height),
    x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2),
    show: false, title: "Tomix", icon, backgroundColor: windowBackground(),
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = win.webContents;
  const lifetime = new AbortController();
  windowSignals.set(win, lifetime.signal);
  contents.once("destroyed", () => {
    lifetime.abort();
    cancelBrowse(contents);
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => {
    if (event.url !== editorUrls.get(contents)) event.preventDefault();
  });
  contents.on("will-redirect", event => event.preventDefault());
  contents.on("did-navigate", (_event, url) => {
    if (url === welcomeUrl) editorUrls.delete(contents);
    cancelBrowse(contents);
    contents.navigationHistory.clear();
    if (win.isFocused()) updateCloseMenu(win);
  });
  // Let the focused editor choose between native text, Monaco and model history.
  contents.on("before-input-event", (_event, input) => {
    const historyShortcut = editorUrls.has(contents) && (input.meta || input.control) && !input.alt &&
      ["z", "y"].includes(input.key.toLowerCase());
    contents.setIgnoreMenuShortcuts(historyShortcut);
  });
  contents.on("will-prevent-unload", event => {
    const answer = dialog.showMessageBoxSync(win, {
      type: "question", buttons: ["Keep editing", "Discard changes"],
      defaultId: 0, cancelId: 0,
      message: "Discard unsaved work in this window?",
      detail: "Leaving the model discards unapplied model edits and unsaved query text.",
    });
    if (answer === 1) event.preventDefault();
    else {
      welcomeLoads.delete(win);
      quitting = false;
    }
  });
  return win;
}

async function showWelcome({ win, panel, error } = {}) {
  win ??= BrowserWindow.getAllWindows().find(candidate => !connecting.has(candidate) &&
    (welcomeLoads.has(candidate) || candidate.webContents.getURL() === welcomeUrl)) ?? createWindow();
  if (win.webContents.getURL() !== welcomeUrl) {
    const loading = welcomeLoads.get(win) ?? win.loadFile(welcomePath);
    welcomeLoads.set(win, loading);
    try { await loading; }
    catch (reason) {
      // The window can close during navigation, or its editor can veto leaving unsaved work.
      if (win.isDestroyed() || reason.code === "ERR_ABORTED") return;
      throw reason;
    } finally {
      if (welcomeLoads.get(win) === loading) welcomeLoads.delete(win);
    }
  }
  if (win.isDestroyed() || win.webContents.getURL() !== welcomeUrl) return;
  win.show();
  if (panel) win.webContents.send("tomix:show-" + panel);
  if (error) win.webContents.send("tomix:open-error", error);
}

function closeModel(win) {
  if (win && !win.isDestroyed() && editorUrls.has(win.webContents)) return showWelcome({ win });
}

async function openModel(win, model) {
  const signal = windowSignals.get(win);
  let launch;
  let joined = false;
  const stopOpening = () => { if (!joined) launch?.child.kill(); };
  try {
    signal.throwIfAborted();
    const resources = app.isPackaged ? process.resourcesPath : undefined;
    if (typeof model === "string")
      model = await localEntry(model, async () => (await cliData(["connect"], resources, signal)).connection);
    signal.throwIfAborted();
    launch = launchSession(model, resources);
    signal.addEventListener("abort", stopOpening, { once: true });
    starting.add(launch.child);
    const target = await launch.ready;
    joined = target.joined;
    const endpoint = target.url.href;
    // Older, already-running tx hosts may still serve just the companion page.
    const probe = await fetch(endpoint, { redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(10000), signal]) });
    await probe.body?.cancel();
    if (!probe.ok)
      throw new Error("This session cannot serve the desktop editor. Save your work and restart the session using this version of Tomix.");
    signal.throwIfAborted();
    if (quitting) {
      stopOpening();
      return;
    }
    editorUrls.set(win.webContents, endpoint);
    await win.loadURL(endpoint);
    signal.throwIfAborted();
    if (!win.isVisible() && !win.isMinimized()) win.show();
    if (typeof model === "string") {
      try { recents.remember(model); }
      catch { console.warn("Could not remember the local model."); }
    }
  } catch (error) {
    stopOpening();
    if (!quitting && !signal.aborted) {
      editorUrls.delete(win.webContents);
      await showWelcome({ win, error: error.message });
    }
  } finally {
    signal.removeEventListener("abort", stopOpening);
    if (launch) starting.delete(launch.child);
    closeIfIdle();
  }
}

async function chooseModel(win, selected) {
  if (connecting.has(win)) return;
  connecting.add(win);
  try {
    const location = selected ?? await chooseLocalPath(win);
    if (location && !quitting && !win.isDestroyed()) await openModel(win, location);
  } catch (error) {
    if (!quitting && !win.isDestroyed()) await showWelcome({ win, error: error.message });
  } finally {
    connecting.delete(win);
  }
}

function fromWelcome(event) {
  const frame = event.senderFrame;
  return frame && frame === event.sender.mainFrame && frame.url === welcomeUrl &&
    windowSignals.has(BrowserWindow.fromWebContents(event.sender));
}

function targetName(value, label) {
  if (typeof value !== "string" || !value.trim() || /^\s*-|[\x00-\x1f]/.test(value))
    throw new Error(`Enter a valid ${label}.`);
  return value.trim();
}

function cancelBrowse(contents) {
  browseRequests.get(contents)?.abort();
  browseRequests.delete(contents);
}

async function browseCatalog(contents, action, fields) {
  cancelBrowse(contents);
  const request = new AbortController();
  browseRequests.set(contents, request);
  try {
    let args;
    if (action === "workspaces") {
      args = ["connect", "--remote", "--list"];
    } else if (action === "models") {
      args = ["connect", "--list", "--names-only"];
      if (fields?.workspaceId) args.push("--workspace-id", targetName(fields.workspaceId, "workspace ID"));
      args.push("--", targetName(fields?.server, "workspace name or XMLA server"));
    } else {
      return { error: "Unknown catalog request." };
    }
    const resources = app.isPackaged ? process.resourcesPath : undefined;
    return { data: await cliData(args, resources, request.signal) };
  } catch (error) {
    return { error: error.message };
  } finally {
    if (browseRequests.get(contents) === request) browseRequests.delete(contents);
  }
}

async function connect(win, action, fields) {
  const signal = windowSignals.get(win);
  const resources = app.isPackaged ? process.resourcesPath : undefined;
  const run = args => cliData(args, resources, signal);
  if (action === "desktop-open") {
    const endpoint = fields?.endpoint;
    if (process.platform !== "win32" || typeof endpoint !== "string" ||
        !/^localhost:[1-9]\d{0,4}$/.test(endpoint) || Number(endpoint.slice(10)) > 65535)
      throw new Error("Choose a local Power BI Desktop session.");
    const database = fields.database == null ? null : targetName(fields.database, "session database");
    return openModel(win, { server: endpoint, database });
  }
  if (action === "login" || action === "switch-account") {
    const args = ["auth", "login"];
    if (action === "switch-account") args.push("--select-account");
    if (fields?.server?.trim()) args.push("--server", targetName(fields.server, "workspace name or XMLA server"));
    await run(args);
    return;
  }
  const server = targetName(fields?.server, "workspace name or XMLA server");
  if (action !== "remote") throw new Error("Unknown connection action.");
  const database = targetName(fields.database, "semantic model name");
  if (!fields.workspace) return openModel(win, { server, database });

  const choice = await dialog.showSaveDialog(win, {
    title: "Choose a new local workspace folder", buttonLabel: "Create workspace",
    nameFieldLabel: "New folder name", properties: ["createDirectory"],
  });
  if (choice.canceled) return;
  // lstat also detects a dangling symlink. Never pass --overwrite to the exporter.
  try {
    await lstat(choice.filePath);
    throw new Error("That path already exists. Choose a new folder name for the local workspace.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await run(["connect", server, database, "--workspace", choice.filePath, "--workspace-format", "tmdl"]);
  return openModel(win, choice.filePath);
}

async function saveEditorFile(event, name, text, csv = false) {
  if (!fromEditor(event) || typeof text !== "string" || typeof name !== "string")
    throw new Error("Open a query in the editor first.");
  const filename = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "Query";
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    title: csv ? "Export results" : "Save query as",
    defaultPath: filename + (csv ? ".csv" : ".dax"),
    filters: [{ name: csv ? "CSV file" : "DAX query", extensions: [csv ? "csv" : "dax"] }],
  });
  if (canceled || !filePath || !fromEditor(event)) return false;
  if (csv && path.extname(filePath).toLowerCase() !== ".csv") throw new Error("Choose a .csv filename.");
  const temporary = path.join(path.dirname(filePath), ".tomix-query-" + randomUUID() + ".tmp");
  try {
    await writeFile(temporary, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(temporary, filePath);
    return true;
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

app.on("before-quit", () => {
  quitting = true;
});
app.on("will-quit", () => {
  for (const child of starting) child.kill();
});
app.on("window-all-closed", closeIfIdle);

app.whenReady().then(async () => {
  initializeAppearance();
  initializePanelLayout();
  recents = recentModels(app.getPath("userData"));
  if (process.platform === "darwin" && !app.isPackaged) app.dock.setIcon(icon);
  app.on("activate", () => {
    if (!BrowserWindow.getAllWindows().length && !starting.size) showWelcome();
  });
  ipcMain.handle("tomix:recent", (event, action, value) => {
    if (!fromWelcome(event)) throw new Error("Open the start screen first.");
    if (action === "open") {
      const location = recents.find(value);
      if (!location) throw new Error("This model is no longer in the recent list.");
      return chooseModel(BrowserWindow.fromWebContents(event.sender), location);
    }
    if (action === "remove") recents.remove(value);
    if (action === "clear") recents.clear();
    if (action === "enabled" && typeof value === "boolean") recents.setEnabled(value);
    return recents.list();
  });
  ipcMain.handle("tomix:drop-model", (event, location) => {
    if (!fromWelcome(event) || typeof location !== "string" || !path.isAbsolute(location))
      throw new Error("Drop one local model file or folder.");
    return chooseModel(BrowserWindow.fromWebContents(event.sender), location);
  });
  ipcMain.handle("tomix:open-model", event => {
    if (fromWelcome(event)) return chooseModel(BrowserWindow.fromWebContents(event.sender));
  });
  ipcMain.handle("tomix:copy-query", (event, text) => {
    if (!fromEditor(event) || typeof text !== "string") throw new Error("Open a query in the editor first.");
    clipboard.writeText(text);
  });
  ipcMain.handle("tomix:open-chooser", event => {
    if (fromEditor(event)) return showWelcome({ panel: "home" });
  });
  ipcMain.on("tomix:close-model", event => {
    if (fromEditor(event)) closeModel(BrowserWindow.fromWebContents(event.sender));
  });
  ipcMain.handle("tomix:save-query-as", (event, name, text) => saveEditorFile(event, name, text));
  ipcMain.handle("tomix:export-results", (event, text) => saveEditorFile(event, "Query results", text, true));
  ipcMain.handle("tomix:open-query", async event => {
    if (!fromEditor(event)) throw new Error("Open a model first.");
    const choice = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: "Open DAX query", properties: ["openFile"], filters: [{ name: "DAX query", extensions: ["dax"] }],
    });
    const file = choice.filePaths[0];
    if (choice.canceled || !file || !fromEditor(event)) return null;
    const info = await lstat(file);
    if (!info.isFile() || path.extname(file).toLowerCase() !== ".dax") throw new Error("Choose a .dax file.");
    if (info.size > 8 * 1024 * 1024) throw new Error("Choose a query smaller than 8 MB.");
    const input = await readFile(file);
    const encoding = input[0] === 255 && input[1] === 254 ? "utf-16le"
      : input[0] === 254 && input[1] === 255 ? "utf-16be" : "utf-8";
    const text = new TextDecoder(encoding, { fatal: true }).decode(input);
    return { name: path.basename(file, path.extname(file)), text };
  });
  ipcMain.handle("tomix:catalog", (event, action, fields) => fromEditor(event)
    ? browseCatalog(event.sender, action, fields) : { error: "Open the model editor first." });
  ipcMain.on("tomix:cancel-catalog", event => { if (fromEditor(event)) cancelBrowse(event.sender); });
  ipcMain.handle("tomix:connection", async (event, action, fields) => {
    if (!fromWelcome(event)) return { error: "Open the connection window first." };
    const win = BrowserWindow.fromWebContents(event.sender);
    if (action === "auth-status" || action === "desktop-sessions") {
      if (action === "desktop-sessions" && process.platform !== "win32") return { data: { supported: false, instances: [] } };
      // These reads run independently of browsing and opening models.
      const signal = windowSignals.get(win);
      const deadline = action === "auth-status" ? AbortSignal.timeout(30_000) : undefined;
      try {
        const resources = app.isPackaged ? process.resourcesPath : undefined;
        if (action === "auth-status") {
          const { authenticated, expired, requiresInteraction, account, tenantId, method } =
            await cliData(["auth", "status"], resources, AbortSignal.any([signal, deadline]));
          return { data: { authenticated, expired, requiresInteraction, account, tenantId, method } };
        }
        const { instances } = await cliData(["connect", "--local", "--list"], resources, signal);
        return { data: { supported: true, instances } };
      } catch (error) {
        return { error: deadline?.aborted ? "Checking the Microsoft account timed out." : error.message };
      }
    }
    // Discovery is read-only. Editing the endpoint or leaving the picker can cancel a slow lookup.
    if (action === "cancel-browse") { cancelBrowse(event.sender); return {}; }
    if (connecting.has(win)) return { error: "Another connection request is in progress." };
    if (action === "workspaces" || action === "models") return browseCatalog(event.sender, action, fields);
    cancelBrowse(event.sender);
    connecting.add(win);
    try { return { data: await connect(win, action, fields) }; }
    catch (error) { return { error: error.message }; }
    finally { connecting.delete(win); }
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { label: "File", submenu: [
      { label: "Open Model…", accelerator: "CmdOrCtrl+O", click: (_item, win) => {
        if (win?.webContents.getURL() === welcomeUrl) win.webContents.send("tomix:choose-local");
        else showWelcome({ panel: "home" });
      } },
      { label: "Connect to a Model…", click: () => showWelcome({ panel: "connections" }) },
      { type: "separator" },
      { id: "close-model", label: "Close Model", accelerator: "CmdOrCtrl+W", click: (_item, win) => {
        if (win && editorUrls.has(win.webContents)) closeModel(win);
        else win?.close();
      } },
    ] },
    { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    { role: "help", submenu: [
      { id: "shortcut-help", label: "Keyboard Shortcuts", enabled: false, click: (_item, win) => {
        if (win && editorUrls.has(win.webContents)) win.webContents.send("tomix:keyboard-shortcuts");
      } },
      { label: "Show Third-Party Notices", click: () => shell.showItemInFolder(
        path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "../.."), "THIRD-PARTY-NOTICES.md")) },
    ] },
  ]));
  app.on("browser-window-focus", (_event, win) => updateCloseMenu(win));
  // Electron launchers can insert Chromium switches before the application path.
  // Only arguments following the actual application are model arguments.
  const application = app.getAppPath();
  let entry = process.argv.findIndex((arg, index) => index > 0 && !arg.startsWith("-") &&
    [application, path.join(application, "main.cjs")].includes(path.resolve(arg)));
  if (entry < 0 && process.defaultApp) entry = process.argv.findIndex((arg, index) => index > 0 && !arg.startsWith("-"));
  const args = process.argv.slice(process.defaultApp ? Math.max(entry + 1, 1) : 1);
  try {
    const model = startupModel(args, process.env.INIT_CWD || process.cwd());
    if (model) await openModel(createWindow(), model);
    else await showWelcome();
  } catch (error) {
    await showWelcome({ error: error.message });
  }
});
