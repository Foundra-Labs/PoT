import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { encode58 } from '../lib/proof/core.mjs';
import { tableSizeModule } from './frontend-table-size-helper.mjs';

const require = createRequire(import.meta.url), ts = require('typescript');
const source = (await readFile(new URL('../components/kol-activity.tsx', import.meta.url), 'utf8'))
  .replace("from '@/lib/proof/list-order.mjs'",'from '+JSON.stringify(new URL('../lib/proof/list-order.mjs',import.meta.url).href))
  .replace("from '@/lib/proof/cited-claim.mjs'",'from '+JSON.stringify(new URL('../lib/proof/cited-claim.mjs',import.meta.url).href))
  .replace("import s from './kol-activity.module.css';", 'const s = new Proxy({}, {get: (_, key) => String(key)});')
  .replace("import TokenBadge from './token-badge';", 'const TokenBadge = ({info}) => info.symbol || null;')
  .replace("from './table-size'", 'from ' + JSON.stringify(tableSizeModule))
  .replace("import PoolChartButton from './pool-chart';", `import { createElement } from 'react'; import { chartHref } from ${JSON.stringify(new URL('../lib/proof/market-chart.ts', import.meta.url).href)}; const PoolChartButton = ({target, ...props}) => createElement('a', {...props, href: chartHref(target)});`);
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/from (['"])(react(?:\/jsx-runtime)?|lucide-react)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
  .replace("'@/lib/proof/core.mjs'", JSON.stringify(new URL('../lib/proof/core.mjs', import.meta.url).href));
const hook = registerHooks({ resolve(specifier, context, next) { return next(specifier === './token-metadata' ? specifier + '.ts' : specifier, context); } });
const { default: KolActivity, kolActivityView, kolRelativeTime, kolTradeSize, kolTransactionHref } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
hook.deregister();
const NOW = 1_800_000_000;
const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const wallet = 'So11111111111111111111111111111111111111112';
const item = (patch = {}) => ({ id: 'trade-1', network: 'solana', mint, wallet, kolName: 'Source label', kolSourceUrl: 'https://kolscan.io/',
  side: 'buy', venue: 'curve', at: NOW - 20, sol: 2.3456, usd: null, signature: null, slot: 123, transactionIndex: 4,
  transactionUrl: null, sourceUrl: 'https://pumpdata.fun/trades/since.json', checkedAt: NOW, sourceAsOf: NOW, ...patch });
const feed = (items = [item()], patch = {}) => ({ items, coverage: {
  status: 'available', checkedAt: NOW, sourceAsOf: NOW, from: NOW - 3600, truncated: false,
  cohortSize: 12, cohortAsOf: new Date(NOW * 1000).toISOString(), windowSeconds: 3600,
  limit: 100, returned: items.length, omitted: 0, identityMissing: 0, duplicates: 0, ...patch,
} });

test('activity filters the exact source window and side, orders latest first and removes duplicate identities', () => {
  const rows = [item({ id: 'old', at: NOW - 1000 }), item({ id: 'sell', side: 'sell', at: NOW - 10 }), item(), item(), item({ id: 'too-old', at: NOW - 3601 }), item({ id: 'future', at: NOW + 1 })];
  assert.deepEqual(kolActivityView(feed(rows), 'all', 900, NOW).items.map(row => row.id), ['sell', 'trade-1']);
  assert.deepEqual(kolActivityView(feed(rows), 'buy', 3600, NOW).items.map(row => row.id), ['trade-1', 'old']);
  assert.deepEqual(kolActivityView(feed(rows), 'sell', 3600, NOW).items.map(row => row.id), ['sell']);
});

test('stale or unavailable observations cannot appear as live activity', () => {
  for (const patch of [{ checkedAt: NOW - 181 }, { sourceAsOf: NOW - 181 }, { checkedAt: NOW + 31 }, { sourceAsOf: NOW + 31 }, { sourceAsOf: null }, { status: 'stale' }, { status: 'unavailable' }]) {
    const result = kolActivityView(feed([item()], patch), 'all', 3600, NOW);
    assert.equal(result.items.length, 0, JSON.stringify(patch));
    assert.notEqual(result.state, 'available');
  }
  assert.equal(kolActivityView(undefined, 'all', 3600, NOW).state, 'unavailable');
});

test('fresh coverage cannot relabel a trade from a different source snapshot as current', () => {
  for (const patch of [{ checkedAt: NOW - 1 }, { sourceAsOf: NOW - 1 }, { checkedAt: null }, { sourceAsOf: NOW + 1 }]) {
    const view = kolActivityView(feed([item(patch)]), 'all', 3600, NOW);
    assert.equal(view.items.length, 0);
    assert.equal(view.state, 'partial');
  }
});

test('partial coverage and missing cohort coverage cannot imply complete empty activity', () => {
  for (const patch of [{ status: 'partial' }, { truncated: true }, { omitted: 1 }, { identityMissing: 1 }, { cohortSize: 0 }, { from: NOW - 100 }]) {
    assert.equal(kolActivityView(feed([], patch), 'all', 3600, NOW).state, 'partial');
  }
  assert.equal(kolActivityView(feed([]), 'all', 3600, NOW).state, 'available');
});

test('trade sizes retain explicit units, tiny positive values and unknowns', () => {
  assert.equal(kolTradeSize(2.3456), '2.3456 SOL');
  assert.equal(kolTradeSize(1e-9), '1.00e-9 SOL');
  for (const value of [null, undefined, 0, -1, NaN]) assert.equal(kolTradeSize(value), 'Size unavailable');
  assert.equal(kolRelativeTime(NOW - 75, NOW), '1m ago');
  assert.equal(kolRelativeTime(NOW + 10, NOW), 'Clock skew');
});

test('transaction links require the exact validated signature and never turn a slot locator into a tx URL', () => {
  const signature = encode58(new Uint8Array(64).fill(12)), url = 'https://solscan.io/tx/' + signature;
  assert.equal(kolTransactionHref({ signature, transactionUrl: url }), url);
  const leadingZero = encode58(new Uint8Array([...new Uint8Array(63), 1]));
  assert.equal(kolTransactionHref({ signature: leadingZero, transactionUrl: 'https://solscan.io/tx/' + leadingZero }), 'https://solscan.io/tx/' + leadingZero);
  for (const candidate of [
    { signature: null, transactionUrl: url }, { signature: mint, transactionUrl: 'https://solscan.io/tx/' + mint },
    { signature, transactionUrl: 'javascript:alert(1)' }, { signature, transactionUrl: 'https://example.test/tx/' + signature },
    { signature, transactionUrl: 'https://solscan.io/tx/another-signature' },
    { signature: '1'.repeat(64), transactionUrl: 'https://solscan.io/tx/' + '1'.repeat(64) },
  ]) assert.equal(kolTransactionHref(candidate), undefined);
});

test('rendered activity retains accessible controls, exact token links and live-only error states', () => {
  const now = Math.floor(Date.now() / 1000);
  const live = feed([item({ at: now - 15, sourceAsOf: now, checkedAt: now })], { sourceAsOf: now, checkedAt: now, from: now - 3600 });
  const tokens = [{ network: 'bsc', mint, symbol: 'WRONG' }, { network: 'solana', mint, symbol: 'EXACT' }];
  const html = renderToStaticMarkup(createElement(KolActivity, { activity: live, tokens, onRefresh: () => {} }));
  assert.match(html, /id="recent-kol-activity"/);
  assert.match(html, /aria-label="Trade side"/);
  assert.match(html, /aria-label="Source window duration"/);
  assert.doesNotMatch(html, /table options/);
  assert.match(html, /data-table-id="kol-activity"/);
  assert.match(html, /role="region"[^>]*tabindex="0"/);
  assert.match(html, /EXACT/);
  assert.doesNotMatch(html, /WRONG/);
  assert.ok(html.includes('/?view=chart&amp;network=solana&amp;mint=' + mint));
  assert.match(html, /2\.3456 SOL/);
  assert.match(html, /Slot 123 \/ 4/);
  assert.doesNotMatch(html, /href="https:\/\/solscan.io\/tx\//);
  const failed = renderToStaticMarkup(createElement(KolActivity, { activity: live, error: true, tokens }));
  assert.doesNotMatch(failed, /<tbody>/);
  assert.match(failed, /latest refresh failed/);
  assert.match(failed, /Source as of/);
  const compact = renderToStaticMarkup(createElement(KolActivity, { activity: live, compact: true }));
  assert.match(compact, /View activity/);
  assert.doesNotMatch(compact, /aria-label="Trade side"/);
});
