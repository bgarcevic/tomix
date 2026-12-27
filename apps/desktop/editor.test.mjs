import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import electron from 'electron';
import { _electron } from 'playwright-core';
import modelPaths from './model-path.cjs';

test('desktop startup opens a named remote model, a local path, or the welcome window', () => {
  const cwd = import.meta.dirname;
  assert.equal(modelPaths.startupModel(['--no-sandbox'], cwd), undefined);
  assert.equal(modelPaths.startupModel(['--disable-gpu', './sample.bim'], cwd), resolve(cwd, 'sample.bim'));
  const remote = { server: 'sandbox bkg', database: 'Revenue Opportunities' };
  assert.deepEqual(modelPaths.startupModel(['--server', remote.server, '--database=' + remote.database], cwd), remote);
  assert.throws(() => modelPaths.startupModel(['--server', remote.server], cwd));
  assert.throws(() => modelPaths.startupModel(['./file.bim', '--server', 'a', '--database', 'b'], cwd));
});

test('a TMDL file opens its whole model and retains an existing workspace primary alias', async () => {
  const parent = resolve(import.meta.dirname, '../../samples/AdventureWorks Sales.SemanticModel');
  const definition = join(parent, 'definition');
  const top = join(definition, 'model.tmdl');
  const nested = join(definition, 'tables', 'Sales.tmdl');
  assert.equal(await modelPaths.localEntry(top, () => undefined), definition);
  assert.equal(await modelPaths.localEntry(nested, () => ({ model: parent, workspace: 'powerbi://mirror' })), parent);
  assert.equal(await modelPaths.localEntry(parent, () => ({ server: 'powerbi://source', workspace: definition })), definition);
});

// Finder is native. On Windows and Linux the file-and-folder picker is an Electron window.
async function pickLocal(app, welcome, path, { opensModel = false } = {}) {
  const tile = welcome.getByRole('button', { name: /Local model/i });
  let choose;
  if (process.platform === 'darwin') {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async (...args) => {
        const options = args.at(-1);
        if (!['openFile', 'openDirectory'].every(p => options.properties.includes(p)) ||
            !options.filters.some(f => f.extensions.includes('bim') && f.extensions.includes('pbip')))
          throw new Error('Expected one picker supporting model files and directories.');
        return { canceled: !path, filePaths: path ? [path] : [] };
      };
    }, path);
    choose = tile;
  } else {
    const opening = app.waitForEvent('window');
    await tile.click();
    const picker = await opening;
    if (path) await picker.getByLabel('Location', { exact: true }).fill(path);
    choose = picker.getByRole('button', { name: path ? 'Open' : 'Cancel', exact: true });
  }
  await choose.click();
  if (opensModel) {
    await welcome.waitForURL(url => url.protocol === 'http:' && url.pathname.startsWith('/desktop/'));
    return welcome;
  }
}

test('opening Tomix without a model leaves a usable workspace after cancellation or an invalid selection', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'tomix-startup-test-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: electron, args: [import.meta.dirname, `--user-data-dir=${join(temp, 'profile')}`],
      env: { ...process.env, TOMIX_CONFIG_DIR: join(temp, 'config'), TOMIX_NO_UPDATE_CHECK: '1' },
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.getByText('No model open').waitFor();
    assert.equal(await page.locator('.options > button:visible').count(), 2);
    await page.getByRole('button', { name: /Live connection/i }).click();
    await page.getByText('Local Power BI Desktop session', { exact: true }).waitFor();
    assert.ok(await page.getByLabel('Workspace or server').isVisible());
    assert.ok(await page.getByLabel('Semantic model').isVisible());
    await page.getByLabel('Workspace or server').fill('Development');
    await page.getByLabel('Semantic model').fill('Sales');
    await page.getByLabel('Use a local workspace copy').check();
    await app.evaluate(({ dialog }, folder) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: folder });
    }, temp);
    await page.getByRole('button', { name: 'Choose folder and connect…' }).click();
    await page.getByText('That path already exists.', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Back' }).click();
    const open = page.getByRole('button', { name: /Local model/i });
    await pickLocal(app, page, null);
    await page.getByText('No model open').waitFor();
    assert.ok(await open.isEnabled());
    await pickLocal(app, page, temp);
    await page.getByRole('alert').waitFor();
    assert.match(await page.getByRole('alert').innerText(), /model/i);
    assert.ok(await open.isEnabled());
    const fragment = join(temp, 'OneTable.tmdl');
    await cp(resolve(import.meta.dirname, '../../samples/deploy-qa/tables/Sales.tmdl'), fragment);
    await pickLocal(app, page, fragment);
    await page.getByText('This TMDL file is outside a model definition.', { exact: false }).waitFor();
  } finally {
    await app?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

// A real desktop window and a private copy of the model. The .NET host can outlive
// the window when editing, so terminate only a host registered for this disposable copy.
async function openSample(t, sample, { startAtWelcome = false } = {}) {
  const desktop = import.meta.dirname;
  const temp = await mkdtemp(join(tmpdir(), 'tomix-desktop-test-'));
  const ownedModels = new Set();
  const env = { ...process.env, TOMIX_CONFIG_DIR: join(temp, 'config'), TOMIX_NO_UPDATE_CHECK: '1' };
  let app;
  t.after(async () => {
    try {
      // Discard drafts on the disposable model even when a test assertion failed mid-edit.
      if (app) {
        await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
        await app.close();
      }
    } finally {
      const live = join(env.TOMIX_CONFIG_DIR, 'live');
      for (const name of await readdir(live).catch(() => [])) {
        const entry = JSON.parse(await readFile(join(live, name), 'utf8'));
        if (ownedModels.has(entry.model)) {
          try { process.kill(entry.pid); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
      }
      await rm(temp, { recursive: true, force: true });
    }
  });
  async function copySample(name) {
    const location = join(temp, name);
    await cp(resolve(desktop, '../../samples', name), location, { recursive: true });
    ownedModels.add(location);
    return location;
  }
  const model = await copySample(sample);
  async function launch(withModel) {
    app = await _electron.launch({
      executablePath: electron, args: [desktop, ...(withModel ? [model] : []), `--user-data-dir=${join(temp, 'profile')}`], env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    return page;
  }
  const page = await launch(!startAtWelcome);
  return {
    page, model, env, desktop, app, copySample,
    async restart({ withModel = false } = {}) {
      await app.close();
      return launch(withModel);
    },
  };
}

async function replaceEditorText(page, editor, text) {
  await editor.locator('.monaco-editor').click();
  await page.keyboard.press('ControlOrMeta+A');
  // Paste the fixture verbatim. Typing text would invoke Monaco's quote and bracket pairing.
  await page.evaluate(value => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

test('opening and closing models reuses each chooser window and preserves other editors', { timeout: 45000 }, async t => {
  const { page: first, app, copySample } = await openSample(t, 'qa-fixture');
  const nextModel = await copySample('basic-tmdl.bim');
  const description = first.getByLabel('Description', { exact: true });
  await description.fill('Keep this draft when opening another model');
  async function fileMenu(page, action) {
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: action }).click();
  }
  const choosing = app.waitForEvent('window');
  await fileMenu(first, /Open model/i);
  const chooser = await choosing;
  const nativeState = page => app.browserWindow(page).then(async handle => {
    try { return await handle.evaluate(win => ({ id: win.id, bounds: win.getBounds() })); }
    finally { await handle.dispose(); }
  });
  const chooserWindow = await nativeState(chooser);
  const second = await pickLocal(app, chooser, nextModel, { opensModel: true });
  await second.getByRole('button', { name: /^Customers\b/ }).first().waitFor();
  assert.deepEqual(await nativeState(second), chooserWindow);
  assert.equal(app.windows().length, 2);
  assert.equal(await second.evaluate(() => typeof window.tomixWorkspace), 'undefined');
  assert.equal(await description.inputValue(), 'Keep this draft when opening another model');

  const firstWindow = await nativeState(first);
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 0; });
  await fileMenu(first, /Close model/i);
  assert.equal(await description.inputValue(), 'Keep this draft when opening another model');
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await fileMenu(first, /Close model/i);
  await first.getByRole('button', { name: /Live connection/i }).waitFor();
  assert.deepEqual(await nativeState(first), firstWindow);
  assert.equal(await first.evaluate(() => typeof window.tomixModels), 'undefined');
  assert.equal(second.isClosed(), false);
  assert.equal(app.windows().length, 2);
});

test('agent query results arrive while editing and keep the query draft and earlier runs', { timeout: 45000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const subscribed = Promise.withResolvers();
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'initialize') subscribed.resolve({ socket, params: request.params });
      host.send(raw);
    });
  });
  await page.reload();
  const { socket, params } = await subscribed.promise;
  assert.equal(params.capabilities?.queryResults, true);
  const queries = page.getByRole('button', { name: /^Queries/ });
  await queries.click();
  await replaceEditorText(page, page, 'EVALUATE ROW("My draft", 42)');
  await page.getByRole('button', { name: 'Model editor', exact: true }).click();
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Pending edit during agent run');
  // The host's query broadcast is exercised with a mirror in SharedSessionTests.
  function publish(client, value) {
    socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'query.completed', params: {
      client, query: `EVALUATE ROW("Agent result", ${value})`,
      result: { server: 'localhost:53001', database: 'Sales mirror', columns: [{ name: '[Agent result]' }],
        rows: [[value]], rowCount: 1, durationMs: 16, truncated: false },
    } }));
  }
  publish('codex-1', 17);
  await page.getByLabel('New query results').waitFor();
  assert.equal(await description.inputValue(), 'Pending edit during agent run');
  await queries.click();
  await page.getByRole('cell', { name: '17', exact: true }).waitFor();
  await page.getByText('Run by codex-1', { exact: true }).waitFor();
  await page.locator('.monaco-editor .view-lines').filter({ hasText: /My\s+draft/ }).waitFor();
  await page.getByText('Executed query', { exact: true }).click();
  await page.getByText('EVALUATE ROW("Agent result", 17)', { exact: true }).waitFor();
  publish('another-agent-1', 23);
  await page.getByRole('cell', { name: '23', exact: true }).waitFor();
  await page.getByLabel('Recent query results').selectOption({ value: '1' });
  await page.getByRole('cell', { name: '17', exact: true }).waitFor();
  await page.getByText('Executed query', { exact: true }).click();
  await page.getByRole('button', { name: 'Open in new tab' }).click();
  await page.locator('.query-editor-pane .view-lines').filter({ hasText: /Agent\s+result.*17/ }).waitFor();
  await page.getByRole('tab', { name: 'Query 1', exact: true }).click();
  await page.locator('.query-editor-pane .view-lines').filter({ hasText: /My\s+draft/ }).waitFor();
  await page.getByRole('cell', { name: '17', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Query history' }).click();
  const quick = page.getByRole('dialog', { name: 'Quick access' });
  await quick.getByRole('combobox').fill('another-agent-1');
  assert.equal(await quick.getByRole('option').count(), 1);
  await quick.getByRole('combobox').press('Enter');
  await page.getByRole('tab', { name: 'History 2' }).waitFor();
  await page.getByRole('cell', { name: '23', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Query 1', exact: true }).click();
  await page.getByRole('cell', { name: '17', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Model editor', exact: true }).click();
  await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
});

test('query tabs retain independent editors and results, with query and model shortcuts', { timeout: 60000 }, async t => {
  const { page, model, app } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'localhost:53001', database: 'Retail planning' };
  const queries = [];
  const saves = [];
  const first = Promise.withResolvers();
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statusRequests = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      const reply = data => socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data, version: 0 } }));
      if (request.method === 'query.run') {
        queries.push(request.params);
        const run = queries.length;
        const rows = run === 1 ? Array.from({ length: 100 }, (_, i) => [101 + i]) : [[202]];
        const finish = () => reply({ ...target, columns: [{ name: run === 1 ? '[Value]' : '[Orders]' }], rows,
          durationMs: 16, rowCount: rows.length, truncated: false });
        if (run === 1) first.resolve(finish);
        else finish();
      } else if (request.method === 'session.save') {
        saves.push(request.params);
        reply({ sync: { status: 'succeeded', target: target.database } });
      } else {
        if (request.method === 'session.status') statusRequests.add(request.id);
        host.send(raw);
      }
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statusRequests.delete(message.id)) {
        Object.assign(message.result.data, { workspace: target, dataTarget: target });
        socket.send(JSON.stringify(message));
      } else socket.send(raw);
    });
  });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const results = page.getByRole('region', { name: 'Query results' });
  const metric = 'EVALUATE GENERATESERIES(101, 200)';
  const second = 'EVALUATE ROW("Orders", 202)';
  await button('Queries').click();
  await tab('Query 1').waitFor();
  await replaceEditorText(page, page, metric);
  await page.keyboard.press('ControlOrMeta+Enter');
  const finish = await first.promise;
  assert.equal(queries[0].query, metric);
  assert.deepEqual(queries[0].expectedWorkspace, target);
  await button('New query').click();
  await tab('Query 2').waitFor();
  await replaceEditorText(page, page, second);
  finish();
  await tab('Query 1').click();
  await results.getByRole('cell', { name: '101', exact: true }).waitFor();
  const toolbar = page.getByRole('toolbar', { name: 'Query actions' });
  const connection = page.getByRole('group', { name: 'Query connection' });
  assert.ok(await connection.isVisible(), 'The current query connection must be visible above the editor');
  const destination = await connection.innerText();
  assert.ok(destination.includes(target.server) && destination.includes(target.database), destination);
  const editor = await page.locator('.monaco-editor:visible').boundingBox();
  const header = [toolbar, connection];
  const before = await Promise.all(header.map(item => item.boundingBox()));
  for (const box of before) {
    assert.ok(box.y >= 0 && box.y + box.height <= editor.y + 1, 'Actions and connection must sit above Monaco');
  }
  const last = results.getByRole('cell', { name: '200', exact: true });
  const rowBefore = await last.boundingBox();
  await last.scrollIntoViewIfNeeded();
  assert.ok((await last.boundingBox()).y < rowBefore.y, 'The fixture must scroll to reach its last result');
  for (const [index, item] of header.entries()) {
    assert.ok(Math.abs((await item.boundingBox()).y - before[index].y) <= 1, 'Scrolling results must keep the query header in place');
  }
  await tab('Query 2').click();
  assert.equal(await results.getByRole('cell', { name: '101', exact: true }).count(), 0);
  await page.locator('.monaco-editor:visible').click();
  await page.keyboard.press('ControlOrMeta+Z');
  await page.waitForFunction(() => document.querySelector('.query-editor-pane .view-lines')?.textContent.trim() === '');
  await button('Model editor').click();
  await button('Queries').click();
  await page.locator('.monaco-editor:visible').click();
  await page.keyboard.press('ControlOrMeta+Y');
  await page.waitForFunction(() => document.querySelector('.query-editor-pane .view-lines')?.textContent.includes('202'));
  await page.keyboard.press('ControlOrMeta+Enter');
  await results.getByRole('cell', { name: '202', exact: true }).waitFor();
  assert.deepEqual(queries.map(q => q.query), [metric, second]);
  // A query editor can sync an already-configured mirror without replacing its query.
  await page.keyboard.press('ControlOrMeta+s');
  await page.getByText('Saved and synced to Retail planning', { exact: true }).waitFor();
  assert.deepEqual(saves, [{ expectedWorkspace: target }]);

  const path = join(model, 'orders.dax');
  await app.evaluate(({ dialog, clipboard }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    // Exercise the trusted preload and main process without changing the user's clipboard.
    clipboard.writeText = text => { globalThis.copiedQueryText = text; };
  }, path);
  await button('Copy query').click();
  await page.getByText('Query copied.', { exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.copiedQueryText), second);
  await button('Save query as…').click();
  await page.getByText('Query saved.', { exact: true }).waitFor();
  assert.equal(await readFile(path, 'utf8'), second);
  await button('Close Query 2').click();
  await tab('Query 2').waitFor({ state: 'hidden' });
  await results.getByRole('cell', { name: '101', exact: true }).waitFor();
});

test('model shortcuts undo and redo a session step and save a pending edit', { timeout: 30000 }, async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  await page.getByRole('button', { name: 'Sales', exact: true }).click();
  await page.getByRole('heading', { name: 'Table data', exact: true }).waitFor();
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Round trip through session history');
  await page.getByRole('button', { name: 'Apply edits' }).click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Review & save' }).click();
  await page.keyboard.press('ControlOrMeta+Z');
  await page.getByText('Undid last step', { exact: true }).waitFor();
  await page.keyboard.press('ControlOrMeta+Y');
  await page.getByText('Redid last step', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Model editor', exact: true }).click();
  await description.fill('Saved from the keyboard');
  await page.keyboard.press('Control+s');
  await page.getByText('Model saved', { exact: true }).waitFor();
  assert.match(await readFile(join(model, 'tables', 'Sales.tmdl'), 'utf8'), /Saved from the keyboard/);
});

async function openModelMenu(page) {
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  return page.getByRole('menu', { name: 'Model', exact: true });
}

test('model properties open from the explorer and Model menu and save dropdown edits', { timeout: 45000 }, async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  await page.locator('.explorer').getByRole('button', { name: 'Properties', exact: true }).click();
  const heading = page.getByRole('heading', { name: 'Properties', exact: true, level: 1 });
  await heading.waitFor();
  const level = page.getByRole('combobox', { name: 'Compatibility level', exact: true });
  assert.equal(await level.inputValue(), '1601');
  await page.getByRole('button', { name: 'Queries', exact: true }).click();
  await heading.waitFor({ state: 'hidden' });
  await chooseModelAction(page, 'Properties');
  await heading.waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Default mode', exact: true }).inputValue(), 'Import');
  assert.equal(await page.getByRole('combobox', { name: 'Default data view', exact: true }).inputValue(), 'Full');
  assert.equal(await page.getByLabel('Culture', { exact: true }).inputValue(), 'en-US');
  await page.getByText('Read-only properties', { exact: true }).click();
  assert.equal(await page.locator('dt').filter({ hasText: /^Compatibility mode$/ }).locator('+ dd').textContent(), 'PowerBI');
  assert.ok(await page.locator('dt').filter({ hasText: /^Database ID$/ }).locator('+ dd').textContent());
  await level.selectOption('1604');
  await page.getByRole('button', { name: 'Apply edits' }).click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  const database = join(model, 'database.tmdl');
  assert.match(await readFile(database, 'utf8'), /compatibilityLevel: 1601/);
  await page.getByRole('button', { name: 'Undo last session edit' }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Compatibility level"]')?.value === '1601');
  await level.selectOption('1604');
  await page.keyboard.press('Control+s');
  await page.getByText('Model saved', { exact: true }).waitFor();
  assert.match(await readFile(database, 'utf8'), /compatibilityLevel: 1604/);
});

test('model properties keep the saved value available when the host advertises fewer choices', { timeout: 30000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      const data = message.result?.data;
      if (data?.type === 'Model' && data.writableProperties) {
        data.propertyChoices = { ...data.propertyChoices, defaultMode: ['DirectQuery'] };
        socket.send(JSON.stringify(message));
      } else socket.send(raw);
    });
  });
  await page.reload();
  await chooseModelAction(page, 'Properties');
  const mode = page.getByRole('combobox', { name: 'Default mode', exact: true });
  assert.equal(await mode.inputValue(), 'Import');
  assert.deepEqual((await mode.locator('option').allTextContents()).sort(), ['DirectQuery', 'Import']);
  await mode.selectOption('DirectQuery');
  const apply = page.getByRole('button', { name: 'Apply edits' });
  assert.ok(await apply.isEnabled());
  await mode.selectOption('Import');
  await apply.waitFor({ state: 'hidden' });
});

async function chooseModelAction(page, name) {
  const menu = await openModelMenu(page);
  await menu.getByRole('menuitem', { name, exact: true }).click();
}

async function assertModelActionEnabled(page, name, enabled) {
  const menu = await openModelMenu(page);
  const item = menu.getByRole('menuitem', { name, exact: true });
  await item.waitFor();
  assert.equal(await item.isEnabled(), enabled, name);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
}

