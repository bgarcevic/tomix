import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Use the target's publish manifest: the SDK and RID decide which runtime packs ship.
// Read from NuGet's restore directories rather than assuming a home directory or exact SDK version.
export async function collectNotices(root, staging, manifest) {
  const output = join(staging, 'licenses');
  const web = join(root, 'apps', 'web');
  await cp(join(root, 'licenses'), output, { recursive: true });
  await cp(join(web, 'dist', '.vite', 'license.md'), join(output, 'Web.md'));
  await cp(join(web, 'node_modules', 'monaco-editor', 'ThirdPartyNotices.txt'), join(output, 'Monaco-ThirdPartyNotices.txt'));

  const assets = JSON.parse(await readFile(join(root, 'src', 'Tomix.Cli', 'obj', 'project.assets.json'), 'utf8'));
  const packages = join(output, 'NuGet');
  await mkdir(packages);
  const versions = [];
  for (const [key, library] of Object.entries(manifest.libraries)) {
    if (library.type === 'project') continue;
    const id = key.replace(/^runtimepack\./i, '');
    const packagePath = assets.libraries[key]?.path ?? id.toLowerCase();
    const [name, version] = id.split('/');
    versions.push(name + ' ' + version);
    let found = false;
    for (const cache of Object.keys(assets.packageFolders)) {
      const dir = join(cache, packagePath);
      let files;
      try { files = await readdir(dir, { withFileTypes: true }); }
      catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      for (const file of files) {
        if (!file.isFile() || !/^(?:license|notice|third[-_. ]?party[-_. ]?notices?)(?:\.(?:txt|md|html))?$/i.test(file.name)) continue;
        await cp(join(dir, file.name), join(packages, name + '.' + version + '.' + file.name));
      }
      found = true;
      break;
    }
    if (!found) throw new Error('Missing restored package for desktop notices: ' + id);
  }
  await writeFile(join(packages, 'versions.txt'), versions.sort().join('\n') + '\n');
  return output;
}
