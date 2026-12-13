import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import test from 'node:test';
import { assertNoPublicArchive } from '../scripts/assert-no-public-archive.mjs';

async function fixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'pot-archive-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of ['public', 'dist/client', 'dist/server', 'work/private-exports']) {
    await mkdir(resolve(root, path), { recursive: true });
  }
  await writeFile(resolve(root, 'dist/server/wrangler.json'), '{"assets":{"directory":"../client"}}');
  return root;
}

test('permits a clean build with a non-public private export', async t => {
  const root = await fixture(t);
  await writeFile(resolve(root, 'work/private-exports/proof-of-touch-source.tar.gz'), 'fixture');
  await assertNoPublicArchive(undefined, root);
  await assertNoPublicArchive('dist/server/wrangler.json', root);
});

test('refuses a stale source archive before compilation', async t => {
  const root = await fixture(t);
  await mkdir(resolve(root, 'public/open-source'));
  await assert.rejects(assertNoPublicArchive(undefined, root), /Unsafe open-source archive path/);
});

test('refuses an archive in the exact directory Wrangler would upload', async t => {
  const root = await fixture(t);
  await mkdir(resolve(root, 'dist/client/open-source'));
  await assert.rejects(assertNoPublicArchive('dist/server/wrangler.json', root), /Unsafe open-source archive path/);
});

test('refuses a dangling source archive alias', async t => {
  const root = await fixture(t);
  await symlink('missing', resolve(root, 'public/open-source'));
  await assert.rejects(assertNoPublicArchive(undefined, root), /Unsafe open-source archive path/);
});

test('rejects an unknown asset root instead of silently succeeding', async t => {
  const root = await fixture(t);
  await writeFile(resolve(root, 'dist/server/wrangler.json'), '{"assets":{}}');
  await assert.rejects(assertNoPublicArchive('dist/server/wrangler.json', root), /Expected a relative Wrangler asset directory/);
});
