import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

// Browser fetches and the SOL price read stay as they are. Scripts and the Node indexer are outside lib/ and app/.
const allow = new Set([
  'lib/proof/browser-wallet.ts',
  'lib/proof/pricing.mjs',
]);

function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'fixtures') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(?:mjs|ts|tsx|js)$/.test(name)) out.push(path);
  }
  return out;
}

function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('worker lib and app fetches do not use redirect error', () => {
  const root = new URL('..', import.meta.url);
  const hits = [];
  for (const dir of ['lib', 'app']) {
    for (const file of files(new URL(dir, root).pathname)) {
      const rel = file.slice(root.pathname.length);
      if (allow.has(rel)) continue;
      if (/redirect\s*:\s*['"]error['"]/.test(code(readFileSync(file, 'utf8')))) hits.push(rel);
    }
  }
  assert.deepEqual(hits, []);
});
