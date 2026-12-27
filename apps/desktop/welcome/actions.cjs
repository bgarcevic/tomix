const byId = id => document.getElementById(id);
const state = byId('state');
const error = byId('error');
let busy = false;
let picker;
let workspaceId;
let pickedDatabase = false;
const server = byId('server');
const database = byId('database');

const appearance = byId('appearance');
function showAppearance(mode) {
  document.documentElement.dataset.theme = mode;
  const label = mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  appearance.setAttribute('aria-label', label);
  appearance.title = label;
}
window.tomixAppearance.onChange(showAppearance);
showAppearance(window.tomixAppearance.get());
appearance.onclick = async () => {
  try {
    const mode = window.tomixAppearance.get() === 'dark' ? 'light' : 'dark';
    await window.tomixAppearance.set(mode);
  } catch {
    showError('Tomix could not save your appearance preference.');
  }
};

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}
function showPanel(panel) {
  closePicker();
  for (const id of ['home', 'remote']) byId(id).hidden = id !== panel;
  showError('');
  if (panel === 'remote') {
    byId('server').focus();
    void readDesktopSessions();
    void readAccount();
  } else {
    accountRead++;
    byId('open-local').focus();
  }
}
async function perform(label, work) {
  if (busy) return;
  closePicker();
  busy = true;
  showError('');
  state.textContent = label;
  document.body.setAttribute('aria-busy', 'true');
  const start = Date.now();
  const timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - start) / 1000);
    byId('elapsed').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }, 1000);
  const controls = [...document.querySelectorAll('main :is(button,input,select):not(:disabled)')];
  for (const control of controls) control.disabled = true;
  try { await work(); return true; }
  catch (reason) { showError(reason.message); return false; }
  finally {
    for (const control of controls) control.disabled = false;
    clearInterval(timer);
    byId('elapsed').textContent = '';
    document.body.removeAttribute('aria-busy');
    state.textContent = 'No model open';
    busy = false;
    syncDesktopControls();
    byId('browse-models').disabled = !server.value.trim();
  }
}
async function request(action, fields) {
  const result = await window.tomixWorkspace.connection(action, fields);
  if (result.error) throw new Error(result.error);
  return result.data;
}
const desktopSession = byId('desktop-session');
let desktopInstances = [];
let scanning = false;
function syncDesktopControls() {
  byId('desktop-refresh').disabled = scanning || busy;
  desktopSession.disabled = byId('desktop-open').disabled = scanning || busy || !desktopInstances.length;
}
async function readDesktopSessions() {
  if (scanning) return;
  const previous = desktopSession.value;
  scanning = true;
  syncDesktopControls();
  const status = byId('desktop-status');
  status.textContent = 'Looking for Power BI Desktop sessions…';
  try {
    const { supported, instances } = await request('desktop-sessions');
    desktopInstances = instances;
    desktopSession.replaceChildren(...instances.map(({ endpoint, reportName }) =>
      new Option(reportName ? reportName + ' · ' + endpoint : endpoint, endpoint)));
    if (instances.some(instance => instance.endpoint === previous)) desktopSession.value = previous;
    byId('desktop-choice').hidden = !instances.length;
    byId('desktop-refresh').hidden = !supported;
    status.textContent = !supported ? 'Local Power BI Desktop sessions are available on Windows.'
      : instances.length ? '' : 'Open a report in Power BI Desktop, then refresh sessions.';
  } catch (reason) {
    desktopInstances = [];
    byId('desktop-choice').hidden = true;
    byId('desktop-refresh').hidden = false;
    status.textContent = 'Could not find local sessions. ' + reason.message;
  } finally {
    scanning = false;
    syncDesktopControls();
  }
}
async function recents(action = 'list', value) {
  try {
    const { items, enabled } = await window.tomixWorkspace.recent(action, value);
    byId('recent-choice').hidden = false;
    byId('remember-models').checked = enabled;
    byId('recent').hidden = !items.length;
    const list = byId('recent-list');
    list.replaceChildren();
    for (const { id, name, display } of items) {
      const row = document.createElement('li');
      const open = document.createElement('button');
      open.title = display;
      open.setAttribute('aria-label', 'Reopen ' + name);
      open.className = 'recent-model';
      const title = document.createElement('strong');
      title.textContent = name;
      const location = document.createElement('span');
      location.textContent = display;
      open.append(title, location);
      open.onclick = () => perform('Opening ' + name + '…', () => window.tomixWorkspace.recent('open', id));
      const remove = document.createElement('button');
      remove.title = 'Remove ' + name + ' from recent models';
      remove.setAttribute('aria-label', remove.title);
      remove.className = 'remove-recent';
      remove.textContent = '×';
      remove.onclick = () => recents('remove', id);
      row.append(open, remove);
      list.append(row);
    }
  } catch {
    if (action !== 'list') {
      showError('Could not update the recent model list.');
      void recents();
    }
  }
}
byId('remember-models').onchange = event => recents('enabled', event.target.checked);
byId('recent-clear').onclick = () => recents('clear');
void recents();
window.addEventListener('focus', () => { if (!busy) void recents(); });