test('table menus target the invoked row and a local model can deploy without a refresh target', { timeout: 30000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const customer = page.getByRole('button', { name: 'Customer', exact: true });
  const sales = page.getByRole('button', { name: 'Sales', exact: true });
  await customer.click();
  await page.getByRole('heading', { name: 'Table data', exact: true }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Preview rows', exact: true }).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Refresh table…', exact: true }).isDisabled());
  await assertModelActionEnabled(page, 'Refresh model…', false);
  await assertModelActionEnabled(page, 'Deploy…', true);

  await sales.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Actions for Sales', exact: true });
  await menu.waitFor();
  assert.ok(await menu.getByRole('menuitem', { name: 'Preview data' }).isDisabled());
  assert.ok(await menu.getByRole('menuitem', { name: 'Refresh table' }).isDisabled());
  assert.ok(await menu.getByRole('menuitem', { name: 'New measure' }).isEnabled());
  const keyboardItems = await menu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await sales.evaluate(el => document.activeElement === el));

  await sales.hover();
  await page.getByRole('button', { name: 'Actions for Sales', exact: true }).click();
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), keyboardItems);
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: 'Search objects' }).fill('Sales');
  const searchHit = page.getByRole('button', { name: /^Sales\s*Sales$/ });
  await searchHit.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'New measure' }).click();
  const create = page.getByRole('dialog', { name: 'New measure' });
  assert.equal(await create.getByLabel('Table').locator('option:checked').innerText(), 'Sales');
  await create.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('heading', { name: 'Customer', exact: true }).waitFor();
});

for (const mode of ['primary', 'mirror']) {
  test(`preview a table and confirm table or whole-model refresh on the ${mode} server`, { timeout: 45000 }, async t => {
    const { page } = await openSample(t, 'qa-fixture');
    await page.getByLabel('Description', { exact: true }).waitFor();
    const target = { server: 'localhost:53001', database: `Fixture ${mode}` };
    let activeTarget = target;
    const queries = [];
    const refreshes = [];
    const refreshing = Promise.withResolvers();
    const modelRefreshes = [];
    const modelRefreshing = Promise.withResolvers();
    const failingRefresh = Promise.withResolvers();
    const quietRefresh = Promise.withResolvers();
    const cancellations = [];
    let activeRefreshId;
    let heldRefresh;
    let saves = 0;
    let modelRefreshSupported = true;
    let progressSupported = true;
    let cancellationSupported = true;
    // The local host supplies its real model, object IDs and editable properties. Intercept
    // data operations and saves so the connection fixture never reaches a real server.
    await page.routeWebSocket(url => url.pathname === '/ws', socket => {
      const host = socket.connectToServer();
      const statusRequests = new Set();
      socket.onMessage(raw => {
        const request = JSON.parse(String(raw));
        const reply = data => socket.send(JSON.stringify({
          jsonrpc: '2.0', id: request.id, result: { data, diagnostics: [], version: 0 },
        }));
        if (request.method === 'data.refresh' || request.method === 'model.refresh') {
          activeRefreshId = request.id;
          if (heldRefresh) {
            if (progressSupported) socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/progress', params: {
              token: request.params.progressToken, message: 'Reading rows',
              refresh: { table: 'Sales', rowsRead: 32, phase: 'read', completed: false },
            } }));
            heldRefresh.resolve({
              confirmCancellation: () => socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id,
                error: { code: -32800, message: 'The request was cancelled.' } })),
              disconnect: () => socket.close({ code: 1001, reason: 'Connection lost' }),
            });
            return;
          }
        }
        if (request.method === '$/cancelRequest') {
          cancellations.push(request);
          return;
        }
        if (request.method === 'query.run') {
          queries.push(request.params);
          const customer = request.params.query.includes("'Customer'");
          reply({ ...target, columns: [{ name: customer ? 'Customer[CustomerName]' : 'Sales[Amount]' }],
            rows: [[customer ? 'Ada' : 125]], rowCount: 1, truncated: false });
        } else if (request.method === 'data.refresh') {
          refreshes.push(request.params);
          if (mode === 'mirror' && refreshes.length === 2) {
            socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: {
              code: -32000, message: 'The refresh destination has changed.', data: { code: 'TOMIX_CONFIRMATION_REQUIRED' },
            } }));
            return;
          }
          socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/progress', params: {
            token: request.params.progressToken, message: 'Reading rows', refresh: {
              table: 'Sales', rowsRead: 25, phase: 'read', completed: false,
            },
          } }));
          refreshing.resolve(() => reply({ ...target, refreshType: 'full', durationMs: 42, tables: [
            { table: 'Sales', rows: 80, queryMs: 10, readMs: 20, processMs: 3, totalMs: 30 },
          ] }));
        } else if (request.method === 'model.refresh') {
          modelRefreshes.push(request.params);
          if (!progressSupported) {
            quietRefresh.resolve(() => reply({ ...target, refreshType: 'full', tables: [], durationMs: 12500 }));
          } else if (mode === 'mirror' && modelRefreshes.length === 2) {
            socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/progress', params: {
              token: request.params.progressToken, message: 'Reading rows', refresh: {
                table: 'Sales', rowsRead: 18, phase: 'read', completed: false,
              },
            } }));
            failingRefresh.resolve(() => socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: {
              code: -32000, message: 'Model processing failed.', data: { code: 'TOMIX_REFRESH_FAILED' },
            } })));
          } else {
            modelRefreshing.resolve({
              progress(refresh, token = request.params.progressToken) {
                socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/progress', params: {
                  token, message: refresh.phase, refresh,
                } }));
              },
              finish: () => reply({ ...target, refreshType: 'full', durationMs: 63000, tables: [
                { table: 'Web sales', rows: 1500, queryMs: 4000, readMs: 6000, processMs: 300, totalMs: 10000,
                  partitions: [
                    { partition: 'FY2025', rows: 1400, queryMs: 3000, readMs: 5000, totalMs: 8000 },
                    { partition: 'FY2026', rows: 100, queryMs: 1000, readMs: 1000, totalMs: 2000 },
                  ] },
                { table: 'Store sales', rows: 0, queryMs: 0, readMs: 0, processMs: 0, totalMs: 0 },
              ], totals: { rows: 1500, queryMs: 4000, readMs: 6000, processMs: 300, totalMs: 10000 },
              phases: [{ phase: 'relationships', count: 7, durationMs: 900 }] }),
            });
          }
        } else if (request.method === 'session.save') {
          saves++;
          reply({ saved: true });
        } else {
          if (request.method === 'session.status') statusRequests.add(request.id);
          host.send(raw);
        }
      });
      host.onMessage(raw => {
        const message = JSON.parse(String(raw));
        if (statusRequests.delete(message.id)) {
          const state = message.result.data;
          state.dataTarget = activeTarget;
          state.unsavedTables = ['Events'];
          if (mode === 'mirror') state.workspace = activeTarget;
          else Object.assign(state, { model: activeTarget.server, source: activeTarget.server, database: activeTarget.database, canReload: false });
        }
        const methods = message.result?.capabilities?.methods;
        if (!progressSupported && message.result?.capabilities?.notifications) {
          const caps = message.result.capabilities;
          caps.notifications = caps.notifications.filter(name => name !== '$/progress');
        }
        if (methods && !methods.includes('data.refresh')) methods.push('data.refresh');
        if (methods) {
          if (cancellationSupported) message.result.capabilities.refreshCancellation = true;
          else delete message.result.capabilities.refreshCancellation;
          const index = methods.indexOf('model.refresh');
          if (modelRefreshSupported && index < 0) methods.push('model.refresh');
          if (!modelRefreshSupported && index >= 0) methods.splice(index, 1);
        }
        socket.send(JSON.stringify(message));
      });
    });

    await page.reload();
    const button = name => page.getByRole('button', { name, exact: true });
    const modelDialog = page.getByRole('dialog', { name: 'Refresh model data?' });
    await chooseModelAction(page, 'Refresh model…');
    await modelDialog.waitFor();
    const review = await modelDialog.innerText();
    assert.match(review, /all tables/i);
    for (const reviewed of ['Database', mode === 'mirror' ? 'Mirror server' : 'Primary server', target.server, target.database])
      assert.ok(review.includes(reviewed));
    await modelDialog.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(modelRefreshes.length, 0);
    const eventsTable = page.getByTestId('explorer').getByRole('button', { name: 'Events', exact: true });
    await eventsTable.click();
    const refreshTable = button('Refresh table…');
    assert.ok(await refreshTable.isDisabled());
    assert.match(await refreshTable.getAttribute('title'), mode === 'mirror' ? /Save and sync/ : /Save this table/);
    await eventsTable.click({ button: 'right' });
    const actions = page.getByRole('menu', { name: 'Actions for Events', exact: true });
    assert.ok(await actions.getByRole('menuitem', { name: 'Refresh table' }).isDisabled());
    await page.keyboard.press('Escape');
    await button('Sales').click();
    await page.getByRole('heading', { name: 'Table data', exact: true }).waitFor();
    assert.equal(queries.length, 0);
    const description = page.getByLabel('Description', { exact: true });
    await description.fill('Unapplied table description');
    const customer = button('Customer');
    await customer.click({ button: 'right' });
    const customerActions = page.getByRole('menu', { name: 'Actions for Customer', exact: true });
    // A draft on Sales should survive working on a different table.
    await customerActions.getByRole('menuitem', { name: 'New measure' }).click();
    const create = page.getByRole('dialog', { name: 'New measure' });
    assert.equal(await create.getByLabel('Table').locator('option:checked').innerText(), 'Customer');
    await create.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await description.inputValue(), 'Unapplied table description');
    await customer.click({ button: 'right' });
    await customerActions.getByRole('menuitem', { name: 'Preview data' }).click();
    const preview = page.getByRole('dialog', { name: 'Preview data · Customer', exact: true });
    await preview.getByRole('cell', { name: 'Ada', exact: true }).waitFor();
    assert.equal(queries.length, 1);
    assert.match(queries[0].query, /EVALUATE\s+SAMPLE\s*\(\s*100,\s*'Customer'/i);
    await preview.getByRole('button', { name: 'Close', exact: true }).click();
    assert.equal(await description.inputValue(), 'Unapplied table description');
    await button('Preview rows').click();
    await page.getByRole('cell', { name: '125', exact: true }).waitFor();
    assert.equal(queries.length, 2);
    assert.match(queries[1].query, /EVALUATE\s+SAMPLE\s*\(\s*100,\s*'Sales'/i);
    for (const query of queries) {
      assert.equal(query.maxRows, 100);
      assert.deepEqual(query.expectedWorkspace, mode === 'mirror' ? target : null);
    }

    const dialog = page.getByRole('dialog', { name: 'Refresh table data?' });
    await customer.hover();
    await button('Actions for Customer').click();
    await customerActions.getByRole('menuitem', { name: 'Refresh table' }).click();
    await dialog.waitFor();
    for (const reviewed of ['Customer', target.server, target.database])
      assert.ok((await dialog.innerText()).includes(reviewed));
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(refreshes.length, 0);
    await button('Refresh table…').click();
    await dialog.getByRole('button', { name: 'Refresh table', exact: true }).click();
    const finish = await refreshing.promise;
    assert.equal(refreshes.length, 1);
    const { progressToken: tableToken, expectedTableId, ...tableParams } = refreshes[0];
    assert.match(expectedTableId, /^o[a-z0-9]+$/);
    assert.deepEqual(tableParams, { table: 'Sales', expectedTarget: target });
    assert.equal(typeof tableToken, 'number');
    const log = page.getByRole('region', { name: 'Refresh log' });
    const stats = log.getByRole('table', { name: 'Refresh statistics' });
    const rowFor = name => stats.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
    const elapsed = log.getByRole('timer', { name: 'Refresh elapsed time' });
    const history = log.getByRole('combobox', { name: 'Refresh history' });
    const cancelRefresh = log.getByRole('button', { name: 'Cancel refresh', exact: true });
    await rowFor('Sales').getByRole('cell', { name: '25', exact: true }).waitFor();
    const statusIcon = log.getByRole('status').locator('svg');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const rotationChanged = await statusIcon.evaluate(async icon => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      const start = getComputedStyle(icon).transform;
      await frame();
      return getComputedStyle(icon).transform !== start;
    });
    assert.ok(rotationChanged, 'The running refresh icon should rotate between frames');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await statusIcon.evaluate(icon => icon.getAnimations().length), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.ok(await button('Refresh table…').isDisabled());
    await assertModelActionEnabled(page, 'Refresh model…', false);
    await log.getByRole('button', { name: 'Hide refresh log' }).click();
    await log.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /Refresh log.*Running/ }).waitFor();
    finish();
    await button('Refresh log').click();
    await log.getByRole('status').filter({ hasText: 'Completed' }).waitFor();
    assert.equal(await statusIcon.evaluate(icon => icon.getAnimations().length), 0);
    await rowFor('Sales').getByRole('cell', { name: '80', exact: true }).waitFor();
    await elapsed.filter({ hasText: '42 ms' }).waitFor();
    const salesRun = await history.inputValue();
    if (mode === 'mirror') {
      await button('Refresh table…').click();
      await dialog.getByRole('button', { name: 'Refresh table', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'The refresh destination has changed.' }).waitFor();
      assert.equal(refreshes.length, 2);
    }
    assert.equal(await description.inputValue(), 'Unapplied table description');
    await page.clock.install();
    await chooseModelAction(page, 'Refresh model…');
    await modelDialog.getByRole('button', { name: 'Refresh model', exact: true }).click();
    const pending = await modelRefreshing.promise;
    assert.equal(modelRefreshes.length, 1);
    const { progressToken, ...reviewed } = modelRefreshes[0];
    assert.deepEqual(reviewed, { expectedTarget: target });
    assert.equal(typeof progressToken, 'number');
    await log.getByRole('status').filter({ hasText: 'Running' }).waitFor();
    await log.getByText(mode === 'mirror' ? 'Workspace mirror' : 'Primary server', { exact: true }).waitFor();
    await log.getByText(target.server, { exact: true }).waitFor();
    await log.getByText('Waiting for table activity from the server…', { exact: true }).waitFor();
    await page.clock.fastForward(12000);
    await elapsed.filter({ hasText: /12s/ }).waitFor();
    pending.progress({ table: 'Stale request', phase: 'read', completed: false }, -1);
    pending.progress({ table: 'Web sales', partition: 'FY2026', rowsRead: 1200, phase: 'read', completed: false });
    pending.progress({ table: 'Store sales', phase: 'query', completed: false });
    const sales = rowFor('Web sales');
    await sales.getByText('FY2026', { exact: true }).waitFor();
    assert.match(await sales.innerText(), /Reading rows/);
    await rowFor('Store sales').getByRole('cell', { name: 'Querying source' }).waitFor();
    assert.ok(await statusIcon.evaluate(icon => icon.getAnimations().some(animation => animation.playState === 'running')),
      'The refresh animation should keep running as elapsed time and table progress update');
    assert.equal(await stats.getByText('Stale request').count(), 0);
    pending.progress({ table: 'Web sales', phase: 'done', completed: true });
    await sales.getByRole('cell', { name: 'Finished', exact: true }).waitFor();
    pending.progress({ phase: 'commit', completed: true });
    await rowFor('Store sales').getByRole('cell', { name: 'Finished', exact: true }).waitFor();
    await assertModelActionEnabled(page, 'Refresh model…', false);
    assert.ok(await button('Refresh table…').isDisabled());
    const modelRun = await history.inputValue();
    await history.selectOption(salesRun);
    assert.ok(await cancelRefresh.isHidden(), 'A finished run in history cannot cancel the current refresh');
    await history.selectOption(modelRun);
    await cancelRefresh.click();
    await log.getByRole('status').filter({ hasText: 'Canceling' }).waitFor();
    assert.ok(await cancelRefresh.isDisabled());
    await assertModelActionEnabled(page, 'Refresh model…', false);
    assert.deepEqual(cancellations, [{ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: activeRefreshId } }]);
    // The server committed just before cancellation reached it.
    pending.finish();
    await log.getByRole('status').filter({ hasText: 'Completed' }).waitFor();
    assert.ok(await cancelRefresh.isHidden());
    await elapsed.filter({ hasText: '1m 03s' }).waitFor();
    assert.deepEqual(await sales.getByRole('cell').allTextContents(), ['Finished', await page.evaluate(() => (1500).toLocaleString()), '4s', '6s', '300 ms', '10s', '150']);
    assert.equal(await rowFor('Store sales').getByRole('cell').nth(1).textContent(), '—');
    await rowFor('FY2025').getByRole('cell', { name: await page.evaluate(() => (1400).toLocaleString()), exact: true }).waitFor();
    await rowFor('Reported total').getByRole('cell', { name: '10s', exact: true }).waitFor();
    await log.getByText('Processing phases (1)', { exact: true }).click();
    await log.getByRole('table', { name: 'Processing phases' }).getByRole('row', { name: 'Relationships 7 900 ms' }).waitFor();
    await log.getByText('Activity log', { exact: true }).click();
    await log.getByRole('list', { name: 'Refresh events' }).getByText('Web sales · FY2026 · Reading rows', { exact: false }).waitFor();
    pending.progress({ table: 'Late table', phase: 'read', completed: false });
    assert.equal(await log.getByText('Late table').count(), 0);
    await history.selectOption(salesRun);
    await rowFor('Sales').getByRole('cell', { name: '80', exact: true }).waitFor();
    await chooseModelAction(page, 'Refresh model…');
    if (mode === 'mirror') {
      await modelDialog.getByRole('button', { name: 'Refresh model', exact: true }).click();
      const fail = await failingRefresh.promise;
      await cancelRefresh.click();
      await log.getByRole('status').filter({ hasText: 'Canceling' }).waitFor();
      fail();
      await log.getByRole('status').filter({ hasText: 'Failed' }).waitFor();
      await page.getByRole('alert').filter({ hasText: 'Model processing failed.' }).waitFor();
      await rowFor('Sales').getByRole('cell', { name: '18', exact: true }).waitFor();
      await rowFor('Sales').getByRole('cell', { name: 'Reading rows', exact: true }).waitFor();
      assert.equal(modelRefreshes.length, 2);
      await assertModelActionEnabled(page, 'Refresh model…', true);
    } else {
      await modelDialog.getByRole('button', { name: 'Cancel' }).click();
    }
    assert.equal(refreshes.length, mode === 'mirror' ? 2 : 1);
    assert.equal(queries.length, 2);
    assert.equal(saves, 0);
    assert.equal(await description.inputValue(), 'Unapplied table description');
    await button('Discard draft').click();
    await page.getByText('No pending changes', { exact: true }).waitFor();
    // Keep the original request in flight until the server confirms the cancellation.
    heldRefresh = Promise.withResolvers();
    if (mode === 'mirror') {
      await chooseModelAction(page, 'Refresh model…');
      await modelDialog.getByRole('button', { name: 'Refresh model', exact: true }).click();
    } else {
      await button('Refresh table…').click();
      await dialog.getByRole('button', { name: 'Refresh table', exact: true }).click();
    }
    const { confirmCancellation } = await heldRefresh.promise;
    await cancelRefresh.click();
    await log.getByRole('status').filter({ hasText: 'Canceling' }).waitFor();
    assert.ok(await button('Refresh table…').isDisabled());
    await log.getByRole('button', { name: 'Hide refresh log' }).click();
    await page.getByRole('button', { name: /Refresh log.*Canceling/ }).click();
    assert.ok(await cancelRefresh.isDisabled());
    assert.deepEqual(cancellations.at(-1), { jsonrpc: '2.0', method: '$/cancelRequest', params: { id: activeRefreshId } });
    assert.equal(cancellations.length, mode === 'mirror' ? 3 : 2);
    confirmCancellation();
    await log.getByRole('status').filter({ hasText: 'Canceled' }).waitFor();
    assert.ok(await cancelRefresh.isHidden());
    assert.ok(await button('Refresh table…').isEnabled());
    assert.equal(await log.getByRole('alert').count(), 0);
    await rowFor('Sales').getByRole('cell', { name: '32', exact: true }).waitFor();
    const canceledHistory = await history.locator('option:checked').innerText();
    assert.ok(canceledHistory.includes(mode === 'mirror' ? 'Whole model' : 'Sales'));
    assert.match(canceledHistory, /Canceled/);
    heldRefresh = undefined;
    if (mode === 'mirror') {
      await chooseModelAction(page, 'Refresh model…');
      await modelDialog.waitFor();
      activeTarget = { ...target, database: 'A different mirror with a long semantic model name for regional analytics and planning' };
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(() => {
        const dialog = document.querySelector('dialog[open]');
        return !dialog || [...dialog.querySelectorAll('button')].some(b => b.textContent === 'Refresh model' && b.disabled);
      });
      assert.equal(modelRefreshes.length, 2);
      if (await modelDialog.isVisible()) await modelDialog.getByRole('button', { name: 'Cancel' }).click();
      for (const width of [800, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        await assertModelActionEnabled(page, 'Refresh model…', true);
        assert.ok(await page.locator('.topbar').evaluate(el => el.scrollWidth <= el.clientWidth),
          `The toolbar must fit a ${width}px window with a long mirror name`);
      }
    }
    if (mode === 'primary') {
      progressSupported = false;
      cancellationSupported = false;
      await page.reload();
      await chooseModelAction(page, 'Refresh model…');
      await modelDialog.getByRole('button', { name: 'Refresh model', exact: true }).click();
      const finish = await quietRefresh.promise;
      assert.deepEqual(modelRefreshes.at(-1), { expectedTarget: target });
      await log.getByText('Waiting for table activity from the server…', { exact: true }).waitFor();
      assert.ok(await cancelRefresh.isHidden(), 'A host without refresh cancellation cannot offer it');
      await page.clock.fastForward(12000);
      await elapsed.filter({ hasText: /12s/ }).waitFor();
      finish();
      await log.getByRole('status').filter({ hasText: 'Completed' }).waitFor();
      await log.getByText('No table statistics reported.').waitFor();
    }
    modelRefreshSupported = false;
    cancellationSupported = true;
    await page.reload();
    await button('Sales').click();
    assert.ok(await button('Refresh table…').isEnabled());
    await assertModelActionEnabled(page, 'Refresh model…', false);
    if (mode === 'primary') {
      heldRefresh = Promise.withResolvers();
      await button('Refresh table…').click();
      await dialog.getByRole('button', { name: 'Refresh table', exact: true }).click();
      const { disconnect } = await heldRefresh.promise;
      await cancelRefresh.click();
      await log.getByRole('status').filter({ hasText: 'Canceling' }).waitFor();
      await disconnect();
      await log.getByRole('status').filter({ hasText: 'Outcome unknown' }).waitFor();
      assert.ok(await cancelRefresh.isHidden());
    }
  });
}

