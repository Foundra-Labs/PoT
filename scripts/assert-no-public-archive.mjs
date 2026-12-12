import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve, dirname, basename, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const pathInside = (parent, child) => {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
};

async function refuseArchive(root) {
  const archive = resolve(root, 'open-source');
  try {
    await lstat(archive); // Refuse directories, files, and even dangling symlinks.
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Unsafe open-source archive path exists: ' + archive);
}

export async function assertNoPublicArchive(configPath, project = process.cwd(), pendingConfig) {
  const root = await realpath(project);
  await refuseArchive(resolve(root, 'public'));
  if (!configPath) return;

  const configuredPath = resolve(root, configPath);
  const configFile = pendingConfig ? resolve(await realpath(dirname(configuredPath)), basename(configuredPath)) : await realpath(configuredPath);
  if (!pathInside(root, configFile)) throw new Error('Wrangler config is outside the checkout.');
  const config = pendingConfig ?? JSON.parse(await readFile(configFile, 'utf8'));
  const path = config.assets?.directory;
  if (typeof path !== 'string' || !path || isAbsolute(path)) {
    throw new Error('Expected a relative Wrangler asset directory.');
  }
  const assetRoot = await realpath(resolve(dirname(configFile), path));
  if (!pathInside(root, assetRoot) || !(await lstat(assetRoot)).isDirectory()) {
    throw new Error('Expected an asset directory inside the checkout.');
  }
  await refuseArchive(assetRoot);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 3) throw new Error('Usage: node scripts/assert-no-public-archive.mjs [wrangler.json]');
  await assertNoPublicArchive(process.argv[2]);
}
