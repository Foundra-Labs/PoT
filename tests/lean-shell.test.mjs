import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { updatedMinutesAgo } from '../lib/proof/refresh-age.mjs';
import { STAGING_ORIGIN } from '../lib/proof/site-origins.mjs';
function stagingOrigin(env = {}) {
  const raw = env?.POT_STAGING_ORIGIN || STAGING_ORIGIN;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
    return url.origin;
  } catch { return ''; }
}

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('the shell is one top bar: logo, search, Scanner, Pricing, and the wallet pill', () => {
  const page = read('app/page.tsx');
  assert.equal(page.match(/<header className="research-header">/g).length, 1);
  assert.equal(page.includes('workspace-rail'), false);
  assert.equal(page.includes('research-subbar'), false);
  assert.equal(page.includes('More tools'), false);
  assert.match(page, /aria-label="Primary"/);
  assert.match(page, />Scanner</);
  assert.match(page, />Pricing</);
  assert.match(page, /src='\/proof-mark.png'/);
  assert.match(page, /<ToolbarWallet/);
  assert.match(read('components/universal-search.tsx'), /placeholder="Paste a token, wallet or @handle"/);
  assert.match(read('components/wallet-pill.tsx'), /ChevronDown/);
  assert.match(read('app/research.css'), /border-radius:999px/);
  assert.match(read('app/research.css'), /min-height:56px/);
  const picker = read('components/wallet-picker.tsx');
  const pill = read('components/wallet-pill.tsx');
  assert.match(pill, /className="wallet-pill"/);
  assert.match(pill, /address\.slice\(0, 4\) \+ '\.\.\.' \+ address\.slice\(-4\)/);
  assert.match(picker, /aria-label="Connect wallet"/);
  assert.match(pill, />Wallet health</);
  assert.match(pill, /Copy address/);
  assert.match(pill, />Disconnect</);
  assert.match(pill, /admin \? <a role="menuitem" href="\/admin">Admin<\/a>/);
  assert.match(picker, /walletBrowserLinks\(window\.location\.href\)/);
});

test('result pages name Verdict, Holders, Buyers, and Social instead of the case tab strip', () => {
  const terminal = read('components/investigative-terminal.tsx');
  assert.equal(terminal.includes('aria-label="Case sections"'), false);
  assert.equal(terminal.includes('case-sections'), false);
  for (const name of ['Verdict', 'Holders', 'Buyers', 'Social']) assert.match(terminal, new RegExp('>' + name + '</h2>'));
});

test('account and board refresh are not interval polls', () => {
  const page = read('app/page.tsx');
  const board = read('components/use-home-board.ts');
  assert.equal(page.includes('setInterval'), false);
  assert.equal(board.includes('setInterval'), false);
  assert.match(page, /120_000/);
  assert.match(board, /120_000/);
  assert.match(page, /addEventListener\('focus'/);
  assert.match(board, /addEventListener\('focus'/);
  const now = 1_700_000_000_000;
  assert.equal(updatedMinutesAgo(now, now + 20_000), 'Updated 20s ago');
  assert.equal(updatedMinutesAgo(now, now + 125_000), 'Updated 2m ago');
});

test('staging origin defaults to the foundra workers host and can be overridden', () => {
  assert.equal(STAGING_ORIGIN, 'https://proof-of-touch-staging.foundra.workers.dev');
  assert.equal(stagingOrigin({}), STAGING_ORIGIN);
  assert.equal(stagingOrigin({ POT_STAGING_ORIGIN: 'https://staging.example' }), 'https://staging.example');
  assert.equal(stagingOrigin({ POT_STAGING_ORIGIN: 'http://staging.example' }), '');
  const layout = read('app/layout.tsx');
  assert.match(layout, /data-staging=\{env\.POT_STAGING_GATE === '1' \? '1' : undefined\}/);
  assert.match(read('lib/proof/phantom-browse.mjs'), /STAGING_ORIGIN/);
  assert.match(read('components/chain-scan.tsx'), /STAGING_ORIGIN/);
});

test('the personal name is absent from the app and the staging workflow', () => {
  const hits = [];
  const skip = new Set(['lib/proof/brand-image.mjs']);
  const needle = new RegExp(['je','sse'].join('') + '|' + ['bo','en'].join(''), 'i');
  function walk(dir, prefix) {
    for (const name of readdirSync(dir)) {
      // The build packages a copy of the source tree under the root work directory.
      if (!prefix && name === 'work') continue;
      const path = join(dir, name);
      const rel = prefix ? prefix + '/' + name : name;
      if (statSync(path).isDirectory()) {
        if (name === '.git' || name === 'node_modules' || name === 'dist' || name === '.next') continue;
        walk(path, rel);
        continue;
      }
      if (!/\.(mjs|js|ts|tsx|css|yml|yaml|md|json|html)$/.test(name)) continue;
      if (skip.has(rel)) continue;
      if (needle.test(readFileSync(path, 'utf8'))) hits.push(rel);
    }
  }
  // The standalone app is the repository root, so this also scans .github/workflows.
  walk(fileURLToPath(root), '');
  assert.deepEqual(hits, []);
});
