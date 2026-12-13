import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const banned = /free scan|scan for free|unlimited free/i;

async function files(dir) {
  const entries = await readdir(new URL(dir, import.meta.url), { withFileTypes: true });
  const found = [];
  for (const entry of entries) {
    const path = dir + '/' + entry.name;
    if (entry.isDirectory()) found.push(...await files(path));
    else if (/\.tsx?$/.test(entry.name)) found.push(path);
  }
  return found;
}

test('UI copy does not call a health check a free scan', async () => {
  const paths = [...await files('../components'), ...await files('../app')];
  const hits = [];
  for (const path of paths) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    if (banned.test(source)) hits.push(path);
  }
  assert.deepEqual(hits, []);
  const policy = await readFile(new URL('../components/wallet-workspace.tsx', import.meta.url), 'utf8');
  assert.match(policy, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.match(policy, /lookup available/);
  const hub = await readFile(new URL('../components/workspace-hub.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(hub, /Free preview, Pro & scan credits/);
});

test('public alpha copy does not say free', async () => {
  const paths = [
    '../app/public-alpha/page.tsx',
    '../app/methodology/page.tsx',
    '../components/mint-quick-check.tsx',
    '../components/public-proof-shell.tsx',
    '../components/legal-pages.tsx',
    '../components/early-scanner.tsx',
    '../components/wallet-health.tsx',
  ];
  for (const path of paths) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\bfree\b/i, path);
  }
});