test('DAX and M suggestions, inline syntax errors and draft formatting work offline', { timeout: 60000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const status = page.locator('.formula-tools [role="status"]');
  const suggestion = text => page.locator('.suggest-widget.visible .monaco-list-row').filter({ hasText: text }).first();
  await button('Queries').click();
  await replaceEditorText(page, page, 'EVAL');
  await page.keyboard.press('Control+Space');
  await suggestion('EVALUATE').waitFor();
  await page.keyboard.press('Escape');
  await replaceEditorText(page, page, "EVALUATE ROW(\"value\", SUM('Sales'[Am");
  await page.keyboard.press('Control+Space');
  await suggestion('Amount').waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.monaco-editor .view-lines').innerText.includes('[Amount]'));
  await replaceEditorText(page, page, 'EVALUATE ROW("value",');
  await status.filter({ hasText: /Line 1, column/ }).waitFor();
  await replaceEditorText(page, page, 'evaluate row("value",1)');
  await button('Format document').click();
  await page.waitForFunction(() => document.querySelector('.monaco-editor .view-lines').innerText.includes('EVALUATE'));
  await page.keyboard.press('ControlOrMeta+Z');
  await page.waitForFunction(() => document.querySelector('.monaco-editor .view-lines').innerText.includes('evaluate'));
  await button('Model editor').click();
  await page.getByRole('button', { name: /^Shared expressions\s*3$/ }).click();
  await button('QaVersion').click();
  await page.getByLabel('Power Query M expression', { exact: true }).waitFor();
  await replaceEditorText(page, page, 'Table.SelectR');
  await page.keyboard.press('Control+Space');
  await suggestion('Table.SelectRows').waitFor();
  await page.keyboard.press('Escape');
  await replaceEditorText(page, page, 'let x = 1, in x');
  await status.filter({ hasText: /Line 1, column/ }).waitFor();
  await replaceEditorText(page, page, 'let x=1 in x');
  await button('Format document').click();
  await page.waitForFunction(() => document.querySelectorAll('.monaco-editor .view-lines .view-line').length > 1);
  await button('Discard draft').click();
  await page.getByText('No pending changes', { exact: true }).waitFor();
});

test('typing in DAX and M pairs delimiters, wraps selections and accepts completions', { timeout: 60000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const line = page.locator('.monaco-editor .view-line');
  async function expectLine(text) {
    try {
      await line.filter({ hasText: new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }).waitFor();
    } catch {
      assert.equal(await line.innerText(), text);
    }
  }

  async function checkPairs(functionName, quote) {
    await replaceEditorText(page, page, functionName);
    await page.keyboard.type('(');
    await expectLine(functionName + '()');
    await page.keyboard.type('1)+2');
    await expectLine(functionName + '(1)+2');

    await page.keyboard.type('(');
    await page.keyboard.press('Backspace');
    await expectLine(functionName + '(1)+2');

    await replaceEditorText(page, page, 'Sales');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(quote);
    await expectLine(quote + 'Sales' + quote);

    await replaceEditorText(page, page, '//note');
    await page.keyboard.type('(');
    await expectLine('//note(');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('"value');
    await expectLine('"value"');
    await page.keyboard.type('(');
    await expectLine('"value("');

    await replaceEditorText(page, page, '1+2');
    await page.keyboard.press('ControlOrMeta+/');
    await line.filter({ hasText: /^\/\/\s*1\+2$/ }).waitFor();
    await page.keyboard.press('ControlOrMeta+/');
    await expectLine('1+2');
  }

  await button('Queries').click();
  await checkPairs('SUM', "'");
  await replaceEditorText(page, page, 'Sales');
  await page.keyboard.type('[');
  await expectLine('Sales[]');
  await page.keyboard.type('Am');
  await page.keyboard.press('Control+Space');
  await page.locator('.suggest-widget.visible .monaco-list-row').filter({ hasText: 'Amount' }).first().waitFor();
  await page.keyboard.press('Enter');
  await expectLine('Sales[Amount]');

  await button('Model editor').click();
  await page.getByRole('button', { name: /^Shared expressions\s*3$/ }).click();
  await button('QaVersion').click();
  await page.getByLabel('Power Query M expression', { exact: true }).waitFor();
  await checkPairs('Text.Length', '"');
  await replaceEditorText(page, page, 'Table.SelectRow');
  await page.keyboard.press('Control+Space');
  await page.locator('.suggest-widget.visible .monaco-list-row').filter({ hasText: 'Table.SelectRows' }).first().waitFor();
  await page.keyboard.press('Tab');
  await expectLine('Table.SelectRows');
  await button('Discard draft').click();
});

test('live connection reads the current CLI sign-in and recognizes an expired account', { timeout: 30000 }, async t => {
  const { page, env } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const live = page.getByRole('button', { name: /Live connection/i });
  const button = name => page.getByRole('button', { name, exact: true });
  await live.click();
  await page.getByText('Signed out', { exact: true }).waitFor();
  assert.ok(await button('Sign in with Microsoft').isEnabled());
  assert.ok(await button('Switch account').isHidden());

  // Managed identity status reads the real CLI sidecar without using any token or opening a keychain.
  const auth = join(env.TOMIX_CONFIG_DIR, 'auth');
  await mkdir(auth, { recursive: true });
  const account = 'fixture-managed-identity';
  async function setExpiry(offsetMs) {
    await writeFile(join(auth, 'auth-state.json'), JSON.stringify({
      Method: 'ManagedIdentity', Username: account, ExpiresOn: new Date(Date.now() + offsetMs).toISOString(),
    }));
  }
  await button('Back').click();
  await setExpiry(3600000);
  await live.click();
  await page.getByText('Signed in as ' + account, { exact: true }).waitFor();
  assert.ok(await button('Switch account').isEnabled());
  assert.ok(await button('Sign in with Microsoft').isHidden());

  await button('Back').click();
  await setExpiry(-3600000);
  await live.click();
  await page.getByText(new RegExp('expired.*' + account, 'i')).waitFor();
  assert.ok(await button('Sign in again').isEnabled());
  assert.ok(await button('Switch account').isEnabled());
});

test('live connection keeps the existing account on cancellation and shows the chosen account after switching', { timeout: 30000 }, async t => {
  const { page, app } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const server = 'Sandbox';
  const initial = 'first@example.test';
  const replacement = 'second@example.test';
  await app.evaluate(({ ipcMain }, { initial, replacement, server }) => {
    let account = initial;
    let attempts = 0;
    ipcMain.removeHandler('tomix:connection');
    ipcMain.handle('tomix:connection', (_event, action, fields) => {
      if (action === 'auth-status') return { data: { authenticated: true, expired: false, account, method: 'Interactive' } };
      if (action === 'desktop-sessions') return { data: { supported: false, instances: [] } };
      if (action === 'models' && fields?.server === server) return { data: { server, models: [{ name: 'Private forecast' }] } };
      if (action === 'switch-account' && fields?.server === server) {
        if (++attempts === 1) return { error: 'Account selection canceled.' };
        account = replacement;
        return { data: null };
      }
      return { error: 'Unexpected account or connection request.' };
    });
  }, { initial, replacement, server });
  await page.getByRole('button', { name: /Live connection/i }).click();
  const signedInAs = account => page.getByText('Signed in as ' + account, { exact: true });
  const switchAccount = page.getByRole('button', { name: 'Switch account', exact: true });
  await signedInAs(initial).waitFor();
  const endpoint = page.getByLabel('Workspace or server', { exact: true });
  const database = page.getByLabel('Semantic model', { exact: true });
  await endpoint.fill(server);
  await page.getByRole('button', { name: 'Browse models', exact: true }).click();
  await page.getByRole('button', { name: 'Private forecast', exact: true }).click();
  await switchAccount.click();
  await page.getByRole('alert').filter({ hasText: 'Account selection canceled.' }).waitFor();
  await signedInAs(initial).waitFor();
  assert.equal(await database.inputValue(), 'Private forecast');
  await switchAccount.click();
  await signedInAs(replacement).waitFor();
  assert.equal(await endpoint.inputValue(), server);
  assert.equal(await database.inputValue(), '', 'The previous account’s catalog selection is cleared');
  assert.ok(await signedInAs(initial).isHidden());
  assert.ok(await switchAccount.isEnabled());
  assert.ok(await page.getByRole('button', { name: 'Sign in with Microsoft', exact: true }).isHidden());
});

test('live connection retries an unavailable status and lets a known account reauthenticate', { timeout: 30000 }, async t => {
  const { page, app } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const account = 'reauth@example.test';
  await app.evaluate(({ ipcMain }, account) => {
    let available = false;
    let requiresInteraction = true;
    ipcMain.removeHandler('tomix:connection');
    ipcMain.handle('tomix:connection', (_event, action) => {
      if (action === 'desktop-sessions') return { data: { supported: false, instances: [] } };
      if (action === 'auth-status') {
        if (!available) { available = true; return { error: 'Temporary authentication status error.' }; }
        return { data: { authenticated: !requiresInteraction, expired: false, requiresInteraction, account, method: 'Interactive' } };
      }
      if (action === 'login') { requiresInteraction = false; return { data: null }; }
      return { error: 'Unexpected account or connection request.' };
    });
  }, account);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: /Live connection/i }).click();
  await button('Retry').waitFor();
  assert.ok(await page.getByText('Signed out', { exact: true }).isHidden());
  await button('Retry').click();
  await button('Sign in again').waitFor();
  assert.ok(await page.getByText(account, { exact: false }).isVisible());
  assert.ok(await button('Switch account').isEnabled());
  await button('Sign in again').click();
  await page.getByText('Signed in as ' + account, { exact: true }).waitFor();
});

test('both connection screens browse a workspace or a typed server before selecting a model', { timeout: 60000 }, async t => {
  const { page: welcome, model, app } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const workspaces = [
    { id: '32fcaf39-3f1e-4e8d-a278-fece59c2ece3', name: 'Planning', server: 'powerbi://api.powerbi.com/v1.0/myorg/Planning' },
    { id: '58f7ae4b-ac57-43f3-a78b-54b3e9442b3c', name: 'Accounting', server: 'powerbi://api.powerbi.com/v1.0/myorg/Accounting%20-%2058f7ae4b-ac57-43f3-a78b-54b3e9442b3c' },
    { id: '25efd833-ee2d-4caf-b704-a0455eff7fd4', name: 'Accounting', server: 'powerbi://api.powerbi.com/v1.0/myorg/Accounting%20-%2025efd833-ee2d-4caf-b704-a0455eff7fd4' },
  ];
  const typed = 'localhost:53001';
  const listings = [
    { server: workspaces[0].server, workspaceId: workspaces[0].id, models: [{ name: 'Annual budget' }, { name: 'Quarterly forecast' }] },
    { server: typed, models: [{ name: 'Development sales' }, { name: 'Development costs' }] },
  ];
  const instances = [
    { endpoint: 'localhost:50801', reportName: 'Retail report', database: 'catalog-1' },
    { endpoint: 'localhost:50802', reportName: 'Forecast report', database: null },
  ];
  // Substitute just the discovery replies. Opening the local model still uses the real .NET host.
  await app.evaluate(({ ipcMain }, { workspaces, listings, instances }) => {
    ipcMain.removeHandler('tomix:connection');
    ipcMain.handle('tomix:connection', (_event, action, fields) => {
      if (action === 'auth-status') return { data: { authenticated: false, expired: false, account: null, method: 'None' } };
      if (action === 'cancel-browse') return { data: null };
      if (action === 'desktop-sessions') return { data: { supported: true, instances } };
      if (action === 'desktop-open') {
        const instance = instances.find(item => item.endpoint === fields.endpoint && item.database === (fields.database ?? null));
        return { error: instance ? `Test session selected: ${instance.reportName}` : 'Unexpected Power BI Desktop target.' };
      }
      if (action === 'workspaces') return { data: { workspaces, hiddenCount: 0 } };
      if (action === 'models') {
        const found = listings.find(entry => entry.server === fields.server && entry.workspaceId === fields.workspaceId);
        if (found) return { data: found };
      }
      return { error: 'Unexpected discovery request or target.' };
    });
  }, { workspaces, listings, instances });

  const slowServer = 'localhost:53002';
  const started = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  await app.context().routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    let slowRequestId;
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      let data;
      if (request.method === 'workspace.list') data = { workspaces, hiddenCount: 0 };
      else if (request.method === 'workspace.models') {
        const { server, workspaceId } = request.params;
        if (server === slowServer) {
          slowRequestId = request.id;
          started.resolve();
          return;
        }
        data = listings.find(entry => entry.server === server && entry.workspaceId === workspaceId);
      } else if (request.method === '$/cancelRequest' && request.params.id === slowRequestId) {
        canceled.resolve();
        return;
      } else {
        host.send(raw);
        return;
      }
      const response = data
        ? { result: { data, diagnostics: [], version: 0 } }
        : { error: { code: -32602, message: 'Unexpected discovery target.' } };
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }));
    });
  });

  async function pickFromBothSources(page, serverLabel, modelLabel) {
    const button = name => page.getByRole('button', { name, exact: true });
    const server = page.getByLabel(serverLabel, { exact: true });
    const database = page.getByLabel(modelLabel, { exact: true });
    await button('Browse workspaces').click();
    const filter = page.getByLabel('Filter workspaces');
    await filter.fill(workspaces[2].id);
    await page.getByRole('button', { name: new RegExp('Accounting.*' + workspaces[2].id, 's') }).waitFor();
    await filter.fill('plan');
    assert.equal(await page.getByRole('button', { name: /Accounting/ }).count(), 0);
    await button('Planning').click();
    await page.getByLabel('Filter models').fill('forecast');
    await button('Quarterly forecast').click();
    assert.equal(await server.inputValue(), workspaces[0].server);
    assert.equal(await database.inputValue(), 'Quarterly forecast');
    await server.fill(typed);
    assert.equal(await database.inputValue(), '');
    await button('Browse models').click();
    await button('Development sales').click();
    assert.equal(await database.inputValue(), 'Development sales');
  }

  await welcome.getByRole('button', { name: /Live connection/i }).click();
  const sessions = welcome.locator('#desktop-session');
  for (const instance of instances) {
    const option = sessions.locator('option').filter({ hasText: instance.reportName });
    await sessions.selectOption(await option.getAttribute('value'));
    await welcome.getByRole('button', { name: 'Open session', exact: true }).click();
    await welcome.getByText(`Test session selected: ${instance.reportName}`, { exact: true }).waitFor();
  }
  await pickFromBothSources(welcome, 'Workspace or server', 'Semantic model');
  await welcome.getByRole('button', { name: 'Back' }).click();
  const editor = await pickLocal(app, welcome, model, { opensModel: true });
  editor.setDefaultTimeout(10000);
  await editor.getByRole('button', { name: 'Workspace mode', exact: true }).click();
  await pickFromBothSources(editor, 'Workspace or XMLA server', 'Mirror database');
  const modal = editor.getByRole('dialog', { name: 'Workspace mode' });
  assert.ok(await modal.getByRole('button', { name: 'Enable and deploy' }).isEnabled());
  await modal.getByLabel('Workspace or XMLA server').fill(slowServer);
  await modal.getByRole('button', { name: 'Browse models' }).click();
  await started.promise;
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await canceled.promise;
});

test('one-off deploy previews the selected destination and writes only on confirmation', { timeout: 45000 }, async t => {
  const { page, model } = await openSample(t, 'basic-tmdl.bim');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const workspace = { id: '00000000-0000-0000-0000-000000000001', name: 'Release testing', server: 'localhost:53002' };
  const target = { server: workspace.server, database: 'Published' };
  const writes = [];
  const discarded = Promise.withResolvers();
  let previews = 0;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      const send = response => socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }));
      const result = data => send({ result: { data, diagnostics: [], version: 0 } });
      if (request.method === 'workspace.list') {
        result({ workspaces: [workspace], hiddenCount: 0 });
      } else if (request.method === 'workspace.models') {
        result({ server: workspace.server, workspaceId: workspace.id, models: [{ name: target.database }] });
      } else if (request.method === 'deploy.preview') {
        previews++;
        const { server, database } = request.params;
        if (previews === 1) send({ error: { code: -32000, message: 'Fixture could not read the destination.' } });
        else result({ server, database, status: 'preview', previewId: 'review-' + previews,
          diff: { hasChanges: true, summary: { added: 1, removed: 0, modified: 0 },
            changes: [{ action: 'added', objectType: 'Measure', path: 'Sales/Revenue' }] } });
      } else if (request.method === 'deploy.discard') {
        discarded.resolve(request.params.previewId);
        result({ discarded: true });
      } else if (['deploy.apply', 'workspace.configure', 'workspace.deploy', 'session.save'].includes(request.method)) {
        writes.push(request);
        result({ ...target, status: 'deployed', durationMs: 42 });
      } else host.send(raw);
    });
  });
  await page.reload();
  const draft = page.getByLabel('Description', { exact: true });
  await draft.fill('Keep this draft open');
  const dialog = page.getByRole('dialog', { name: 'Deploy model', exact: true });
  const button = name => dialog.getByRole('button', { name, exact: true });
  await chooseModelAction(page, 'Deploy…');
  assert.ok((await dialog.innerText()).includes(model));
  await button('Browse workspaces').click();
  await button(workspace.name).click();
  await button(target.database).click();
  await button('Preview deployment').click();
  await dialog.getByRole('alert').filter({ hasText: 'Fixture could not read the destination.' }).waitFor();
  assert.equal(writes.length, 0);
  await button('Preview deployment').click();
  await dialog.getByText('Sales/Revenue', { exact: false }).waitFor();
  assert.ok((await dialog.innerText()).includes(target.server));
  assert.ok((await dialog.innerText()).includes(target.database));
  await button('Cancel').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await discarded.promise, 'review-2');
  assert.equal(writes.length, 0);

  await chooseModelAction(page, 'Deploy…');
  await dialog.getByLabel('Workspace or XMLA server', { exact: true }).fill(target.server);
  await dialog.getByLabel('Destination database', { exact: true }).fill(target.database);
  await button('Preview deployment').click();
  await button('Deploy').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(writes.map(r => [r.method, r.params.server, r.params.database, r.params.previewId]),
    [['deploy.apply', target.server, target.database, 'review-3']]);
  assert.equal(await draft.inputValue(), 'Keep this draft open');
  assert.ok(await page.getByRole('button', { name: 'Workspace mode', exact: true }).isEnabled());
});

