import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { packager } from '@electron/packager';
import { collectNotices } from './package-notices.mjs';

const desktop = import.meta.dirname;
const root = resolve(desktop, '../..');
const web = resolve(desktop, '../web');
const output = join(desktop, 'out');
const { values } = parseArgs({ options: {
  archive: { type: 'boolean', default: false },
  version: { type: 'string' },
  rid: { type: 'string' },
} });
const systems = { osx: 'darwin', win: 'win32', linux: 'linux' };
const nativeSystem = Object.keys(systems).find(system => systems[system] === process.platform);
const rid = values.rid ?? `${nativeSystem}-${process.arch}`;
if (!/^(osx|win|linux)-(x64|arm64)$/.test(rid))
  throw new Error('Choose a macOS (osx), Windows (win), or Linux (linux) RID with x64 or arm64 architecture.');
const [system, arch] = rid.split('-');
const platform = systems[system];
if ((system === 'osx' && process.platform !== 'darwin') || (system === 'linux' && process.platform === 'win32'))
  throw new Error(`Build ${rid} on ${system === 'osx' ? 'macOS' : 'Linux or macOS'} to preserve its Unix permissions and symlinks.`);
if (values.version !== undefined && !/^\d+\.\d+\.\d+(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(values.version))
  throw new Error('Pass --version as a semantic version, such as 1.2.3 or 1.2.3-preview.1.');

async function archiveApplication(bundle, staging) {
  const extension = system === 'linux' ? 'tar.gz' : 'zip';
  const filename = `tomix-desktop-${rid}.${extension}`;
  // Build next to the destination for an atomic replacement, even when TMPDIR is on another volume.
  const scratch = await mkdtemp(join(output, '.archive-'));
  try {
    const archive = join(scratch, filename);
    if (system === 'osx') {
      execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', join(bundle, 'Tomix.app'), archive]);
    } else {
      await rename(bundle, join(staging, 'Tomix'));
      const opts = { cwd: staging, env: { ...process.env, COPYFILE_DISABLE: '1' } };
      if (system === 'linux')
        execFileSync('tar', ['-czf', archive, 'Tomix'], opts);
      else if (process.platform === 'win32')
        execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', archive, 'Tomix'], opts);
      else
        execFileSync('zip', ['-q', '-X', '-r', archive, 'Tomix'], opts);
    }
    const destination = join(output, filename);
    await rename(archive, destination);
    return destination;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

await mkdir(output, { recursive: true });
const staging = await mkdtemp(join(tmpdir(), 'tomix-package-'));
try {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
    cwd: web, stdio: 'inherit',
  });
  const backend = join(staging, 'backend');
  execFileSync('dotnet', [
    'publish', 'src/Tomix.Cli', '-c', 'Release', '-r', rid, '-m:1', '-nr:false',
    '--self-contained', 'true', '-o', backend,
    '-p:DebugType=None', '-p:DebugSymbols=false',
    ...(values.version ? [`-p:MinVerVersionOverride=${values.version}`] : []),
  ], { cwd: root, stdio: 'inherit' });
  // The publish manifest gives us MinVer's version without running a foreign executable.
  const manifest = JSON.parse(await readFile(join(backend, 'Tomix.Cli.deps.json'), 'utf8'));
  const backendVersion = Object.keys(manifest.libraries).find(key => key.startsWith('Tomix.Cli/'))?.split('/')[1];
  if (!backendVersion || (values.version && backendVersion !== values.version.split('+')[0]))
    throw new Error(`Unexpected version ${backendVersion} in the published Tomix.Cli manifest.`);
  const version = values.version ?? backendVersion;
  // Windows fixed-file version resources accept numeric parts. The packaged application still
  // reports the full semantic version (including its prerelease identifier) from package.json.
  const appVersion = system === 'win' ? version.split(/[-+]/)[0] : version;
  const assets = join(staging, 'web');
  await cp(join(web, 'dist'), assets, { recursive: true });
  const licenses = await collectNotices(root, staging, manifest);
  const extraResource = [backend, assets, licenses, join(root, 'LICENSE'), join(root, 'THIRD-PARTY-NOTICES.md')];
  const electronNotices = join(staging, 'electron-notices');
  if (system === 'osx') extraResource.push(electronNotices);
  const [bundle] = await packager({
    dir: desktop, out: values.archive ? join(staging, 'packaged') : output, tmpdir: join(staging, 'electron'),
    name: 'Tomix', platform, arch, appVersion, appBundleId: 'io.github.bgarcevic.tomix',
    icon: join(desktop, 'icons/tomix'), asar: true, overwrite: true,
    ignore: [/^\/out(?:\/|$)/, /^\/(?:editor\.test|package-desktop|package-notices|smoke-package)\.mjs$/],
    extraResource,
    afterExtract: system === 'osx' ? [async ({ buildPath }) => {
      // These files normally sit next to the .app. Include them when distributing the .app alone.
      await mkdir(electronNotices);
      for (const file of ['LICENSE', 'LICENSES.chromium.html'])
        await cp(join(buildPath, file), join(electronNotices, file));
    }] : [],
    beforeAsar: appVersion !== version ? [async ({ buildPath }) => {
      const file = join(buildPath, 'package.json');
      const app = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...app, version }, null, 2));
    }] : [],
  });
  if (!bundle) throw new Error(`Electron did not produce the requested ${rid} application.`);
  if (system === 'osx') {
    // Electron's linker signatures do not seal the renamed app and bundled backend. Preserve
    // existing helper entitlements and seal this local distribution after every resource is in place.
    const app = join(bundle, 'Tomix.app');
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', '--preserve-metadata=entitlements', app], { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  }
  console.log(values.archive ? await archiveApplication(bundle, staging) : bundle);
} finally {
  await rm(staging, { recursive: true, force: true });
}
