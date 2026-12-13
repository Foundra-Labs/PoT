import assert from 'node:assert/strict';
import { cropPacked, packCircles } from '../lib/proof/holder-map.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const generatedWork = join(sourceRoot, 'work');

function cssFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.next') continue;
    const path = join(dir, name);
    if (path === generatedWork) continue;
    if (statSync(path).isDirectory()) cssFiles(path, out);
    else if (name.endsWith('.css')) out.push(path);
  }
  return out;
}

test('each --pot-* custom property is declared in only one file', () => {
  const files = cssFiles(sourceRoot);
  const owners = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of text.matchAll(/(^|[{;\s])(--pot-[a-z0-9-]+)\s*:/g)) {
      const name = match[2];
      if (!owners.has(name)) owners.set(name, new Set());
      owners.get(name).add(file);
    }
  }
  const dupes = [...owners.entries()].filter(([, set]) => set.size > 1);
  assert.deepEqual(dupes.map(([name]) => name), []);
  const evidence = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  assert.match(evidence, /html,body\{background:var\(--pot-backdrop\),var\(--pot-bg\)/);
  assert.match(evidence, /grid-template-columns:repeat\(var\(--n,1\),minmax\(0,1fr\)\)/);
  assert.match(evidence, /\.pot-stat\{background:var\(--pot-surface-2\)/);
  const packed = packCircles([{ address: 'A'.repeat(32), percent: 40, type: 'wallet' }, { address: 'B'.repeat(32), percent: 10, type: 'pda' }]);
  const frame = cropPacked(packed.placed);
  const minX = Math.min(...packed.placed.map(row => row.cx - row.r));
  const maxX = Math.max(...packed.placed.map(row => row.cx + row.r));
  assert.ok(frame.x <= minX - 11);
  assert.ok(frame.x + frame.width >= maxX + 11);
  const holder = readFileSync(new URL('../components/holder-map.tsx', import.meta.url), 'utf8');
  assert.match(holder, /fill="var\(--pot-text\)"/);
  assert.match(holder, /var\(--pot-type-wallet\)/);
});