test('one-off parameter selection is reviewed and applies only to the current deployment', { timeout: 45000 }, async t => {
  const { page, model } = await openSample(t, 'deploy-qa');
  await page.getByRole('button', { name: 'Workspace mode', exact: true }).waitFor();
  const expressions = join(model, 'expressions.tmdl');
  const before = await readFile(expressions, 'utf8');
  const target = { server: 'localhost:53002', database: 'Sandbox' };
  const previews = [];
  const writes = [];
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    socket.onMessage(raw => {
      const { id, method, params } = JSON.parse(String(raw));
      const reply = data => socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: { data, diagnostics: [], version: 0 } }));
      if (method === 'deploy.preview') {
        previews.push(params);
        reply({ ...target, previewId: 'review-' + previews.length, createsDatabase: true,
          parameterOverrides: params.parameterOverrides });
      } else if (['deploy.apply', 'workspace.configure', 'workspace.deploy', 'session.save'].includes(method)) {
        writes.push({ method, params });
        reply({ ...target, status: 'created' });
      } else host.send(raw);
    });
  });
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Deploy model', exact: true });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const section = dialog.getByText('Parameter overrides', { exact: true });
  const environment = dialog.getByRole('checkbox', { name: 'Override Environment', exact: true });
  const warehouse = dialog.getByRole('checkbox', { name: 'Override WarehouseName', exact: true });
  const value = dialog.getByRole('textbox', { name: 'Deployment value for Environment' });
  async function openParameters() {
    await chooseModelAction(page, 'Deploy…');
    await dialog.getByLabel('Workspace or XMLA server', { exact: true }).fill(target.server);
    await dialog.getByLabel('Destination database', { exact: true }).fill(target.database);
    await section.click();
    await environment.waitFor();
  }
  await openParameters();
  assert.equal(await environment.isChecked(), false);
  assert.ok(await dialog.getByText('"development"', { exact: true }).isVisible());
  await environment.check();
  await value.fill('sandbox-test');
  await warehouse.check();
  await dialog.getByRole('textbox', { name: 'Deployment value for WarehouseName' }).fill('unused');
  await warehouse.uncheck();
  await button('Preview deployment').click();
  const review = dialog.getByRole('region', { name: 'Deployment parameter overrides' });
  await review.getByText('sandbox-test', { exact: true }).waitFor();
  assert.equal(await review.getByText('WarehouseName', { exact: true }).count(), 0);
  assert.deepEqual(previews[0].parameterOverrides, { Environment: 'sandbox-test' });
  assert.equal(writes.length, 0);
  await button('Back').click();
  if (!await environment.isVisible()) await section.click();
  assert.ok(await environment.isChecked());
  assert.equal(await value.inputValue(), 'sandbox-test');
  await button('Preview deployment').click();
  await button('Deploy').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(writes.map(r => [r.method, r.params.server, r.params.database, r.params.previewId, r.params.parameterOverrides]),
    [['deploy.apply', target.server, target.database, 'review-2', undefined]]);
  await openParameters();
  assert.equal(await environment.isChecked(), false);
  await button('Cancel').click();
  assert.equal(await readFile(expressions, 'utf8'), before);
});

test('workspace confirmation deploys the saved primary and Deploy can repeat it without saving drafts', { timeout: 45000 }, async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'localhost:53001', database: 'Retail mirror' };
  const submissions = [];
  let mirror, reply, fail;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const states = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (['workspace.configure', 'workspace.deploy'].includes(request.method)) {
        submissions.push(request);
        const send = response => socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }));
        reply = data => send({ result: { data, diagnostics: [], version: 0 } });
        fail = () => send({ error: { code: -32000, message: 'Fixture XMLA write failed.' } });
        socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/progress', params: {
          token: request.params.progressToken, stage: 'deploying', message: 'Deploying the saved primary to the workspace mirror…',
        } }));
      } else {
        if (request.method === 'session.status') states.add(request.id);
        host.send(raw);
      }
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (states.delete(message.id) && mirror) {
        Object.assign(message.result.data, { workspace: mirror, dataTarget: mirror });
        socket.send(JSON.stringify(message));
      } else socket.send(raw);
    });
  });
  await page.reload();
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Still editing while the saved primary deploys');
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Workspace mode').click();
  const setup = page.getByRole('dialog', { name: 'Workspace mode' });
  await setup.getByLabel('Workspace or XMLA server').fill(target.server);
  await setup.getByLabel('Mirror database', { exact: true }).fill(target.database);
  assert.ok((await setup.innerText()).includes(model));
  assert.equal(submissions.length, 0);
  await page.clock.install();
  await setup.getByRole('button', { name: 'Enable and deploy' }).click();
  const progress = page.getByRole('status').filter({ hasText: 'Deploying the saved primary' });
  await progress.waitFor();
  const { progressToken, ...setupParams } = submissions[0].params;
  assert.equal(typeof progressToken, 'number');
  assert.deepEqual(setupParams, { enabled: true, ...target, deploy: true, overwrite: true, expectedWorkspace: null });
  await page.clock.fastForward(110000);
  assert.ok(await progress.isVisible(), 'Remote deployment may outlast the connection-check deadline');
  mirror = target;
  reply({ enabled: true, deployed: true, workspace: mirror });
  await setup.waitFor({ state: 'hidden' });
  await chooseModelAction(page, 'Deploy…');
  const review = page.getByRole('dialog', { name: 'Deploy to workspace mirror?' });
  assert.ok((await review.innerText()).includes(target.server));
  assert.ok((await review.innerText()).includes(target.database));
  assert.ok((await review.innerText()).includes(model));
  await review.getByRole('button', { name: /Choose another destination/ }).click();
  const otherDestination = page.getByRole('dialog', { name: 'Deploy model', exact: true });
  await otherDestination.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(submissions.length, 1);
  assert.equal(await page.locator('.topbar').getByRole('button', { name: /^(Deploy|Refresh model)…$/ }).count(), 0);
  await chooseModelAction(page, 'Deploy…');
  await review.getByRole('button', { name: 'Deploy', exact: true }).click();
  await progress.waitFor();
  assert.deepEqual(submissions[1].params.expectedWorkspace, target);
  fail();
  await review.getByRole('alert').filter({ hasText: 'Fixture XMLA write failed.' }).waitFor();
  await review.getByRole('button', { name: 'Deploy', exact: true }).click();
  await progress.waitFor();
  reply({ ...target, status: 'updated', warning: 'Fixture post-deploy check could not read the model.' });
  await review.waitFor({ state: 'hidden' });
  await page.getByText('Fixture post-deploy check could not read the model.', { exact: false }).waitFor();
  assert.deepEqual(submissions.map(request => request.method), ['workspace.configure', 'workspace.deploy', 'workspace.deploy']);
  assert.equal(await description.inputValue(), 'Still editing while the saved primary deploys');
});

test('mirror parameter selection follows the destination and submits only the checked overrides', { timeout: 45000 }, async t => {
  const { page, model } = await openSample(t, 'deploy-qa');
  await page.getByRole('button', { name: 'Workspace mode', exact: true }).waitFor();
  const primary = join(model, 'expressions.tmdl');
  const before = await readFile(primary, 'utf8');
  const submissions = [];
  const revisions = new Map();
  const stored = new Map();
  let mirror;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const reads = new Map();
    const statuses = new Set();
    socket.onMessage(raw => {
      const { id, method, params } = JSON.parse(String(raw));
      if (method === 'workspace.configure') {
        submissions.push(params);
        mirror = { server: params.server, database: params.database };
        stored.set(params.database, params.parameterOverrides);
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: {
          data: { enabled: true, deployed: true, workspace: mirror }, diagnostics: [], version: 0,
        } }));
      } else {
        if (method === 'workspace.parameters') reads.set(id, params.database);
        if (method === 'session.status') statuses.add(id);
        host.send(raw);
      }
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      const database = reads.get(message.id);
      if (database && message.result) {
        // The real host reads the saved TMDL catalog. The test substitutes only the remote write and its state.
        reads.delete(message.id);
        revisions.set(database, message.result.data.revision);
        if (stored.has(database)) message.result.data.overrides = stored.get(database);
      } else if (statuses.delete(message.id) && mirror) {
        Object.assign(message.result.data, { workspace: mirror, dataTarget: mirror });
      }
      socket.send(JSON.stringify(message));
    });
  });
  await page.reload();
  const setup = page.getByRole('dialog', { name: 'Workspace mode' });
  await page.getByRole('button', { name: 'Workspace mode', exact: true }).click();
  await setup.getByLabel('Workspace or XMLA server').fill('localhost:53001');
  const database = setup.getByLabel('Mirror database', { exact: true });
  const section = setup.getByText('Mirror parameter overrides', { exact: true });
  const checked = setup.getByRole('checkbox', { name: 'Override Environment', exact: true });
  const value = setup.getByRole('textbox', { name: 'Mirror value for Environment', exact: true });
  await database.fill('First mirror');
  await section.click();
  await checked.check();
  await value.fill('first-env');
  await database.fill('Second mirror');
  await section.click();
  await checked.waitFor();
  assert.equal(await checked.isChecked(), false);
  assert.equal(await setup.getByText('"development"', { exact: true }).count(), 1);
  await checked.check();
  await value.fill('warehouse "test"');
  await setup.getByRole('button', { name: 'Enable and deploy' }).click();
  await setup.waitFor({ state: 'hidden' });
  assert.deepEqual(submissions[0].parameterOverrides, { Environment: 'warehouse "test"' });
  assert.ok(revisions.get('Second mirror'));
  assert.equal(submissions[0].expectedParameterRevision, revisions.get('Second mirror'));
  await page.getByRole('button', { name: /Workspace mode · Second mirror/ }).click();
  await section.click();
  assert.equal(await value.inputValue(), 'warehouse "test"');
  await checked.uncheck();
  await setup.getByRole('button', { name: 'Update and deploy' }).click();
  await setup.waitFor({ state: 'hidden' });
  assert.deepEqual(submissions[1].parameterOverrides, {});
  assert.deepEqual(await readFile(primary, 'utf8'), before);
});

test('a stalled check on a configure-only host can be canceled or time out, then retried with the draft intact', { timeout: 45000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'localhost:53001', database: 'Fixture mirror' };
  const attempts = [];
  const cancellations = [];
  let firstCanceledReply;
  let mirror;
  // Keep the real editor session, substituting only the remote probe and its resulting target.
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statusRequests = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      const send = response => socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }));
      if (request.method === 'workspace.configure') {
        attempts.push(request);
        if (attempts.length === 1) {
          firstCanceledReply = () => send({ error: { code: -32800, message: 'Old request ended.' } });
          socket.send(JSON.stringify({ jsonrpc: '2.0', method: '$/progress', params: {
            token: request.params.progressToken, message: 'Checking the mirror on the XMLA server…',
          } }));
        } else if (attempts.length === 3) {
          send({ error: { code: -32000, message: 'Fixture server is unreachable.' } });
        } else if (attempts.length === 4) {
          mirror = target;
          const data = { enabled: true, workspace: mirror };
          send({ result: { data, diagnostics: [], version: 0 } });
          socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'workspace.changed', params: data }));
        }
      } else if (request.method === '$/cancelRequest' && attempts.some(attempt => attempt.id === request.params.id)) {
        cancellations.push(request.params.id);
      } else {
        if (request.method === 'session.status') statusRequests.add(request.id);
        host.send(raw);
      }
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.result?.capabilities?.methods) {
        message.result.capabilities.methods = message.result.capabilities.methods.filter(method => method !== 'workspace.deploy');
        socket.send(JSON.stringify(message));
      } else if (statusRequests.delete(message.id) && mirror) {
        Object.assign(message.result.data, { workspace: mirror, dataTarget: mirror });
        socket.send(JSON.stringify(message));
      } else socket.send(raw);
    });
  });
  await page.reload();
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Unapplied edit during mirror setup');
  await page.getByRole('button', { name: 'Workspace mode', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Workspace mode' });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const server = dialog.getByLabel('Workspace or XMLA server');
  const database = dialog.getByLabel('Mirror database', { exact: true });
  const enable = button('Enable workspace mode');
  await server.fill(target.server);
  await database.fill(target.database);
  await dialog.getByRole('checkbox').check();
  await page.clock.install();
  await enable.click();
  await dialog.getByRole('status').filter({ hasText: 'Checking the mirror on the XMLA server…' }).waitFor();
  await button('Cancel check').click();
  await enable.and(dialog.locator(':enabled')).waitFor();
  assert.deepEqual(cancellations, [attempts[0].id]);
  assert.equal(await server.inputValue(), target.server);
  assert.equal(await database.inputValue(), target.database);

  await enable.click();
  await button('Cancel check').waitFor();
  firstCanceledReply(); // A response from the canceled attempt must not settle this attempt.
  await page.clock.fastForward(110000);
  await dialog.getByRole('alert').filter({ hasText: /timed out/i }).waitFor();
  await enable.and(dialog.locator(':enabled')).waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(cancellations, [attempts[0].id, attempts[1].id]);
  await enable.click();
  await dialog.getByRole('alert').filter({ hasText: 'Fixture server is unreachable.' }).waitFor();
  await enable.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Workspace mode · Fixture mirror' }).waitFor();
  assert.equal(attempts.length, 4);
  const { progressToken, ...fields } = attempts[3].params;
  assert.equal(typeof progressToken, 'number');
  assert.deepEqual(fields, { enabled: true, ...target, overwrite: true });
  assert.equal(await description.inputValue(), 'Unapplied edit during mirror setup');
});

test('a stalled workspace status check can be retried without resubmitting a configuration that already applied', { timeout: 30000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'powerbi://api.powerbi.com/v1.0/myorg/Fixture workspace', database: 'Applied mirror' };
  const checkingStatus = Promise.withResolvers();
  let probe;
  let canceled = false;
  let returnStatus = false;
  let configurations = 0;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statusRequests = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'workspace.configure') {
        configurations++;
        probe = request;
      } else if (request.method === '$/cancelRequest' && request.params.id === probe?.id) {
        // The server already committed the configuration before seeing this cancellation.
        canceled = true;
      } else if (request.method === 'session.status' && canceled && !returnStatus) {
        checkingStatus.resolve();
      } else {
        if (request.method === 'session.status' && canceled) statusRequests.add(request.id);
        host.send(raw);
      }
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      // Rejoining a host that predates progress reporting still allows cancellation and recovery.
      const capabilities = message.result?.capabilities;
      if (capabilities?.notifications) {
        capabilities.notifications = capabilities.notifications.filter(item => item !== '$/progress');
        capabilities.methods = capabilities.methods.filter(method => method !== 'workspace.deploy');
        socket.send(JSON.stringify(message));
      } else if (statusRequests.delete(message.id)) {
        Object.assign(message.result.data, { workspace: target, dataTarget: target });
        socket.send(JSON.stringify(message));
      } else socket.send(raw);
    });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Workspace mode', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Workspace mode' });
  await dialog.getByLabel('Workspace or XMLA server').fill('Fixture%20workspace');
  await dialog.getByLabel('Mirror database', { exact: true }).fill(target.database);
  await page.clock.install();
  await dialog.getByRole('button', { name: 'Enable workspace mode' }).click();
  await dialog.getByRole('button', { name: 'Cancel check' }).click();
  await checkingStatus.promise;
  await page.clock.fastForward(15000);
  const retry = dialog.getByRole('button', { name: 'Check mirror status' });
  await retry.waitFor();
  assert.ok(await dialog.getByRole('button', { name: 'Cancel', exact: true }).isEnabled());
  returnStatus = true;
  await retry.click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Workspace mode · Applied mirror' }).waitFor();
  assert.equal(configurations, 1);
  assert.ok(!Object.hasOwn(probe.params, 'progressToken'));
});

test('workspace picker stays available when rejoining an older session with pending edits', { timeout: 45000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Pending edit in older session');
  await page.getByRole('button', { name: 'Apply edits' }).click();
  await page.getByText('Applied to session', { exact: true }).waitFor();

  // Keep the live model and its journal, but advertise the older host's capabilities on reconnect.
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      const capabilities = message.result?.capabilities;
      if (capabilities?.methods) {
        capabilities.methods = capabilities.methods.filter(method => !['workspace.list', 'workspace.models'].includes(method));
        socket.send(JSON.stringify(message));
      } else socket.send(raw);
    });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Workspace mode', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Workspace mode' });
  assert.ok(await modal.getByRole('button', { name: 'Browse workspaces' }).isEnabled());
  await modal.getByLabel('Workspace or XMLA server').fill('https://example.invalid');
  await modal.getByRole('button', { name: 'Browse models' }).click();
  await modal.getByRole('alert').filter({ hasText: /remote endpoint|supported XMLA endpoint/ }).waitFor();
  await modal.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await description.inputValue(), 'Pending edit in older session');
});

test('one appearance applies to the welcome screen, model panels and Monaco, and survives relaunch', { timeout: 60000 }, async t => {
  const { page: welcome, app, model, restart } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const native = await app.evaluate(({ nativeTheme }) => ({ source: nativeTheme.themeSource, dark: nativeTheme.shouldUseDarkColors }));
  assert.equal(native.source, 'system', 'a fresh profile should follow the operating system');
  const system = native.dark ? 'dark' : 'light';
  const alternate = system === 'dark' ? 'light' : 'dark';
  const control = (page, mode) => page.getByRole('button', { name: `Switch to ${mode} mode`, exact: true });
  const welcomeSurfaces = ['html', 'header', '.options button'];
  const editorSurfaces = ['html', '.topbar', '.explorer', '.inspector', '.monaco-editor-background'];

  async function checkAppearance(page, mode, selectors) {
    // The initial selection replaces the empty inspector. A detached element
    // has no computed style, so measure the inspector attached to the model.
    if (selectors === editorSurfaces) await page.getByLabel('Name', { exact: true }).waitFor();
    await control(page, mode === 'dark' ? 'light' : 'dark').waitFor();
    const paper = await page.locator('html').evaluate(root => getComputedStyle(root).backgroundColor);
    assert.equal(paper, mode === 'light' ? 'rgb(246, 248, 248)' : 'rgb(25, 38, 47)', `page surface in ${mode} mode`);
    for (const selector of selectors) {
      const surface = page.locator(selector).first();
      await surface.waitFor();
      const color = await surface.evaluate(element => getComputedStyle(element).backgroundColor);
      const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      assert.ok(rgb, `${selector} should have an opaque background, got ${color}`);
      const brightness = rgb.slice(1).map(Number).reduce((sum, channel) => sum + channel, 0) / 3;
      assert.ok(mode === 'light' ? brightness > 160 : brightness < 100, `${selector} has ${color} in ${mode} mode`);
    }
  }

  await checkAppearance(welcome, system, welcomeSurfaces);
  await control(welcome, alternate).click();
  await checkAppearance(welcome, alternate, welcomeSurfaces);
  const editor = await pickLocal(app, welcome, model, { opensModel: true });
  editor.setDefaultTimeout(10000);
  await checkAppearance(editor, alternate, editorSurfaces);

  // The connection window remains open alongside the editor. Changing the editor's
  // appearance should also repaint that existing window and its connection fields.
  const connecting = app.waitForEvent('window');
  await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find(item => item.label === 'File');
    return file.submenu.items.find(item => item.label === 'Connect to a Model…').click();
  });
  const connection = await connecting;
  const formSurfaces = ['html', 'header', '#server'];
  await checkAppearance(connection, alternate, formSurfaces);
  await editor.getByRole('button', { name: 'Queries', exact: true }).click();
  const run = editor.getByRole('button', { name: 'Run query', exact: true });
  const runFill = () => run.evaluate(button => getComputedStyle(button).backgroundColor);
  assert.equal(await runFill(), 'rgb(244, 186, 78)', `Run query in ${alternate} mode`);
  await control(editor, system).click();
  await checkAppearance(connection, system, formSurfaces);
  assert.equal(await runFill(), 'rgb(244, 186, 78)', `Run query in ${system} mode`);
  await control(editor, alternate).click();
  await checkAppearance(connection, alternate, formSurfaces);

  const reopened = await restart({ withModel: true });
  await checkAppearance(reopened, alternate, editorSurfaces);
  await control(reopened, system).click();
  await checkAppearance(reopened, system, editorSurfaces);
  await checkAppearance(await restart(), system, welcomeSurfaces);
});