const dropHint = byId('drop-hint');
window.addEventListener('dragover', event => {
  event.preventDefault();
  const valid = !busy && !byId('home').hidden && event.dataTransfer.types.includes('Files');
  event.dataTransfer.dropEffect = valid ? 'copy' : 'none';
  dropHint.hidden = !valid;
});
window.addEventListener('dragleave', event => { if (!event.relatedTarget) dropHint.hidden = true; });
window.addEventListener('drop', event => {
  event.preventDefault();
  dropHint.hidden = true;
  if (busy || byId('home').hidden) return;
  const files = event.dataTransfer.files;
  if (files.length !== 1) return showError('Drop one model file or folder at a time.');
  void perform('Opening ' + files[0].name + '…', () => window.tomixWorkspace.dropModel(files[0]));
});
window.tomixWorkspace.onChooseLocal(() => {
  if (busy) return;
  if (byId('home').hidden) showPanel('home');
  byId('open-local').click();
});
window.tomixWorkspace.onError(showError);
window.tomixWorkspace.onShowConnections(() => { if (!busy) showPanel('remote'); });
window.tomixWorkspace.onShowHome(() => { if (!busy) showPanel('home'); });
for (const button of document.querySelectorAll('[data-panel]')) {
  button.onclick = () => showPanel(button.dataset.panel);
}
for (const button of document.querySelectorAll('[data-back]')) {
  button.onclick = () => {
    const previous = button.closest('section').id;
    showPanel('home');
    document.querySelector('[data-panel="' + previous + '"]').focus();
  };
}
byId('open-local').onclick = async () => {
  await perform('Opening model…', () => window.tomixWorkspace.openModel());
  byId('open-local').focus();
};
byId('desktop-refresh').onclick = readDesktopSessions;
byId('desktop-open').onclick = () => {
  const session = desktopInstances.find(instance => instance.endpoint === desktopSession.value);
  if (session) void perform('Opening Power BI Desktop session…', () => request('desktop-open', {
    endpoint: session.endpoint, database: session.database,
  }));
};
let accountRead = 0;
let checkingAccount = false;
let lastAccount;
function showAccount(message, loginLabel, switchLabel, retry = false) {
  byId('auth-status').textContent = message;
  for (const [id, label] of [['login', loginLabel], ['switch-account', switchLabel]]) {
    byId(id).hidden = !label;
    if (label) byId(id).textContent = label;
  }
  byId('auth-retry').hidden = !retry;
}
function clearCatalogSelection() {
  closePicker();
  if (workspaceId) {
    server.value = '';
    serverChanged();
  } else if (pickedDatabase) {
    database.value = '';
    pickedDatabase = false;
  }
}
async function readAccount(background = false) {
  if (background && checkingAccount) return;
  const read = ++accountRead;
  checkingAccount = true;
  if (!background) showAccount('Checking Microsoft account…', null, 'Choose account');
  try {
    const data = await request('auth-status');
    if (read !== accountRead) return;
    if (typeof data?.authenticated !== 'boolean') throw new Error('No account status was returned.');
    const { account, tenantId, authenticated, expired, requiresInteraction } = data;
    if (lastAccount && (lastAccount.account !== account || lastAccount.tenantId !== tenantId)) clearCatalogSelection();
    lastAccount = { account, tenantId };
    if (expired || requiresInteraction) {
      const message = expired ? (account ? 'Sign-in expired for ' + account : 'Sign-in expired')
        : (account ? 'Sign in again to continue as ' + account : 'Sign in again to continue');
      showAccount(message, 'Sign in again', 'Switch account');
    } else if (authenticated) {
      showAccount(account ? 'Signed in as ' + account : 'Signed in', null, 'Switch account');
    } else {
      showAccount('Signed out', 'Sign in with Microsoft');
    }
  } catch (reason) {
    if (read === accountRead) showAccount('Could not check Microsoft account. ' + reason.message, null, 'Choose account', true);
  } finally {
    if (read === accountRead) checkingAccount = false;
  }
}
async function signIn(action) {
  if (busy) return;
  accountRead++;
  const success = await perform('Signing in through your browser…', () => request(action, { server: server.value }));
  if (success) clearCatalogSelection();
  if (!byId('remote').hidden) await readAccount();
}
byId('login').onclick = () => signIn('login');
byId('switch-account').onclick = () => signIn('switch-account');
byId('auth-retry').onclick = () => readAccount();
window.addEventListener('focus', () => {
  if (!busy && !byId('remote').hidden) void readAccount(true);
});
function serverChanged() {
  workspaceId = undefined;
  database.value = '';
  pickedDatabase = false;
  byId('browse-models').disabled = !server.value.trim();
  showError('');
  closePicker();
}
server.oninput = serverChanged;
database.oninput = () => { pickedDatabase = false; closePicker(); showError(''); };

