import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';

const [executable, expectedVersion] = process.argv.slice(2);
if (!executable || process.argv.length > 4)
  throw new Error('Usage: node apps/desktop/smoke-package.mjs <packaged executable> [expected version]');

// Each run owns its model, Electron profile and session registry. It never joins a user's open model.
const directory = await realpath(await mkdtemp(join(tmpdir(), 'tomix-package-smoke-')));
const model = join(directory, 'Smoke model');
const config = join(directory, 'config');
const env = { ...process.env, TOMIX_CONFIG_DIR: config, TOMIX_NO_UPDATE_CHECK: '1' };
const timeout = 60_000;
let application;
try {
  await cp(resolve(import.meta.dirname, '../../samples/deploy-qa'), model, { recursive: true });
  application = await _electron.launch({
    executablePath: resolve(executable), cwd: directory, env, timeout,
    args: [model, '--user-data-dir=' + join(directory, 'profile')],
  });
  const info = await application.evaluate(({ app }) => ({
    packaged: app.isPackaged, version: app.getVersion(), arch: process.arch, resources: process.resourcesPath,
  }));
  assert.ok(info.packaged, 'Launch the executable extracted from the release archive');
  assert.equal(info.arch, process.arch, 'Electron architecture must match the native test runner');
  if (expectedVersion) assert.equal(info.version, expectedVersion, 'Desktop version');

  const licenses = join(info.resources, 'licenses');
  const readNotice = name => readFile(join(licenses, name), 'utf8');
  assert.match(await readNotice('Apache-2.0.txt'), /Apache License/);
  assert.match(await readNotice('ANTLR.txt'), /The ANTLR Project/);
  assert.match(await readNotice('Monaco-ThirdPartyNotices.txt'), /THIRD-PARTY SOFTWARE NOTICES/i);
  const bundled = await readNotice('Web.md');
  for (const name of ['monaco-editor', 'react', 'react-dom', 'react-resizable-panels', 'lucide-react', 'scheduler'])
    assert.ok(bundled.includes('## ' + name + ' - '), 'Missing web notice for ' + name);
  const runtime = await readdir(join(licenses, 'NuGet'));
  for (const name of ['Microsoft.NETCore.App.Runtime', 'Microsoft.AspNetCore.App.Runtime', 'Dax.Metadata'])
    assert.ok(runtime.some(file => file.startsWith(name + '.') && /license/i.test(file)), 'Missing license for ' + name);
  const electronNotices = process.platform === 'darwin' ? join(info.resources, 'electron-notices') : resolve(info.resources, '..');
  for (const file of ['LICENSE', 'LICENSES.chromium.html'])
    assert.ok((await readFile(join(electronNotices, file))).length > 100, 'Missing Electron notice ' + file);
  const backend = join(info.resources, 'backend');
  const manifest = JSON.parse(await readFile(join(backend, 'Tomix.Cli.deps.json'), 'utf8'));
  const rid = { darwin: 'osx', win32: 'win', linux: 'linux' }[process.platform] + '-' + info.arch;
  assert.equal(manifest.runtimeTarget.name.split('/').pop(), rid, 'Bundled .NET runtime target');
  const cli = join(backend, process.platform === 'win32' ? 'Tomix.Cli.exe' : 'Tomix.Cli');
  const { stdout } = await promisify(execFile)(cli, ['--version'], { cwd: directory, env, timeout });
  // tx --version omits SemVer build metadata, including a SourceLink commit suffix.
  if (expectedVersion) assert.equal(stdout.trim(), expectedVersion.split('+')[0], 'Bundled CLI version');

  const page = await application.firstWindow({ timeout });
  page.setDefaultTimeout(timeout);
  const sales = page.getByRole('button', { name: 'Sales', exact: true });
  const error = page.getByRole('alert').first();
  await sales.or(error).first().waitFor();
  if (await error.isVisible()) throw new Error('Opening packaged model failed: ' + await error.innerText());
  await sales.click();
  await page.getByRole('heading', { name: 'Sales', level: 1, exact: true }).waitFor();
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Sales');
  // The packaged UI and sidecar must both support deployment from a plain local file.
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Deploy…', exact: true }).click();
  const deploy = page.getByRole('dialog', { name: 'Deploy model', exact: true });
  await deploy.waitFor();
  assert.ok(await deploy.getByRole('button', { name: 'Preview deployment' }).isDisabled());
  // Listing parameters reads the saved local definition, so even this destination works offline.
  await deploy.getByLabel('Workspace or XMLA server').fill('localhost:1');
  await deploy.getByLabel('Destination database').fill('Package smoke');
  await deploy.getByText('Parameter overrides', { exact: true }).click();
  await deploy.getByRole('checkbox', { name: 'Override Environment', exact: true }).check();
  await deploy.getByLabel('Deployment value for Environment', { exact: true }).fill('sandbox');
  await deploy.getByRole('button', { name: 'Cancel' }).click();
  assert.ok((await readFile(join(model, 'expressions.tmdl'), 'utf8')).includes('expression Environment = "development"'));
  console.log(`Verified packaged Tomix ${info.version} (${process.platform}/${info.arch}), CLI ${stdout.trim()}, offline model inspection, and one-off parameter selection.`);
} finally {
  try {
    await application?.close();
  } finally {
    // The backend deliberately survives window closure so agents can keep working. Stop only
    // a child registered for this disposable model before removing its state (also on Windows).
    const live = join(config, 'live');
    let files = [];
    try { files = await readdir(live); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const file of files.filter(name => name.endsWith('.json'))) {
      try {
        const entry = JSON.parse(await readFile(join(live, file), 'utf8'));
        if (relative(model, entry.model) === '' && Number.isSafeInteger(entry.pid) && entry.pid > 0)
          process.kill(entry.pid);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
      }
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
}