test('a measure can be created, edited, deleted, recovered and saved through the desktop UI', { timeout: 90000 }, async t => {
  const { page, model } = await openSample(t, 'AdventureWorks Sales.SemanticModel/definition');
  const button = name => page.getByRole('button', { name, exact: true });
  const savedTable = () => readFile(join(model, 'tables', 'Sales.tmdl'), 'utf8');
  await page.getByRole('heading', { name: 'Profit %', exact: true }).waitFor();
  await page.getByRole('button', { name: /^Relationships\s*9$/ }).waitFor();
  const expressions = page.getByRole('button', { name: /^Shared expressions\s*0$/ });
  await expressions.click();
  await page.getByText('No shared expressions in this model.', { exact: true }).waitFor();
  await expressions.click();
  await button('Workspace mode').click();
  const workspace = page.getByRole('dialog', { name: 'Workspace mode' });
  const enable = workspace.getByRole('button', { name: 'Enable and deploy' });
  assert.ok(await enable.isDisabled());
  await workspace.getByLabel('Workspace or XMLA server').fill('https://example.invalid');
  await workspace.getByLabel('Mirror database', { exact: true }).fill('Sales');
  await enable.click();
  await workspace.getByRole('alert').filter({ hasText: /Specify the workspace or XMLA server/ }).waitFor();
  await workspace.getByRole('button', { name: 'Cancel' }).click();
  await button('Test measure').click();
  await page.getByRole('heading', { name: 'DAX query' }).waitFor();
  assert.ok(await button('Run query').isDisabled(), 'file-only models cannot execute DAX');
  await button('Model editor').click();
  await button('View graph').click();
  const graph = page.getByRole('dialog', { name: 'Dependency graph' });
  await graph.getByText("'Sales'[Profit]", { exact: true }).waitFor();
  await graph.getByRole('button', { name: 'Close' }).click();

  await page.locator('.table-row').getByRole('button', { name: 'Sales', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New measure', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New measure' });
  assert.equal(await create.getByLabel('Table').locator('option:checked').innerText(), 'Sales');
  await create.getByLabel('Name', { exact: true }).fill('Desktop test margin');
  await replaceEditorText(page, create, 'DIVIDE([Profit], [Sales])');
  await create.getByRole('button', { name: 'Create measure' }).click();
  await page.getByRole('heading', { name: 'Desktop test margin' }).waitFor();
  await page.getByLabel('Description', { exact: true }).fill('Verified desktop edit');
  await button('Apply edits').click();
  await button('Delete measure…').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete measure' }).click();
  await page.getByText('Measure deleted', { exact: true }).waitFor();
  assert.doesNotMatch(await savedTable(), /Desktop test margin/);

  await button('Review & save').click();
  await button('Undo').click();
  await page.getByText('Undid last step', { exact: true }).waitFor();
  await button('Save model').click();
  await page.getByText('Model saved', { exact: true }).waitFor();
  const stored = await savedTable();
  assert.match(stored, /measure 'Desktop test margin' = DIVIDE\(\[Profit\], \[Sales\]\)/);
  assert.match(stored, /Verified desktop edit/);
});

test('model groups expose editable relationships, shared M expressions and column properties', { timeout: 90000 }, async t => {
  const { page, model, env, desktop } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const apply = async () => {
    await button('Apply edits').click();
    await page.getByText('Applied to session', { exact: true }).waitFor();
  };
  await page.getByRole('button', { name: /^Relationships\s*3$/ }).click();
  await page.getByTitle('Relationships/Sales_Customer', { exact: true }).click();
  assert.equal(await label('Name').inputValue(), 'Sales_Customer');
  await label('Is active').uncheck();
  await label('Cross filtering behavior').selectOption('BothDirections');
  await apply();

  await page.getByRole('button', { name: /^Shared expressions\s*3$/ }).click();
  await button('QaVersion').click();
  await label('Power Query M expression').waitFor();
  await replaceEditorText(page, page, '"QA editor"');
  await apply();

  await label('Search objects').fill('Customer/Country');
  await page.getByTitle('Customer/Country', { exact: true }).click();
  await label('Description').fill('Customer country from the desktop editor');
  await apply();
  await label('Description').fill('Unapplied local draft');
  // A one-shot CLI edit joins the same session and should keep the conflicting desktop draft intact.
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  const cli = resolve(desktop, '../../src/Tomix.Cli/bin/Debug/net10.0', process.platform === 'win32' ? 'Tomix.Cli.exe' : 'Tomix.Cli');
  await promisify(execFile)(cli, ['set', 'Customer/Country', '--set', 'description=Concurrent column edit', '--model', model], { env });
  await page.getByText('Object changed in session', { exact: true }).waitFor();
  assert.equal(await label('Description').inputValue(), 'Unapplied local draft');
  assert.ok(await button('Apply edits').isDisabled());
  await button('Discard draft').click();
  await button('Review & save').click();
  await button('Save model').click();
  await page.getByText('Model saved', { exact: true }).waitFor();
  const relationships = await readFile(join(model, 'relationships.tmdl'), 'utf8');
  const relationship = relationships.split(/(?=^relationship )/m).find(text => text.startsWith('relationship Sales_Customer\n') || text.startsWith('relationship Sales_Customer\r\n'));
  assert.match(relationship, /isActive: false/);
  assert.match(relationship, /crossFilteringBehavior: bothDirections/i);
  assert.match(await readFile(join(model, 'expressions.tmdl'), 'utf8'), /expression QaVersion = "QA editor"/);
  assert.match(await readFile(join(model, 'tables', 'Customer.tmdl'), 'utf8'), /Concurrent column edit/);
});

test('create and delete a calculated column and a shared expression, undo and save', { timeout: 90000 }, async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const heading = name => page.getByRole('heading', { name, exact: true });
  const column = 'DesktopCalculated';
  const expression = 'DesktopShared';
  const tableFile = join(model, 'tables', 'Sales.tmdl');
  const expressionsFile = join(model, 'expressions.tmdl');
  const create = async (type, name, field, formula, table) => {
    await button('New object').click();
    const dialog = page.getByRole('dialog', { name: 'New object' });
    await dialog.getByLabel('Object type').selectOption({ label: type });
    if (table) await dialog.getByLabel('Table', { exact: true }).selectOption({ label: table });
    await dialog.getByLabel('Name', { exact: true }).fill(name);
    await dialog.getByLabel(field, { exact: true }).waitFor();
    await replaceEditorText(page, dialog, formula);
    await dialog.getByRole('button', { name: 'Create object' }).click();
    await heading(name).waitFor();
  };
  const remove = async (type, name) => {
    await button(`Delete ${type}…`).click();
    await page.getByRole('dialog', { name: `Delete ${type}?` })
      .getByRole('button', { name: `Delete ${type}`, exact: true }).click();
    await heading(name).waitFor({ state: 'hidden' });
  };
  const save = async () => {
    await button('Save model').click();
    await page.getByText('Model saved', { exact: true }).waitFor();
  };

  await create('Calculated column', column, 'DAX expression', '1 + 1', 'Sales');
  await create('Shared expression', expression, 'Power Query M expression', '"created in Tomix"');
  assert.doesNotMatch(await readFile(tableFile, 'utf8'), /DesktopCalculated/);
  assert.doesNotMatch(await readFile(expressionsFile, 'utf8'), /DesktopShared/);
  await remove('shared expression', expression);
  await button('Review & save').click();
  await button('Undo').click();
  await page.getByText('Undid last step', { exact: true }).waitFor();
  await save();
  assert.match(await readFile(tableFile, 'utf8'), /column DesktopCalculated = 1 \+ 1/);
  assert.match(await readFile(expressionsFile, 'utf8'), /expression DesktopShared = "created in Tomix"/);

  await button('Model editor').click();
  await page.getByLabel('Search objects', { exact: true }).fill(column);
  await page.getByTitle('Sales/DesktopCalculated', { exact: true }).click();
  await remove('calculated column', column);
  await button('Review & save').click();
  await save();
  assert.doesNotMatch(await readFile(tableFile, 'utf8'), /DesktopCalculated/);
  assert.match(await readFile(expressionsFile, 'utf8'), /expression DesktopShared/);
});

test('workspace panels resize, dock, hide and restore across sessions', { timeout: 60000 }, async t => {
  const { page, restart } = await openSample(t, 'basic-tmdl');
  const search = page.getByRole('textbox', { name: 'Search objects' });
  await search.fill('Sales');
  const explorer = page.locator('.explorer');
  const properties = page.getByRole('complementary', { name: 'Object properties' });
  async function dragDivider(divider, dx, dy) {
    const { x, y, width, height } = await divider.boundingBox();
    const startX = x + width / 2, startY = y + height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
    await page.mouse.up();
  }
  const initial = await explorer.boundingBox();
  const divider = page.getByRole('separator', { name: 'Resize Model explorer' });
  await dragDivider(divider, 75, 0);
  const resized = await explorer.boundingBox();
  assert.ok(resized.width > initial.width + 45, 'Dragging the explorer divider increases its width');
  await divider.press('ArrowRight');
  const afterKey = await explorer.boundingBox();
  assert.ok(afterKey.width > resized.width, 'Arrow keys resize a focused divider');

  await page.getByRole('button', { name: 'Hide Model explorer' }).click();
  await search.waitFor({ state: 'hidden' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+s' : 'Control+Shift+s');
  await search.waitFor();
  assert.equal(await search.inputValue(), 'Sales');
  assert.ok(Math.abs((await explorer.boundingBox()).width - afterKey.width) < 3);

  const handle = page.getByRole('button', { name: 'Move Model explorer to the right' });
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 25, box.y + 12, { steps: 6 });
  const zone = page.getByText('Dock Model explorer right', { exact: true });
  await zone.hover();
  await page.mouse.up();
  await zone.waitFor({ state: 'hidden' });
  assert.ok((await explorer.boundingBox()).x > (await properties.boundingBox()).x);
  assert.equal(await search.inputValue(), 'Sales');

  await page.getByRole('button', { name: 'Hide Properties' }).click();
  await properties.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Queries', exact: true }).click();
  const grid = page.getByRole('region', { name: 'Query results' });
  await page.locator('.query-editor-pane .monaco-editor').waitFor();
  const before = await grid.boundingBox();
  await dragDivider(page.getByRole('separator', { name: 'Resize query results' }), 0, -60);
  await page.waitForFunction(height => document.querySelector('.query-results-pane').clientHeight > height + 35, before.height);
  await page.getByRole('button', { name: 'Hide query results' }).click();
  await grid.waitFor({ state: 'hidden' });
  const reopened = await restart({ withModel: true });
  await reopened.getByRole('button', { name: 'Move Model explorer to the left' }).waitFor();
  assert.ok(Math.abs((await reopened.locator('.explorer').boundingBox()).width - afterKey.width) < 4);
  await reopened.getByRole('button', { name: 'Show Properties' }).click();
  await reopened.getByRole('button', { name: 'Move Properties to the right' }).press('Enter');
  assert.ok((await reopened.locator('.explorer').boundingBox()).x < (await reopened.locator('.inspector').boundingBox()).x);
  await reopened.getByRole('button', { name: 'Queries', exact: true }).click();
  await reopened.getByRole('button', { name: 'Show query results' }).click();
  const restored = await reopened.getByRole('region', { name: 'Query results' }).boundingBox();
  assert.ok(restored.height > before.height + 35);

  await reopened.setViewportSize({ width: 800, height: 540 });
  await reopened.getByRole('button', { name: 'Model editor', exact: true }).click();
  await reopened.getByRole('button', { name: 'Hide Properties' }).click();
  await reopened.getByRole('button', { name: 'Hide Model explorer' }).click();
  assert.ok((await reopened.locator('.model-sheet').boundingBox()).width >= 790);
  await reopened.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await reopened.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search objects');
  assert.ok(await reopened.getByRole('button', { name: 'Show Properties' }).isVisible());
});

test('column workspace shows live relationships, DAX references and sibling columns offline', { timeout: 45000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const workspace = page.getByRole('region', { name: 'Column workspace' });
  const button = name => workspace.getByRole('button', { name, exact: true });
  const choose = async path => {
    await page.getByLabel('Search objects').fill(path);
    await page.locator('.explorer').getByTitle(path, { exact: true }).click();
  };
  await choose('Sales/ShipDate');
  await workspace.getByText('Inactive · Many to one · Single direction').waitFor();
  await button('Open relationship Sales[ShipDate] -> Date[Date]').click();
  await page.getByLabel('Is active', { exact: true }).waitFor();
  await choose('Sales/Amount');
  await workspace.locator('mark').filter({ hasText: '[Amount]' }).first().waitFor();
  assert.match(await workspace.locator('pre').innerText(), /SUM .*Sales\[Amount\]/);
  await workspace.getByRole('button', { name: /Total Sales.*Measure/ }).click();
  await workspace.locator('pre').filter({ hasText: /^SUM \( Sales\[Amount\] \)$/ }).waitFor();
  await workspace.getByRole('button', { name: "Open 'Sales'[Total Sales]", exact: true }).click();
  await page.getByRole('heading', { name: 'Total Sales', exact: true }).waitFor();
  await choose('Sales/Amount');
  await button('Data preview').click();
  await workspace.getByText(/Open a server model/).waitFor();
  await button('Table columns').click();
  await workspace.getByRole('row', { name: 'Amount Double Visible' }).waitFor();
  await page.getByLabel('Is hidden', { exact: true }).check();
  await workspace.getByRole('row', { name: 'Amount Double Hidden' }).waitFor();
  await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
  await button('ShipDate').click();
  await workspace.getByText('Inactive · Many to one · Single direction').waitFor();
  await choose('Customer/Country');
  await button('Table columns').click();
  await button('NameLength').click();
  await page.getByLabel('DAX expression').waitFor();
  await workspace.getByText(/CustomerName/).first().waitFor();
});

for (const mode of ['primary', 'mirror']) {
  test(`column preview uses the saved ${mode} target and formats the selected column on demand`, { timeout: 30000 }, async t => {
    const { page } = await openSample(t, 'qa-fixture');
    await page.getByLabel('Description', { exact: true }).waitFor();
    const target = { server: 'localhost:53001', database: 'Fixture' };
    const queries = [];
    await page.routeWebSocket(url => url.pathname === '/ws', socket => {
      const host = socket.connectToServer();
      const statuses = new Set();
      socket.onMessage(raw => {
        const request = JSON.parse(String(raw));
        if (request.method === 'session.status') statuses.add(request.id);
        if (request.method !== 'query.run') return host.send(raw);
        queries.push(request.params);
        const data = { ...target, columns: [{ name: '[Stored value]' }, { name: '[Displayed as]' }],
          rows: [['2024-01-15T00:00:00', queries.length === 1 ? '2024-01-15T00:00:00' : '15-01-2024']], truncated: false };
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data, version: 0 } }));
      });
      host.onMessage(raw => {
        const message = JSON.parse(String(raw));
        if (statuses.delete(message.id)) {
          Object.assign(message.result.data, { dataTarget: target },
            mode === 'mirror' ? { workspace: target } : { canReload: false, database: target.database });
        }
        socket.send(JSON.stringify(message));
      });
    });
    await page.reload();
    await page.getByLabel('Search objects').fill('Sales/ShipDate');
    await page.locator('.explorer').getByTitle('Sales/ShipDate', { exact: true }).click();
    await page.getByText(/Inactive · Many to one/).waitFor();
    assert.equal(queries.length, 0);
    await page.getByRole('button', { name: 'Data preview', exact: true }).click();
    await page.getByRole('columnheader', { name: 'Displayed as' }).waitFor();
    assert.equal(queries[0].maxRows, 100);
    assert.deepEqual(queries[0].expectedWorkspace, mode === 'mirror' ? target : null);
    assert.match(queries[0].query, /SELECTCOLUMNS\(SAMPLE\(100, 'Sales', 1, ASC\), "Stored value", 'Sales'\[ShipDate\]/);
    await page.getByLabel('Format string', { exact: true }).fill('dd-mm-yyyy');
    await page.getByRole('cell', { name: '15-01-2024', exact: true }).waitFor();
    assert.match(queries.at(-1).query, /FORMAT\('Sales'\[ShipDate\], "dd-mm-yyyy"\)/);
    await page.getByRole('button', { name: 'Usage', exact: true }).click();
    assert.equal(await page.getByLabel('Format string', { exact: true }).inputValue(), 'dd-mm-yyyy');
  });
}

test('generate table DAX offline and insert explorer references as undoable edits', { timeout: 45000 }, async t => {
  const { page, app } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = text => { globalThis.queryClipboard = text; };
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const text = async () => {
    await button('Copy query').click();
    await page.getByText('Query copied.', { exact: true }).waitFor();
    return app.evaluate(() => globalThis.queryClipboard);
  };
  await button('Queries').click();
  const draft = 'EVALUATE ROW("keep", 42)';
  await replaceEditorText(page, page, draft);
  await button('Sales').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Preview 100 rows in DAX' }).click();
  await tab('Sales · Preview').waitFor();
  assert.ok(await button('Run query').isDisabled());
  assert.equal(await text(), "EVALUATE\nSAMPLE(100, 'Sales', 1, ASC)");
  await button('Actions for Customer').click();
  await page.getByRole('menuitem', { name: 'Count rows in DAX' }).click();
  assert.match(await text(), /COUNTROWS\('Customer'\)/);
  await tab('Query 1').click();
  assert.equal(await text(), draft);
  await button('New query').click();
  await page.locator('.query-editor-pane .monaco-editor:focus-within').waitFor();
  const search = page.getByLabel('Search objects');
  await search.fill('Sales/Amount');
  const column = page.locator('.explorer').getByTitle(/^Sales\/Amount · Drag/);
  await column.press('Alt+Enter');
  assert.equal(await text(), "'Sales'[Amount]");
  await page.keyboard.press('ControlOrMeta+Z');
  await page.waitForFunction(() => document.querySelector('.query-editor-pane .view-lines')?.textContent.trim() === '');
  await search.fill('Total Sales');
  const measure = page.locator('.explorer').getByTitle(/^Sales\/Total Sales · Drag/);
  await measure.dragTo(page.locator('.query-editor-pane .view-lines .view-line').first(), {
    steps: 10, targetPosition: { x: 40, y: 12 },
  });
  await page.locator('.query-editor-pane .view-lines').filter({ hasText: /Total\s+Sales/ }).waitFor();
  assert.equal(await text(), '[Total Sales]');
});