function closePicker() {
  if (!picker) return;
  if (picker.loading) void request('cancel-browse').catch(() => {});
  byId('browse-' + picker.kind).setAttribute('aria-expanded', 'false');
  byId('picker').hidden = true;
  byId('picker-results').replaceChildren();
  picker = undefined;
}

function renderResults() {
  const { kind, items, hiddenCount, workspaceCounts } = picker;
  const filter = byId('picker-filter').value.trim().toLocaleLowerCase();
  const matches = items.filter(item => item.name.toLocaleLowerCase().includes(filter) ||
    (kind === 'workspaces' && item.id.toLowerCase().includes(filter)));
  const results = document.createDocumentFragment();
  for (const item of matches) {
    const option = document.createElement('button');
    option.type = 'button';
    option.textContent = item.name;
    if (workspaceCounts?.get(item.name.toLocaleLowerCase()) > 1) {
      const id = document.createElement('small');
      id.textContent = item.id;
      option.append(id);
    }
    option.onclick = () => {
      if (kind === 'workspaces') {
        server.value = item.server;
        serverChanged();
        workspaceId = item.id;
        void browse('models');
      } else {
        database.value = item.name;
        pickedDatabase = true;
        closePicker();
        database.focus();
      }
    };
    const row = document.createElement('li');
    row.append(option);
    results.append(row);
  }
  byId('picker-results').replaceChildren(results);
  let summary;
  if (!items.length) {
    summary = kind === 'workspaces'
      ? 'No XMLA-capable workspaces found. You can enter a server directly.'
      : 'No semantic models were returned by this server.';
  } else if (!matches.length) {
    summary = 'No matching ' + kind + '.';
  } else {
    const count = matches.length;
    summary = count + ' ' + (count === 1 ? kind.slice(0, -1) : kind);
  }
  if (hiddenCount) summary += ' · ' + hiddenCount + (hiddenCount === 1 ? ' workspace has' : ' workspaces have') + ' no XMLA capacity.';
  byId('picker-status').textContent = summary;
}

async function browse(kind) {
  if (busy) return;
  const button = byId('browse-' + kind);
  if (picker?.kind === kind) { closePicker(); button.focus(); return; }
  if (kind === 'models' && !server.reportValidity()) return;
  closePicker();
  showError('');
  const current = picker = { kind, items: [], loading: true };
  const panel = byId('picker');
  panel.setAttribute('aria-label', kind === 'workspaces' ? 'Workspace picker' : 'Model picker');
  button.parentElement.after(panel);
  button.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
  const filter = byId('picker-filter');
  filter.value = '';
  filter.setAttribute('aria-label', 'Filter ' + kind);
  filter.placeholder = 'Filter ' + kind;
  byId('picker-error').hidden = true;
  byId('picker-status').textContent = 'Loading ' + kind + '…';
  filter.focus();
  try {
    const result = await request(kind, kind === 'models' ? { server: server.value.trim(), workspaceId } : {});
    if (picker !== current) return;
    current.items = result[kind];
    if (kind === 'workspaces') {
      current.workspaceCounts = new Map();
      for (const { name } of current.items) {
        const key = name.toLocaleLowerCase();
        current.workspaceCounts.set(key, (current.workspaceCounts.get(key) || 0) + 1);
      }
    }
    current.hiddenCount = result.hiddenCount;
    current.loading = false;
    renderResults();
  } catch (reason) {
    if (picker !== current) return;
    byId('picker-status').textContent = '';
    byId('picker-error').textContent = reason.message;
    byId('picker-error').hidden = false;
    current.loading = false;
  }
}
byId('browse-workspaces').onclick = () => browse('workspaces');
byId('browse-models').onclick = () => browse('models');
byId('picker-filter').oninput = () => { if (picker && !picker.loading && byId('picker-error').hidden) renderResults(); };
function dismissPicker() {
  const button = byId('browse-' + picker.kind);
  closePicker();
  button.focus();
}
byId('picker-close').onclick = dismissPicker;
byId('picker').onkeydown = event => {
  if (event.key === 'Escape') { event.preventDefault(); dismissPicker(); }
  const filter = event.target === byId('picker-filter');
  if (filter && (event.key === 'Enter' || event.key === 'ArrowDown')) {
    event.preventDefault(); // Keep Enter in the picker instead of submitting the connection form.
    const first = byId('picker-results').querySelector('button');
    if (event.key === 'Enter') first?.click();
    else first?.focus();
  } else if (event.target.closest('#picker-results')) {
    const row = event.target.closest('li');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const sibling = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
      if (sibling) sibling.querySelector('button').focus();
      else if (event.key === 'ArrowUp') byId('picker-filter').focus();
    }
  }
};
byId('workspace').onchange = () => {
  byId('workspace-hint').hidden = !byId('workspace').checked;
  byId('connect').textContent = byId('workspace').checked ? 'Choose folder and connect…' : 'Connect';
};
byId('connect-form').onsubmit = event => {
  event.preventDefault();
  perform('Connecting to model…', () => request('remote', {
    server: byId('server').value, database: byId('database').value, workspace: byId('workspace').checked,
  }));
};