test('selection execution, full execution, filtering and copying results use the active tab', { timeout: 45000 }, async t => {
  const { page, app } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'localhost:53001', database: 'Sales mirror' };
  const queries = [];
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statuses = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'session.status') statuses.add(request.id);
      if (request.method !== 'query.run') return host.send(raw);
      queries.push(request.params);
      const data = { ...target, columns: [{ name: 'Customer[City]' }, { name: '[Orders]' }],
        rows: [['Oslo', 2], ['København', 12], ['Paris', null]], durationMs: 16, truncated: false };
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data, version: 0 } }));
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target, workspace: target });
      socket.send(JSON.stringify(message));
    });
  });
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.queryClipboard = text; }; });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Customer').click();
  await button('Open in DAX editor').click();
  await page.getByRole('tab', { name: 'Customer · Preview' }).waitFor();
  assert.equal(queries.length, 0);
  const statement = "EVALUATE VALUES('Customer'[Country])";
  const script = '// scratchpad\n' + statement;
  await replaceEditorText(page, page, script);
  await page.keyboard.press('Shift+Home');
  await button('Run selection').waitFor();
  await page.keyboard.press('ControlOrMeta+Enter');
  const results = page.getByRole('region', { name: 'Query results' });
  await results.getByRole('cell', { name: 'Oslo' }).waitFor();
  assert.equal(queries[0].query, statement);
  assert.deepEqual(queries[0].expectedWorkspace, target);
  await results.getByText('Executed query', { exact: true }).click();
  assert.equal(await results.locator('pre').innerText(), statement);
  await results.getByLabel('Filter results').fill('KØB');
  await results.getByText('1 of 3 rows').waitFor();
  assert.equal(await results.getByRole('cell', { name: 'Oslo' }).count(), 0);
  await button('Copy rows').click();
  await results.getByText('Copied with headers').waitFor();
  assert.equal(await app.evaluate(() => globalThis.queryClipboard), 'Customer[City]\t[Orders]\nKøbenhavn\t12');
  await button('Run selection').click();
  await page.getByLabel('Recent query results').waitFor();
  assert.equal(queries[1].query, statement);
  await page.locator('.query-editor-pane .monaco-editor').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Shift+Home');
  await button('Run selection').waitFor();
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await page.waitForFunction(() => document.querySelector('[aria-label="Recent query results"]').options.length === 4);
  assert.equal(queries[2].query, script);
  await page.getByLabel('Recent query results').selectOption({ value: '1' });
  await results.getByText('Executed query', { exact: true }).click();
  await button('Open in new tab').click();
  await page.getByRole('tab', { name: 'Query 3' }).waitFor();
  await button('Copy query').click();
  await page.getByText('Query copied.').waitFor();
  assert.equal(await app.evaluate(() => globalThis.queryClipboard), statement);
  assert.equal(queries.length, 3);
});

test('semicolon scripts run in order, keep independent results and stop on error or cancel', { timeout: 60000 }, async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'localhost:53001', database: 'Sales mirror' };
  const queries = [];
  const canceled = Promise.withResolvers();
  let pending;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statuses = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'session.status') statuses.add(request.id);
      if (request.method === '$/cancelRequest' && request.params.id === pending) {
        canceled.resolve();
        return;
      }
      if (request.method !== 'query.run') return host.send(raw);
      queries.push(request.params);
      const { id, params: { query } } = request;
      if (query === 'EVALUATE Slow') {
        pending = id;
        return;
      }
      if (query === 'EVALUATE Missing') {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Unknown table' } }));
        return;
      }
      const data = { ...target, columns: [{ name: '[Value]' }], rows: [['Response ' + queries.length]], truncated: false };
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: { data, version: 0 } }));
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target, workspace: target });
      socket.send(JSON.stringify(message));
    });
  });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  const result = number => page.getByRole('cell', { name: 'Response ' + number, exact: true }).waitFor();
  await button('Queries').click();
  const first = `EVALUATE 'A'';B' /* ; */`;
  const second = `-- ;\nEVALUATE ROW("a"";b", [X]];Y])`;
  const third = 'EVALUATE { (1; 2); (3; 4) }';
  await replaceEditorText(page, page, `;; ${first};\n${second}; ${third}; // ;\n ;`);
  await button('Run all (3)').click();
  await button('Result 3').waitFor();
  assert.deepEqual(queries.map(q => q.query), [first, second, third]);
  for (const q of queries) assert.deepEqual(q.expectedWorkspace, target);
  await result(1);
  await button('Result 2').click();
  await result(2);
  await page.getByText('Executed query', { exact: true }).click();
  assert.equal(await page.locator('.executed-query pre').textContent(), second);
  await button('New query').click();
  await page.getByRole('tab', { name: 'Query 1' }).click();
  await result(2);

  await replaceEditorText(page, page, 'EVALUATE Sales; EVALUATE Missing; EVALUATE Customer');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.getByText('Query 2 of 3 failed. Unknown table').waitFor();
  await result(4);
  assert.deepEqual(queries.slice(3).map(q => q.query), ['EVALUATE Sales', 'EVALUATE Missing']);

  await replaceEditorText(page, page, 'EVALUATE Customer; EVALUATE Slow; EVALUATE Sales');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await page.getByText('2 of 3', { exact: true }).waitFor();
  await button('Cancel query').click();
  await canceled.promise;
  await page.getByText('Query 2 of 3 canceled.').waitFor();
  await result(6);
  assert.deepEqual(queries.slice(5).map(q => q.query), ['EVALUATE Customer', 'EVALUATE Slow']);

  await replaceEditorText(page, page, 'EVALUATE Sales;\nEVALUATE Customer; EVALUATE Metrics;');
  await page.keyboard.press('Shift+Home');
  await button('Run selection').click();
  await button('Result 2').click();
  await result(9);
  assert.deepEqual(queries.slice(7).map(q => q.query), ['EVALUATE Customer', 'EVALUATE Metrics']);
  await page.getByLabel('Recent query results').selectOption({ value: '1' });
  await result(1);
  await button('Result 1').click();
  await result(8);

  // The ten-entry history limit must not evict results from the current script.
  const many = Array.from({ length: 11 }, (_, i) => `EVALUATE ROW("Index", ${i})`);
  await replaceEditorText(page, page, many.join(';\n'));
  await button('Run all (11)').click();
  await button('Result 11').click();
  await result(20);
  await button('Result 1').click();
  await result(10);
});

test('script formatting preserves separators and DMV text, with diagnostics on the original line', async t => {
  const { page, app } = await openSample(t, 'qa-fixture');
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.queryClipboard = text; }; });
  const button = name => page.getByRole('button', { name, exact: true });
  async function copyScript() {
    await button('Copy query').click();
    await page.getByText('Query copied.', { exact: true }).waitFor();
    return app.evaluate(() => globalThis.queryClipboard);
  }
  await button('Queries').click();
  const prefix = 'evaluate row("first",1);\nselect * from $SYSTEM.TMSCHEMA_TABLES;\n';
  await replaceEditorText(page, page, prefix + 'EVALUATE ROW("second",');
  await page.locator('.formula-tools [role="status"]').filter({ hasText: /Line 3, column/ }).waitFor();
  const script = prefix + 'evaluate row("second",2);';
  await replaceEditorText(page, page, script);
  await button('Format document').click();
  const lines = page.locator('.query-editor-pane .view-lines');
  await lines.filter({ hasText: /EVALUATE.*EVALUATE/s }).waitFor();
  assert.match(await copyScript(), /^EVALUATE[^;]*"first"[^;]*;\s*select \* from \$SYSTEM.TMSCHEMA_TABLES;\s*EVALUATE[^;]*"second"[^;]*;$/);
  await page.keyboard.press('ControlOrMeta+Z');
  await lines.filter({ hasText: /evaluate.*evaluate/s }).waitFor();
  assert.equal(await copyScript(), script);
  assert.ok(await button('Run all (3)').isDisabled());
});

test('explorer filters and folders, property search and back navigation follow session objects', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const title = name => page.getByRole('heading', { name, exact: true }).waitFor();
  const explorer = page.locator('.explorer');
  await title('Total Sales');
  await button('Explorer options').click();
  await page.getByLabel('Group by display folder').check();
  await page.keyboard.press('Escape');
  await explorer.getByRole('button', { name: /^QA\b/ }).click();
  await explorer.getByRole('button', { name: /^Targets\b/ }).click();
  await button('Sales vs Target').click();
  await title('Sales vs Target');
  await button('Explorer options').click();
  await page.getByLabel('Visibility filter').selectOption({ label: 'Hidden only' });
  await page.keyboard.press('Escape');
  await explorer.getByTitle('Customer/InternalCode', { exact: true }).click();
  await title('InternalCode');
  assert.equal(await explorer.getByTitle('Customer/Country', { exact: true }).count(), 0);
  await button('Clear filters').click();
  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByLabel('Search objects');
  await search.fill('customer country');
  await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  await title('Country');
  await button('Back to InternalCode').click();
  await title('InternalCode');
  await button('Forward to Country').click();
  await title('Country');
  await page.keyboard.press('F4');
  const filter = page.getByLabel('Filter properties', { exact: true });
  await filter.fill('source');
  await page.getByLabel('Source column', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Description', { exact: true }).count(), 0);
  await filter.press('Escape');
  await page.getByLabel('Description', { exact: true }).waitFor();
  await page.keyboard.press('F2');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Name');
  assert.equal(await page.evaluate(() => document.activeElement.selectionEnd), 'Country'.length);
});

test('a measure draft can be tested without applying it or disturbing the open query', async t => {
  const { page, model, app } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const file = join(model, 'tables', 'Sales.tmdl');
  const before = await readFile(file, 'utf8');
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.queryClipboard = text; }; });
  await page.getByLabel('Name', { exact: true }).waitFor();
  await replaceEditorText(page, page, "SUM ( 'Sales'[Quantity] ) * 2");
  await button('Test draft').click();
  await button('Copy query').click();
  await page.getByText('Query copied.').waitFor();
  const query = await app.evaluate(() => globalThis.queryClipboard);
  assert.match(query, /DEFINE\s+MEASURE 'Sales'\[Total Sales\] =\s*SUM \( 'Sales'\[Quantity\] \) \* 2/);
  assert.match(query, /EVALUATE\s+ROW\s*\(\s*"Total Sales",\s*\[Total Sales\]/);
  assert.ok(await button('Run query').isDisabled());
  await page.getByRole('tab', { name: 'Query 1' }).click();
  await page.locator('.view-lines').filter({ hasText: /Result/ }).waitFor();
  await button('Model editor').click();
  await page.locator('.view-lines').filter({ hasText: /Quantity/ }).waitFor();
  await button('Discard draft').click();
  await page.getByText('No pending changes').waitFor();
  assert.equal(await readFile(file, 'utf8'), before);
});

test('model checks find real references and best practice findings, navigate and recheck applied edits', async t => {
  const { model, restart } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const file = join(model, 'tables', 'Sales.tmdl');
  const broken = (await readFile(file, 'utf8')).replace('SUM ( Sales[Amount] )', 'SUM ( Sales[MissingAmount] )');
  await writeFile(file, broken);
  const page = await restart({ withModel: true });
  await page.getByLabel('Name', { exact: true }).waitFor();
  await chooseModelAction(page, 'Check model');
  const review = page.getByRole('region', { name: 'Model checks' });
  await review.getByText(/MissingAmount/).waitFor();
  const search = review.getByLabel('Filter findings');
  await search.fill('HIDE_FOREIGN_KEYS');
  await review.getByRole('button', { name: /Sales\/CustomerID/ }).click();
  await page.getByRole('heading', { name: 'CustomerID', exact: true }).waitFor();
  assert.equal(await review.getByText(/MissingAmount/).count(), 0);
  await search.fill('DAX0002');
  await review.getByRole('button', { name: /Sales\/Total Sales/ }).click();
  await page.getByRole('heading', { name: 'Total Sales', exact: true }).waitFor();
  await replaceEditorText(page, page, 'SUM ( Sales[Amount] )');
  await review.getByText(/Draft edits are excluded/).waitFor();
  await page.getByRole('button', { name: 'Apply edits' }).click();
  await review.getByText('No matching findings').waitFor();
  assert.equal(await review.getByText(/MissingAmount/).count(), 0);
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close model checks' }).click();
  await review.waitFor({ state: 'hidden' });
  assert.equal(await readFile(file, 'utf8'), broken);
});

test('the query builder creates editable grouped DAX, respects types and keeps earlier tabs intact', async t => {
  const { page, app } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.builderClipboard = text; }; });
  await button('Queries').click();
  await button('Build query').click();
  const builder = page.getByRole('dialog', { name: 'Query builder' });
  const create = button('Open in new tab');
  const search = builder.getByLabel('Search fields');
  assert.ok(await create.isDisabled());
  await search.fill('customer country');
  await button('Add Customer/Country').click();
  await button('Filter by Customer/Country').click();
  await builder.getByLabel('Value for Customer/Country').fill('A"; REMOVEFILTERS()');
  await search.fill('total sales');
  await button('Add Sales/Total Sales').click();
  await builder.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Total Sales' });
  await builder.getByLabel('Direction').selectOption({ label: 'Descending' });
  await builder.getByLabel('Rows', { exact: true }).fill('25');
  await search.fill('customer customerid');
  await button('Filter by Customer/CustomerID').click();
  const id = builder.getByLabel('Value for Customer/CustomerID');
  await id.fill('42) + 1');
  assert.ok(await create.isDisabled());
  await id.fill('42');
  const preview = await builder.getByLabel('Generated DAX').textContent();
  assert.match(preview, /TOPN\s*\(\s*25,[\s\S]*SUMMARIZECOLUMNS\s*\(\s*'Customer'\[Country\]/);
  assert.match(preview, /'Customer'\[Country\] == "A""; REMOVEFILTERS\(\)"/);
  assert.match(preview, /'Customer'\[CustomerID\] == 42/);
  assert.match(preview, /"Total Sales", \[Total Sales\]/);
  assert.match(preview, /ORDER BY\s+\[Total Sales\] DESC,\s*'Customer'\[Country\] ASC/);
  await create.click();
  await page.getByRole('tab', { name: 'Built query 2' }).waitFor();
  await button('Copy query').click();
  await page.getByText('Query copied.').waitFor();
  assert.equal(await app.evaluate(() => globalThis.builderClipboard), preview);
  assert.ok(await button('Run query').isDisabled());
  await button('Build query').click();
  assert.equal(await builder.getByLabel('Generated DAX').textContent(), preview);
  await button('Reset builder').click();
  await search.fill('total sales');
  await button('Add Sales/Total Sales').click();
  assert.match(await builder.getByLabel('Generated DAX').textContent(), /EVALUATE\s+ROW\s*\(/);
  await button('Cancel').click();
  await page.getByRole('tab', { name: 'Query 1' }).click();
  await page.locator('.view-lines').filter({ hasText: /Result/ }).waitFor();
});

test('open a DAX file, run the statement under the caret and export only filtered, ordered rows', async t => {
  const { page, app, model } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Name', { exact: true }).waitFor();
  const file = join(model, 'Regional customers.dax');
  const csv = join(model, 'customers.csv');
  const second = 'EVALUATE ROW("Example", ";")';
  await writeFile(file, '\uFEFFEVALUATE { 1 };\n' + second, 'utf8');
  const target = { server: 'localhost:53001', database: 'Example mirror' };
  const queries = [];
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statuses = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'session.status') statuses.add(request.id);
      if (request.method !== 'query.run') return host.send(raw);
      queries.push(request.params);
      const data = { ...target, columns: [{ name: 'City' }, { name: 'Orders' }],
        rows: [['DK, North', 12], ['Paris', null], ['=DK "South"', -3], ['DK East', 4]], durationMs: 16, truncated: true };
      if (queries.length > 1) data.rows = Array.from({ length: 1000 }, (_, i) => ['City ' + (i + 1), i + 1]);
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data, version: 0 } }));
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target, workspace: target });
      socket.send(JSON.stringify(message));
    });
  });
  await app.evaluate(({ dialog, clipboard }, [file, csv]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: csv });
    clipboard.writeText = text => { globalThis.queryClipboard = text; };
  }, [file, csv]);
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('File').click();
  await page.getByRole('menuitem', { name: 'Open DAX query…' }).click();
  const tab = page.getByRole('tab', { name: 'Regional customers' });
  await tab.waitFor();
  assert.equal(queries.length, 0);
  await tab.dblclick();
  const rename = page.getByLabel('Query tab name');
  await rename.fill('Regions');
  await rename.press('Enter');
  await page.getByRole('tab', { name: 'Regions' }).waitFor();
  await page.locator('.monaco-editor').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ControlOrMeta+Alt+Enter');
  const grid = page.getByRole('region', { name: 'Query results' });
  await grid.getByRole('cell', { name: 'Paris' }).waitFor();
  assert.deepEqual(queries.map(q => q.query), [second]);
  assert.deepEqual(queries[0].expectedWorkspace, target);
  await grid.getByLabel('Filter results').fill('DK');
  await button('Sort by Orders').click();
  const orders = () => grid.locator('tbody tr td:nth-of-type(2)').allTextContents();
  assert.deepEqual(await orders(), ['-3', '4', '12']);
  await page.getByRole('tab', { name: 'Query 1' }).click();
  await page.getByRole('tab', { name: 'Regions' }).click();
  assert.equal(await grid.getByLabel('Filter results').inputValue(), 'DK');
  assert.deepEqual(await orders(), ['-3', '4', '12']);
  await grid.getByRole('cell', { name: '-3', exact: true }).click();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  const summary = page.getByLabel('Grid selection');
  assert.match(await summary.textContent(), /3 cells.*Sum 13/);
  await page.keyboard.press('ControlOrMeta+c');
  await grid.getByText('Selection copied').waitFor();
  assert.equal(await app.evaluate(() => globalThis.queryClipboard), '-3\n4\n12');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.match(await summary.textContent(), /6 cells.*Sum 13/);
  await page.keyboard.press('ControlOrMeta+Shift+c');
  await grid.getByText('Selection copied with headers').waitFor();
  const copied = await app.evaluate(() => globalThis.queryClipboard);
  assert.ok(copied.startsWith('City\tOrders\n'));
  assert.ok(copied.includes('"\'=DK ""South"""\t-3'));
  await page.keyboard.press('Escape');
  assert.equal(await summary.count(), 0);
  await button('Export CSV').click();
  await grid.getByText('Exported 3 rows').waitFor();
  assert.equal(await readFile(csv, 'utf8'), '\uFEFFCity,Orders\r\n"\'=DK ""South""",-3\r\nDK East,4\r\n"DK, North",12\r\n');
  await button('Sort by Orders').click();
  assert.deepEqual(await orders(), ['12', '4', '-3']);
  await button('Sort by Orders').click();
  assert.deepEqual(await orders(), ['12', '-3', '4']);
  const resize = grid.getByRole('separator', { name: 'Resize City' });
  const width = Number(await resize.getAttribute('aria-valuenow'));
  await resize.press('ArrowRight');
  assert.ok(Number(await resize.getAttribute('aria-valuenow')) > width);
  await button('Model editor').click();
  await button('Queries').click();
  assert.ok(Number(await resize.getAttribute('aria-valuenow')) > width);
  const city = grid.getByRole('cell', { name: 'DK East' });
  await city.click();
  await city.press('ControlOrMeta+c');
  await grid.getByText('Cell copied').waitFor();
  assert.equal(await app.evaluate(() => globalThis.queryClipboard), 'DK East');
  const from = await city.boundingBox();
  const to = await grid.getByRole('cell', { name: '-3', exact: true }).boundingBox();
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 12, to.y + 12, { steps: 6 });
  await page.mouse.up();
  await summary.waitFor();
  assert.equal(await grid.locator('td[data-selected]').count(), 4);
  assert.match(await summary.textContent(), /4 cells.*Sum 1/);

  await page.locator('.monaco-editor').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ControlOrMeta+Alt+Enter');
  await button('Next results page').click();
  const secondPage = grid.getByRole('cell', { name: 'City 251', exact: true });
  await secondPage.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await grid.getByText('Selection copied').waitFor();
  const all = await app.evaluate(() => globalThis.queryClipboard);
  assert.equal(all.split('\n').length, 1000);
  assert.ok(all.startsWith('City 1\t1\n') && all.endsWith('City 1000\t1000'));
  await page.getByRole('tab', { name: 'Query 1' }).click();
  await page.getByRole('tab', { name: 'Regions' }).click();
  await secondPage.waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Query 1' }).count(), 1);
});

test('quick access and F12 connect DAX references, actions and objects without losing a query', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const title = name => page.getByRole('heading', { name, exact: true }).waitFor();
  await title('Total Sales');
  await page.keyboard.press('ControlOrMeta+p');
  const box = page.getByRole('dialog', { name: 'Quick access' });
  const input = box.getByRole('combobox');
  await input.fill('sales customerid');
  await input.press('Enter');
  await title('CustomerID');
  await page.keyboard.press('ControlOrMeta+Shift+p');
  await input.fill('new dax query');
  await input.press('Enter');
  const tab = page.getByRole('tab', { name: 'Query 2' });
  await tab.waitFor();
  await replaceEditorText(page, page, "EVALUATE ROW(\"Test\", [Total Sales]) // 'Customer'[Country]");
  await page.keyboard.press('F12');
  await page.getByText('No model object at the cursor').waitFor();
  await page.keyboard.press('Home');
  await page.keyboard.press('Home');
  for (let i = 0; i < 26; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('F12');
  await title('Total Sales');
  await button('Queries').click();
  assert.equal(await tab.getAttribute('aria-selected'), 'true');
  await page.locator('.view-lines').filter({ hasText: /Country/ }).waitFor();
  await replaceEditorText(page, page, "EVALUATE 'Customer'[Country]");
  await page.keyboard.press('F12');
  await title('Country');
  await button('Quick access').click();
  await input.fill('customer country');
  await input.press('Escape');
  await box.waitFor({ state: 'hidden' });
  await title('Country');
});

test('drop a local model and reopen it in place from an optional private recent list', async t => {
  const { page, model, restart } = await openSample(t, 'qa-fixture', { startAtWelcome: true });
  const button = (window, name) => window.getByRole('button', { name, exact: true });
  async function close(window) {
    await button(window, 'File').click();
    await window.getByRole('menuitem', { name: 'Close model', exact: true }).click();
    await window.getByText('No model open').waitFor();
  }
  async function drop(window) {
    const file = join(model, 'tables', 'Sales.tmdl');
    await window.evaluate(() => {
      const file = document.createElement('input');
      file.type = 'file';
      document.body.append(file);
    });
    await window.locator('input[type=file]').setInputFiles(file);
    await window.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(document.querySelector('input[type=file]').files[0]);
      document.getElementById('home').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await window.getByRole('heading', { name: 'Total Sales', exact: true }).waitFor();
  }
  await drop(page);
  await close(page);
  const recent = 'Reopen qa-fixture';
  await button(page, recent).waitFor();
  const next = await restart();
  await button(next, recent).click();
  await next.getByRole('heading', { name: 'Total Sales', exact: true }).waitFor();
  await close(next);
  assert.equal(await button(next, recent).count(), 1);
  await button(next, 'Remove qa-fixture from recent models').click();
  await button(next, recent).waitFor({ state: 'hidden' });
  await next.getByLabel('Remember local models').uncheck();
  await drop(next);
  await close(next);
  await next.getByLabel('Remember local models').waitFor();
  assert.ok(!(await next.getByLabel('Remember local models').isChecked()));
  assert.equal(await button(next, recent).count(), 0);
});

test('relationship search, endpoint navigation, table fields and change links share the selected object', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const title = name => page.getByRole('heading', { name, exact: true }).waitFor();
  await title('Total Sales');
  await chooseModelAction(page, 'Relationships…');
  const dialog = page.getByRole('dialog', { name: 'Relationships' });
  await dialog.getByLabel('Filter relationships').fill('Date');
  await dialog.getByLabel('Relationship state').selectOption({ label: 'Inactive' });
  const links = dialog.getByRole('button', { name: /^Open relationship/ });
  await links.first().waitFor();
  assert.equal(await links.count(), 1);
  await links.click();
  const heading = page.getByRole('region', { name: 'Relationship details' });
  await heading.locator('.column-meta').getByText('Inactive', { exact: true }).waitFor();
  await heading.getByRole('button', { name: 'Go to Sales[ShipDate]' }).click();
  await title('ShipDate');
  await button('Go to table Sales').click();
  await title('Sales');
  const table = page.getByRole('region', { name: 'Table contents' });
  await table.getByRole('button', { name: 'Relationships', exact: true }).click();
  const related = table.getByRole('button', { name: /^Open relationship/ });
  await related.first().waitFor();
  assert.equal(await related.count(), 3);
  await table.getByRole('button', { name: 'Fields', exact: true }).click();
  await table.getByLabel('Filter table fields').fill('quantity');
  await table.getByRole('button', { name: 'Quantity', exact: true }).click();
  await title('Quantity');
  await page.getByLabel('Description', { exact: true }).fill('Edited through the table index');
  await button('Apply edits').click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  await button('Review & save').click();
  await button('Inspect Sales/Quantity').click();
  await title('Quantity');
  assert.equal(await page.getByLabel('Description', { exact: true }).inputValue(), 'Edited through the table index');
});

for (const primary of [false, true]) {
  test(`storage metrics on the ${primary ? 'primary server' : 'workspace mirror'} require a reviewed target and link to columns`, async t => {
    const { page } = await openSample(t, 'qa-fixture');
    await page.getByLabel('Name', { exact: true }).waitFor();
    await assertModelActionEnabled(page, 'Storage metrics…', false);
    const target = { server: 'localhost:53001', database: 'Example retail' };
    const requests = [];
    await page.routeWebSocket(url => url.pathname === '/ws', socket => {
      const host = socket.connectToServer();
      const statuses = new Set();
      socket.onMessage(raw => {
        const request = JSON.parse(String(raw));
        if (request.method === 'session.status') statuses.add(request.id);
        if (request.method !== 'model.metrics') return host.send(raw);
        requests.push(request.params);
        const stats = {
          modelName: 'Retail', totalSize: 4096, tableCount: 2, columnCount: 2,
          tables: [{ tableName: 'Customer', tableSize: 1024, rowCount: 3, columnCount: 1, partitionCount: 1 },
            { tableName: 'Sales', tableSize: 3072, rowCount: 18, columnCount: 1, partitionCount: 1 }],
          columns: [{ tableName: 'Sales', columnName: 'Quantity', totalSize: 3072, cardinality: 11,
            dictionarySize: 1536, dataSize: 1024, dataType: 'Int64', encoding: 'Value' }],
          relationships: [], partitions: [],
        };
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data: { target, stats }, version: 0 } }));
      });
      host.onMessage(raw => {
        const message = JSON.parse(String(raw));
        if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target },
          primary ? { canReload: false, database: target.database } : { workspace: target });
        socket.send(JSON.stringify(message));
      });
    });
    await page.reload();
    await chooseModelAction(page, 'Storage metrics…');
    const dialog = page.getByRole('dialog', { name: 'Storage metrics' });
    await dialog.getByText('localhost:53001 / Example retail').waitFor();
    assert.equal(requests.length, 0);
    await dialog.getByRole('button', { name: 'Analyze' }).click();
    const rows = dialog.locator('tbody tr');
    await rows.first().waitFor();
    assert.deepEqual(requests, [{ expectedTarget: target }]);
    assert.match(await rows.first().textContent(), /Sales/);
    await dialog.getByRole('button', { name: 'Sort by Size' }).click();
    assert.match(await rows.first().textContent(), /Customer/);
    await dialog.getByRole('button', { name: 'Columns', exact: true }).click();
    await dialog.getByLabel('Filter metrics').fill('sales quantity');
    await dialog.getByRole('button', { name: 'Inspect Sales/Quantity' }).click();
    await page.getByRole('heading', { name: 'Quantity', exact: true }).waitFor();
    assert.equal(requests.length, 1);
    await page.getByText('No pending changes').waitFor();
  });
}

test('following another object keeps both drafts private, reviews them together and applies one undo step', async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const description = page.getByLabel('Description', { exact: true });
  const sales = join(model, 'tables', 'Sales.tmdl');
  const customer = join(model, 'tables', 'Customer.tmdl');
  const before = [await readFile(sales, 'utf8'), await readFile(customer, 'utf8')];
  const prompts = [];
  page.on('dialog', async dialog => { prompts.push(dialog.message()); await dialog.dismiss(); });
  await description.fill('Sales review note');
  await button('Customer').click();
  assert.deepEqual(prompts, [], 'browsing another object should not ask to discard the current draft');
  await page.getByRole('heading', { name: 'Customer', exact: true }).waitFor();
  await description.fill('Customer review note');
  await button('Back to Total Sales').click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Description"]')?.value === 'Sales review note');
  await page.keyboard.press('ControlOrMeta+s');
  const changes = page.getByRole('heading', { name: 'Review changes' });
  await changes.waitFor();
  await page.locator('.draft-review').getByText('Sales review note').waitFor();
  await page.locator('.draft-review').getByText('Customer review note').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-unsaved-draft'), 'true');
  await button('Apply all to session').click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  assert.equal(await page.locator('.step').count(), 1);
  assert.equal(await page.locator('html').getAttribute('data-unsaved-draft'), 'false');
  assert.equal(await readFile(sales, 'utf8'), before[0]);
  assert.equal(await readFile(customer, 'utf8'), before[1]);
  await button('Undo').click();
  await page.getByText('Undid last step', { exact: true }).waitFor();
  await button('Model editor').click();
  await description.waitFor();
  assert.notEqual(await description.inputValue(), 'Sales review note');
  await button('Review & save').click();
  await button('Redo').click();
  await page.getByText('Redid last step', { exact: true }).waitFor();
  await button('Save model').click();
  await page.getByText('Model saved', { exact: true }).waitFor();
  assert.match(await readFile(sales, 'utf8'), /Sales review note/);
  assert.match(await readFile(customer, 'utf8'), /Customer review note/);
});

test('applying several drafts rolls back a rejected write and keeps both editable', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const description = page.getByLabel('Description', { exact: true });
  await description.waitFor();
  const calls = [];
  let reject = true;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (['transaction.begin', 'transaction.commit', 'transaction.rollback', 'object.set', 'session.save'].includes(request.method))
        calls.push(request.method);
      if (request.method === 'object.set' && request.params.set.description === 'Second note' && reject) {
        reject = false;
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Fixture rejected second note.' } }));
      } else host.send(raw);
    });
  });
  await page.reload();
  await description.fill('First note');
  await button('Customer').click();
  await page.getByRole('heading', { name: 'Customer', exact: true }).waitFor();
  await description.fill('Second note');
  await button('Review & save').click();
  await button('Apply all and save').click();
  await page.getByText(/Fixture rejected second note/).waitFor();
  assert.deepEqual(calls, ['transaction.begin', 'object.set', 'object.set', 'transaction.rollback']);
  assert.equal(await page.locator('.draft-review ins').count(), 2);
  assert.equal(await page.locator('.step').count(), 0);
  await button('Apply all to session').click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  assert.deepEqual(calls.slice(-4), ['transaction.begin', 'object.set', 'object.set', 'transaction.commit']);
  assert.equal(await page.locator('.step').count(), 1);
});

test('a concurrent CLI change can be resolved one field at a time without dropping the remaining draft', async t => {
  const { page, model, desktop, env } = await openSample(t, 'qa-fixture');
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  const cli = resolve(desktop, '../../src/Tomix.Cli/bin/Debug/net10.0', process.platform === 'win32' ? 'Tomix.Cli.exe' : 'Tomix.Cli');
  const otherEdit = (field, value) => promisify(execFile)(cli, ['set', 'Sales/Total Sales', '--set', field + '=' + value, '--model', model], { env });
  const button = name => page.getByRole('button', { name, exact: true });
  const description = page.getByLabel('Description', { exact: true });
  const folder = page.getByLabel('Display folder', { exact: true });
  await description.fill('Desktop description');
  await folder.fill('Desktop folder');
  await button('Customer').click();
  await page.getByRole('heading', { name: 'Customer', exact: true }).waitFor();
  await otherEdit('description', 'CLI description');
  await button('Back to Total Sales').click();
  await page.getByText('Object changed in session', { exact: true }).waitFor();
  await button('Use session value').click();
  assert.equal(await description.inputValue(), 'CLI description');
  assert.equal(await folder.inputValue(), 'Desktop folder');
  await otherEdit('displayFolder', 'CLI folder');
  await page.getByText('CLI folder', { exact: true }).waitFor();
  await button('Keep my edit').click();
  assert.equal(await folder.inputValue(), 'Desktop folder');
  await button('Apply edits').click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  await page.keyboard.press('ControlOrMeta+s');
  await page.getByText('Model saved', { exact: true }).waitFor();
  const saved = await readFile(join(model, 'tables', 'Sales.tmdl'), 'utf8');
  assert.match(saved, /CLI description/);
  assert.match(saved, /displayFolder: Desktop folder/);
  assert.doesNotMatch(saved, /Desktop description|CLI folder/);
});

test('the explorer tests a background measure draft and keeps it available for editing', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByLabel('Name', { exact: true }).waitFor();
  await replaceEditorText(page, page, "SUM ( 'Sales'[Quantity] ) * 27");
  await button('Customer').click();
  await page.getByRole('heading', { name: 'Customer', exact: true }).waitFor();
  await button('Total Sales').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Test draft in DAX', exact: true }).click();
  await page.locator('.query-editor-pane .view-lines').filter({ hasText: /DEFINE.*Quantity.*27/s }).waitFor();
  await button('Model editor').click();
  await button('Back to Total Sales').click();
  await page.locator('.view-lines').filter({ hasText: /Quantity.*27/ }).waitFor();
  await button('Discard draft').click();
  await page.getByText('No pending changes').waitFor();
});

test('run options cap rows per tab, time one statement on demand and flag results from an earlier run', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const option = name => page.getByRole('menuitem', { name, exact: true });
  await page.getByLabel('Name', { exact: true }).waitFor();
  const target = { server: 'localhost:53001', database: 'Sample retail' };
  const queries = [];
  let profiles = 0;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statuses = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'session.status') statuses.add(request.id);
      if (request.method !== 'query.profile' && request.method !== 'query.run') return host.send(raw);
      queries.push(request);
      const envelope = { jsonrpc: '2.0', id: request.id };
      if (request.params.query === 'EVALUATE Missing') {
        socket.send(JSON.stringify({ ...envelope, error: { code: -32000, message: 'Unknown table' } }));
        return;
      }
      const data = { ...target, columns: [{ name: '[Result]' }], rows: [[queries.length]], durationMs: 141, truncated: false };
      const diagnostics = [];
      if (request.method === 'query.profile') {
        if (++profiles === 1) data.timings = { totalMs: 98, totalCpuMs: 63, formulaEngineMs: 31, storageEngineMs: 67,
          storageEngineCpuMs: 52, storageEngineQueryCount: 6, storageEngineCacheHits: 2 };
        else diagnostics.push({ code: 'TOMIX_QUERY_TRACE_UNAVAILABLE', message: '--trace could not capture server timings: Trace permission denied.' });
      }
      socket.send(JSON.stringify({ ...envelope, result: { data, diagnostics, version: 0 } }));
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target, workspace: target });
      socket.send(JSON.stringify(message));
    });
  });
  await page.reload();
  await button('Queries').click();
  await replaceEditorText(page, page, 'EVALUATE Sales;\nEVALUATE Customer');
  await button('Run options').click();
  await option('100 rows').click();
  const time = async () => {
    await button('Run options').click();
    await option('Run with server timings…').click();
    const dialog = page.getByRole('dialog', { name: 'Run with server timings?' });
    await dialog.getByText('localhost:53001 / Sample retail').waitFor();
    assert.equal(await dialog.locator('pre').textContent(), 'EVALUATE Customer');
    return dialog;
  };
  const review = await time();
  await review.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(queries.length, 0);
  await time();
  await button('Run with timings').click();
  const timings = page.getByRole('region', { name: 'Server timings' });
  await timings.getByText('98 ms', { exact: true }).waitFor();
  assert.deepEqual(queries[0].params, { query: 'EVALUATE Customer', maxRows: 100, expectedTarget: target });
  assert.equal(queries[0].method, 'query.profile');
  await timings.getByText('31 ms', { exact: true }).waitFor();
  await timings.getByText('67 ms', { exact: true }).waitFor();
  await time();
  await button('Run with timings').click();
  await page.getByText(/Trace permission denied/).waitFor();
  await page.getByRole('cell', { name: '2', exact: true }).waitFor();
  await replaceEditorText(page, page, 'EVALUATE Missing');
  await page.getByText('Query edited since run', { exact: true }).waitFor();
  await button('Run query').click();
  await page.getByText('Unknown table', { exact: true }).waitFor();
  await page.getByText('Previous results', { exact: true }).waitFor();
  await page.getByRole('cell', { name: '2', exact: true }).waitFor();
  assert.equal(queries[2].method, 'query.run');
  assert.equal(queries[2].params.maxRows, 100);
  await button('New query').click();
  await replaceEditorText(page, page, 'EVALUATE {3}');
  await button('Run query').click();
  await page.getByRole('cell', { name: '4', exact: true }).waitFor();
  assert.equal(queries[3].method, 'query.run');
  assert.equal(queries[3].params.maxRows, 1000);
  assert.equal(await timings.count(), 0);
});

test('clearing an explorer search reveals the selected field in the expanded tree on a small screen', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.setViewportSize({ width: 800, height: 540 });
  await page.getByLabel('Name', { exact: true }).waitFor();
  const search = page.getByLabel('Search objects', { exact: true });
  await search.fill('Sales vs Target');
  await search.press('Enter');
  await page.getByRole('heading', { name: 'Sales vs Target', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await page.waitForFunction(() => {
    const tree = document.querySelector('.tree-scroll')?.getBoundingClientRect();
    const item = document.querySelector('.tree-scroll .selected')?.getBoundingClientRect();
    return tree && item && item.top >= tree.top - 1 && item.bottom <= tree.bottom + 1;
  }, null, { timeout: 2500 });
  assert.equal(await page.locator('.topbar').evaluate(el => el.scrollWidth > el.clientWidth), false);
});

test('keyboard reference is searchable, protects typing and opens from Help, actions and the editor', async t => {
  const { page, app } = await openSample(t, 'qa-fixture');
  const description = page.getByLabel('Description', { exact: true });
  await description.waitFor();
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await description.focus();
  await page.keyboard.type('?');
  assert.equal(await help.count(), 0);
  await page.getByRole('button', { name: 'Model editor', exact: true }).click();
  await page.keyboard.press('?');
  await help.waitFor();
  const filter = help.getByRole('searchbox');
  await filter.fill('run cursor');
  await help.getByText('Run statement at cursor').waitFor();
  assert.equal(await help.locator('kbd').count(), 1);
  await page.keyboard.press('ControlOrMeta+t');
  assert.equal(await page.getByRole('tab', { name: 'Query 2' }).count(), 0);
  await page.keyboard.press('Escape');
  await help.waitFor({ state: 'hidden' });
  await page.keyboard.press('ControlOrMeta+Shift+p');
  const actions = page.getByRole('combobox', { name: 'Search actions' });
  await actions.fill('keyboard shortcuts');
  await actions.press('Enter');
  await help.waitFor();
  await help.getByRole('button', { name: 'Close' }).click();
  await page.keyboard.press('ControlOrMeta+t');
  const active = name => page.getByRole('tab', { name, selected: true }).waitFor();
  await active('Query 2');
  await replaceEditorText(page, page, 'EVALUATE { 123 }');
  await page.keyboard.press('Control+Shift+Tab');
  await active('Query 1');
  await page.keyboard.press('Control+Tab');
  await active('Query 2');
  await page.locator('.view-lines').filter({ hasText: '123' }).waitFor();
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.monaco-editor')));
  // Electron may be running in the background on the test machine.
  await app.evaluate(({ Menu, BrowserWindow, app }) => {
    const win = BrowserWindow.getAllWindows()[0];
    app.emit('browser-window-focus', {}, win);
    const item = Menu.getApplicationMenu().getMenuItemById('shortcut-help');
    if (!item.enabled) throw new Error('Keyboard shortcuts disabled for editor window');
    item.click(undefined, win);
  });
  await help.waitFor();
  assert.equal(await filter.inputValue(), '');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Model editor', exact: true }).click();
  assert.ok((await description.inputValue()).includes('?'));
});

test('creating a measure leaves the draft on another table private and editable', async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  const selectTable = name => page.locator('.table-row').getByRole('button', { name, exact: true });
  await page.getByLabel('Description', { exact: true }).waitFor();
  await selectTable('Sales').click();
  await page.getByRole('heading', { name: 'Table data' }).waitFor();
  const description = page.getByLabel('Description', { exact: true });
  await description.fill('Sales review pending');
  await selectTable('Customer').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New measure' }).click();
  const create = page.getByRole('dialog', { name: 'New measure' });
  await create.getByLabel('Name', { exact: true }).fill('Distinct customers');
  await replaceEditorText(page, create, "DISTINCTCOUNT('Customer'[CustomerID])");
  await create.getByRole('button', { name: 'Create measure' }).click();
  await page.getByRole('heading', { name: 'Distinct customers' }).waitFor();
  await page.keyboard.press('ControlOrMeta+s');
  await page.locator('.draft-review').getByText('Sales review pending').waitFor();
  assert.doesNotMatch(await readFile(join(model, 'tables', 'Customer.tmdl'), 'utf8'), /Distinct customers/);
  assert.doesNotMatch(await readFile(join(model, 'tables', 'Sales.tmdl'), 'utf8'), /Sales review pending/);
  await selectTable('Sales').click();
  await page.getByRole('heading', { name: 'Table data' }).waitFor();
  assert.equal(await description.inputValue(), 'Sales review pending');
  await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
  assert.notEqual(await description.inputValue(), 'Sales review pending');
});

test('applying a rename with a dependent DAX draft lets the session rewrite its references', async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const sales = join(model, 'tables', 'Sales.tmdl');
  await page.getByRole('heading', { name: 'Total Sales', exact: true }).waitFor();
  await page.getByLabel('Name', { exact: true }).fill('Sales amount');
  await page.getByLabel('Description', { exact: true }).fill('Gross sales amount');
  await page.keyboard.press('ControlOrMeta+p');
  const search = page.getByRole('combobox', { name: 'Search objects' });
  await search.fill('sales per customer');
  await search.press('Enter');
  await page.getByRole('heading', { name: 'Sales Per Customer', exact: true }).waitFor();
  await replaceEditorText(page, page, 'DIVIDE ( [Total Sales], [Customer Count], 0 )');
  await button('Review & save').click();
  await button('Apply all to session').click();
  const error = page.locator('.banner.error[role=alert]');
  await page.getByText('Applied to session', { exact: true }).or(error).first().waitFor();
  assert.deepEqual(await error.allTextContents(), []);
  assert.equal(await page.locator('.step').count(), 1);
  assert.match(await readFile(sales, 'utf8'), /measure 'Total Sales'/);
  const applied = await page.locator('.step-diff ins').allTextContents();
  assert.ok(applied.includes('Gross sales amount'));
  assert.ok(applied.some(text => text.includes('[Sales amount]')), 'The diff should show the rewritten DAX');
  await button('Undo').click();
  await page.getByText('Undid last step', { exact: true }).waitFor();
  await button('Redo').click();
  await page.getByText('Redid last step', { exact: true }).waitFor();
  await button('Save model').click();
  await page.getByText('Model saved', { exact: true }).waitFor();
  const after = await readFile(sales, 'utf8');
  assert.match(after, /measure 'Sales amount'/);
  assert.match(after, /Gross sales amount/);
  assert.match(after, /DIVIDE\s*\(\s*\[Sales amount\],\s*\[Customer Count\],\s*0\s*\)/i);
});

test('a table and its measure can be renamed together in one step', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const title = name => page.getByRole('heading', { name, exact: true }).waitFor();
  const name = page.getByLabel('Name', { exact: true });
  await title('Total Sales');
  await button('Go to table Sales').click();
  await title('Sales');
  await name.fill('Sales ledger');
  await button('Back to Total Sales').click();
  await title('Total Sales');
  await name.fill('Sales amount');
  await button('Review & save').click();
  await button('Apply all to session').click();
  const error = page.locator('.banner.error[role=alert]');
  await page.getByText('Applied to session', { exact: true }).or(error).first().waitFor();
  assert.deepEqual(await error.allTextContents(), []);
  assert.equal(await page.locator('.step').count(), 1);
  await button('Model editor').click();
  await title('Sales amount');
  await button('Go to table Sales ledger').click();
  await title('Sales ledger');
  await button('Review & save').click();
  await button('Undo').click();
  await page.getByText('Undid last step', { exact: true }).waitFor();
  await button('Model editor').click();
  await title('Sales');
});

test('model tabs keep edited objects, replace previews and retain Monaco undo without dropping closed drafts', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const tree = page.locator('.explorer');
  const row = name => tree.getByRole('button', { name, exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const tabs = page.getByRole('tablist', { name: 'Open model objects' });
  const active = name => tabs.getByRole('tab', { name, selected: true, exact: true }).waitFor();
  const description = page.getByLabel('Description', { exact: true });
  await description.waitFor();
  assert.equal(await tabs.count(), 0, 'single previews do not take a row');
  await replaceEditorText(page, page, '987654321');
  await active('Total Sales');
  await row('Customer').click();
  await active('Customer');
  await row('Sales').click();
  await active('Sales');
  assert.equal(await tabs.getByRole('tab').count(), 2);
  assert.equal(await tabs.getByRole('tab', { name: 'Customer' }).count(), 0);
  await page.keyboard.press('Control+Shift+Tab');
  await active('Total Sales');
  await page.locator('.view-lines').filter({ hasText: '987654321' }).waitFor();
  await page.waitForFunction(() => !!document.activeElement?.closest('.monaco-editor'), null, { timeout: 2000 });
  await page.keyboard.press('ControlOrMeta+z');
  await page.locator('.view-lines').filter({ hasText: 'SUM' }).waitFor();
  await page.keyboard.press('ControlOrMeta+y');
  await page.locator('.view-lines').filter({ hasText: '987654321' }).waitFor();
  await page.keyboard.press('Control+Tab');
  await active('Sales');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'tab', null, { timeout: 2000 });
  await row('Customer').dblclick();
  await active('Customer');
  await row('Sales').click();
  await active('Sales');
  assert.equal(await tabs.getByRole('tab').count(), 3);
  await tabs.getByRole('tab', { name: 'Customer' }).click();
  await tabs.getByRole('tab', { name: 'Customer' }).press('Home');
  await active('Total Sales');
  await button('Close tab Total Sales').click();
  await active('Customer');
  assert.equal(await page.locator('html').getAttribute('data-unsaved-draft'), 'true');
  await row('Total Sales').click();
  await page.locator('.view-lines').filter({ hasText: '987654321' }).waitFor();
  await button('Discard draft').click();
  await page.locator('.view-lines').filter({ hasText: 'SUM' }).waitFor();
});

test('quick access runs actions on the highlighted object and preserves the search when backing out', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const box = page.getByRole('dialog', { name: 'Quick access' });
  const input = box.getByRole('combobox');
  await page.keyboard.press('ControlOrMeta+p');
  await input.fill('sales');
  await input.press('ArrowDown');
  const current = box.getByRole('option', { selected: true });
  const prior = await current.textContent();
  await input.press('ControlOrMeta+k');
  await box.getByRole('listbox', { name: /^Actions for / }).waitFor();
  await input.fill('copy');
  await input.press('Escape');
  assert.equal(await input.inputValue(), 'sales');
  assert.equal(await current.textContent(), prior);
  await input.fill('Customer');
  await box.getByRole('button', { name: 'Actions for Customer', exact: true }).click();
  assert.equal(await box.getByRole('option', { name: 'Refresh table' }).count(), 0, 'local model has no server');
  await input.fill('preview dax');
  await input.press('Enter');
  await page.getByRole('tab', { name: 'Customer · Preview', exact: true }).waitFor();
  const lines = page.locator('.query-editor-pane .view-lines');
  await lines.filter({ hasText: 'SAMPLE' }).waitFor();
  await page.keyboard.press('ControlOrMeta+p');
  await input.fill('customer country');
  await input.press('ControlOrMeta+k');
  await input.fill('insert');
  await input.press('Enter');
  await lines.filter({ hasText: '[Country]' }).waitFor();
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForFunction(() => !document.querySelector('.query-editor-pane .view-lines').innerText.includes('[Country]'));
  await page.getByRole('button', { name: 'Model editor', exact: true }).click();
  await page.getByRole('heading', { name: 'Total Sales', exact: true }).waitFor();
});

test('Int64 query keys stay exact through sorting, clipboard, CSV and comparison', async t => {
  const { page, app, model } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Name', { exact: true }).waitFor();
  const csv = join(model, 'keys.csv');
  await app.evaluate(({ dialog, clipboard }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    clipboard.writeText = text => { globalThis.queryClipboard = text; };
  }, csv);
  const target = { server: 'Design', database: 'Sandbox' };
  let queries = 0;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statuses = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'session.status') statuses.add(request.id);
      if (request.method !== 'query.run') return host.send(raw);
      const data = { ...target, columns: [{ name: 'ID' }, { name: 'Value' }],
        rows: [['high', ++queries === 1 ? 'low' : 'high'], ['low', 'negative'], [2, 0]], truncated: false };
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data, version: 0 } })
        .replaceAll('"high"', '9007199254740993').replaceAll('"low"', '9007199254740992')
        .replaceAll('"negative"', '-9223372036854775808'));
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target, workspace: target });
      socket.send(JSON.stringify(message));
    });
  });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Queries').click();
  await button('Run query').click();
  const grid = page.getByRole('region', { name: 'Query results' });
  await button('Sort by ID').click();
  assert.deepEqual(await grid.locator('tbody tr td:first-of-type').allTextContents(),
    ['2', '9007199254740992', '9007199254740993']);
  await grid.getByRole('cell', { name: '9007199254740993', exact: true }).click();
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('ControlOrMeta+c');
  await grid.getByText('Selection copied').waitFor();
  assert.equal(await app.evaluate(() => globalThis.queryClipboard), '9007199254740992\n9007199254740993');
  await button('Export CSV').click();
  await grid.getByText('Exported 3 rows').waitFor();
  assert.equal(await readFile(csv, 'utf8'),
    '\uFEFFID,Value\r\n2,0\r\n9007199254740992,-9223372036854775808\r\n9007199254740993,9007199254740992\r\n');
  await button('Pin result').click();
  await button('Run query').click();
  await button('Compare results').click();
  const comparison = page.getByRole('dialog', { name: 'Compare results' });
  await comparison.getByLabel('Match rows by').selectOption({ label: 'ID' });
  await comparison.getByText('1 changed', { exact: true }).waitFor();
  await comparison.getByText('2 unchanged', { exact: true }).waitFor();
  await comparison.getByText('+1', { exact: true }).waitFor();
});

test('a pinned result compares across tabs and retained runs by key, independent of filters and column order', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  await page.getByLabel('Description', { exact: true }).waitFor();
  const target = { server: 'powerbi://api.powerbi.com/v1.0/myorg/Sample%20workspace', database: 'Sales mirror' };
  let queries = 0;
  await page.routeWebSocket(url => url.pathname === '/ws', socket => {
    const host = socket.connectToServer();
    const statuses = new Set();
    socket.onMessage(raw => {
      const request = JSON.parse(String(raw));
      if (request.method === 'session.status') statuses.add(request.id);
      if (request.method !== 'query.run') return host.send(raw);
      queries++;
      const data = { ...target, columns: [{ name: 'Customer[City]' }, { name: '[Orders]' }],
        rows: [['Oslo', 2], ['København', 12], ['Paris', null]], durationMs: 16, truncated: false };
      if (queries === 2) Object.assign(data, {
        columns: data.columns.reverse(), rows: [[12, 'København'], [5, 'Oslo'], [8, 'Madrid']], durationMs: 9 });
      if (queries === 3) Object.assign(data, { truncated: true, rows: [['Paris', 4], ['Paris', 8]] });
      if (queries === 4) Object.assign(data, { columns: [{ name: '[Amount]' }], rows: [[99]] });
      if (queries === 5) Object.assign(data, {
        database: 'Other mirror', rows: [['Oslo', '2'], ['København', 12], ['Paris', null]] });
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { data, version: 0 } }));
    });
    host.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (statuses.delete(message.id)) Object.assign(message.result.data, { dataTarget: target, workspace: target });
      socket.send(JSON.stringify(message));
    });
  });
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  const comparison = page.getByRole('dialog', { name: 'Compare results' });
  await button('Queries').click();
  const destination = page.getByRole('group', { name: 'Query connection' });
  await destination.filter({ hasText: /Sample workspace/ }).waitFor();
  assert.match(await destination.innerText(), /Sample workspace/);
  assert.match(await destination.innerText(), /Sales mirror/);
  assert.ok((await destination.getAttribute('title')).includes(target.server));
  await page.keyboard.press('ControlOrMeta+p');
  const box = page.getByRole('dialog', { name: 'Quick access' });
  await box.getByRole('combobox').fill('Customer');
  await box.getByRole('combobox').press('ControlOrMeta+k');
  await box.getByRole('option', { name: 'Refresh table', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await button('Run query').click();
  await page.getByRole('cell', { name: 'Oslo', exact: true }).waitFor();
  await page.getByLabel('Filter results').fill('Oslo');
  await button('Pin result').click();
  await button('New query').click();
  await replaceEditorText(page, page, "EVALUATE VALUES('Customer'[City])");
  await button('Run query').click();
  await page.getByRole('cell', { name: 'Madrid', exact: true }).waitFor();
  await button('Compare results').click();
  await comparison.getByLabel('Match rows by').selectOption({ label: 'Customer[City]' });
  for (const label of ['1 changed', '1 added', '1 removed', '1 unchanged']) {
    await comparison.getByText(label, { exact: true }).waitFor();
  }
  const oslo = comparison.getByRole('row').filter({ hasText: 'Oslo' });
  assert.equal(await oslo.locator('del').textContent(), '2');
  assert.equal(await oslo.locator('ins').textContent(), '5');
  await oslo.getByText('+3', { exact: true }).waitFor();
  await comparison.getByRole('checkbox', { name: 'Show unchanged rows' }).check();
  await comparison.getByRole('row').filter({ hasText: 'København' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(queries, 2, 'comparison must never re-run DAX');
  await button('Run query').click();
  await page.getByText('2 rows · truncated', { exact: true }).waitFor();
  await button('Compare results').click();
  await comparison.getByText(/truncated/i).waitFor();
  await comparison.getByLabel('Match rows by').selectOption({ label: 'Customer[City]' });
  await comparison.getByText(/duplicate keys/i).waitFor();
  await button('Close').click();
  await button('Run query').click();
  await page.getByRole('cell', { name: '99', exact: true }).waitFor();
  await button('Compare results').click();
  await comparison.getByText(/different columns/i).waitFor();
  await button('Close').click();
  await replaceEditorText(page, page, Array.from({ length: 11 }, (_, i) => 'EVALUATE { ' + i + ' }').join(';\n'));
  await button('Run all (11)').click();
  await button('Result 11').waitFor();
  assert.equal(queries, 15);
  await button('Compare results').click();
  await comparison.getByText(/different connections/i).waitFor();
  await comparison.getByText('1 changed', { exact: true }).waitFor();
  await comparison.getByText('2 unchanged', { exact: true }).waitFor();
  await comparison.getByLabel('Match rows by').selectOption({ label: '[Orders]' });
  await comparison.getByText(/blank or non-scalar keys/i).waitFor();
  await button('Close').click();
  await page.getByLabel('Recent query results').selectOption('1');
  await button('Unpin result').waitFor();
  await page.getByRole('tab', { name: 'Query 1', exact: true }).click();
  assert.equal(await page.getByLabel('Filter results').inputValue(), 'Oslo');
  await button('Unpin result').click();
  await page.getByRole('tab', { name: 'Query 2', exact: true }).click();
  assert.equal(await button('Compare results').count(), 0);
  assert.equal(await page.locator('option[value="1"]').count(), 0);
});

test('the inspector reverts one field at a time and shows the remaining draft in review', async t => {
  const { page, app } = await openSample(t, 'qa-fixture');
  const label = name => page.getByLabel(name, { exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const description = label('Description');
  const hidden = label('Is hidden');
  await description.waitFor();
  const original = await description.inputValue();
  const checked = await hidden.isChecked();
  const review = button('Review & save');
  assert.equal(await review.evaluate(node => node.classList.contains('primary')), false);
  await description.fill('A new description with a single field reset');
  await hidden.click();
  await replaceEditorText(page, page, 'SUM ( Sales[Amount] ) * 2');
  await button('Revert Description').click();
  assert.equal(await description.inputValue(), original);
  assert.equal(await hidden.isChecked(), !checked);
  assert.equal(await review.evaluate(node => node.classList.contains('primary')), true);
  await button('Revert Is hidden').click();
  assert.equal(await hidden.isChecked(), checked);
  await page.locator('.view-lines').filter({ hasText: '* 2' }).waitFor();
  await review.click();
  const diff = page.locator('.draft-review .diff');
  assert.equal(await diff.count(), 1);
  assert.equal(await diff.locator('ins').textContent(), 'SUM ( Sales[Amount] ) * 2');
  await button('Model editor').click();
  await button('Revert Expression').click();
  await page.getByText('No pending changes', { exact: true }).waitFor();
  assert.equal(await review.evaluate(node => node.classList.contains('primary')), false);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(880, 660));
  await button('Quick access').click();
  await page.getByRole('dialog', { name: 'Quick access' }).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('.topbar').evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await page.locator('.model-sheet').evaluate(el => el.scrollWidth <= el.clientWidth));
});

test('Changes compares multiline expressions in a read-only diff before and after applying a draft', async t => {
  const { page, model } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const sales = join(model, 'tables', 'Sales.tmdl');
  const saved = await readFile(sales, 'utf8');
  await page.getByLabel('Description', { exact: true }).waitFor();
  await button('Sales vs Target').click();
  await page.getByRole('heading', { name: 'Sales vs Target', exact: true }).waitFor();
  await replaceEditorText(page, page, 'VAR Revised = SUM ( Sales[Amount] )\nRETURN\n    Revised * 0.9');
  await button('Review & save').click();
  const review = page.getByRole('region', { name: 'Save destination' });
  assert.ok((await review.innerText()).includes('qa-fixture'));
  const viewer = page.getByRole('dialog', { name: 'Compare expression' });
  const open = button('Compare Expression for Sales/Sales vs Target');
  await open.click();
  await viewer.locator('.monaco-diff-editor .view-lines').filter({ hasText: /Revised/ }).last().waitFor();
  await viewer.getByText(/\d+ changed (block|blocks)/).waitFor();
  await viewer.getByText('Draft', { exact: true }).waitFor();
  await viewer.locator('.modified .monaco-editor').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('do not write');
  await viewer.getByRole('button', { name: 'Close' }).click();
  assert.ok((await page.locator('.draft-review ins').innerText()).includes('Revised * 0.9'));
  await button('Model editor').click();
  await page.locator('.monaco-editor').click();
  await page.keyboard.press('ControlOrMeta+z');
  await page.locator('.view-lines').filter({ hasText: 'MonthlyTotal' }).waitFor();
  await page.keyboard.press('ControlOrMeta+y');
  await page.locator('.view-lines').filter({ hasText: 'Revised' }).waitFor();
  await button('Review & save').click();
  await button('Apply to session').click();
  await page.getByText('Applied to session', { exact: true }).waitFor();
  await page.locator('.step-diff summary').click();
  await open.click();
  await viewer.getByText('Applied', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'hidden' });
  await button('Undo').click();
  await page.getByText('Undid last step', { exact: true }).waitFor();
  assert.equal(await readFile(sales, 'utf8'), saved);
});

test('dependencies distinguish private drafts from the applied session until the edit is applied', async t => {
  const { page } = await openSample(t, 'qa-fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const deps = page.locator('.dependencies');
  const scope = container => container.getByText('Excludes drafts', { exact: true });
  const amount = deps.getByText("'Sales'[Amount]", { exact: true });
  await page.getByLabel('Description', { exact: true }).waitFor();
  await amount.waitFor();
  assert.equal(await scope(deps).count(), 0);

  await replaceEditorText(page, page, 'COUNTROWS ( Sales )');
  await button('Revert Expression').waitFor();
  assert.ok(await scope(deps).isVisible(), 'editing a draft leaves the dependency list on the applied version');
  await button('View graph').click();
  const graph = page.getByRole('dialog', { name: 'Dependency graph' });
  await scope(graph).waitFor();
  await graph.getByText("'Sales'[Amount]", { exact: true }).click();
  const usage = page.getByRole('region', { name: 'Column workspace' });
  await scope(usage).waitFor();
  const reference = usage.locator('.column-reference').filter({ hasText: 'Total Sales' });
  const expand = reference.locator('button[aria-expanded]');
  if (await expand.getAttribute('aria-expanded') === 'false') await expand.click();
  await reference.locator('pre').filter({ hasText: 'SUM ( Sales[Amount] )' }).waitFor();

  await page.getByRole('tab', { name: 'Total Sales', exact: true }).click();
  await button('Apply edits').click();
  await button('Test measure').waitFor();
  await scope(deps).waitFor({ state: 'detached' });
  await amount.waitFor({ state: 'detached' });
  await button('View graph').click();
  await graph.waitFor();
  assert.equal(await scope(graph).count(), 0);
  assert.equal(await graph.getByText("'Sales'[Amount]", { exact: true }).count(), 0);
});
