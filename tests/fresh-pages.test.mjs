import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { coinGeckoPanel } from '../lib/proof/coingecko-onchain.mjs';
import { refreshLabel, updatedAgo } from '../lib/proof/refresh-age.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const forbidden = /\bN\/A\b|\bn\/a\b|\bunknown\b|\bunk\b|not checked|Not measured|Not observed|not recorded|not a census|0\/0|—/i;

async function load(file, replacements) {
  let source = await readFile(new URL(file, import.meta.url), 'utf8');
  for (const [from, to] of replacements) source = source.replace(from, to);
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText.replace(/from (['"])(react(?:\/jsx-runtime)?|lucide-react)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
  return import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
}

test('home, token, and scanner facts omit missing upstream values', async () => {
  const now = Date.now();
  const href = relative => JSON.stringify(new URL(relative, import.meta.url).href);
  const marketModule = await load('../components/market-strip.tsx', [
    ["from '@/lib/proof/refresh-age.mjs'", 'from ' + href('../lib/proof/refresh-age.mjs')],
    ["from '@/lib/proof/sparkline.mjs'", 'from ' + href('../lib/proof/sparkline.mjs')],
  ]);
  const results = await load('../components/token-results.tsx', [
    ["import s from './token-results.module.css';", 'const s = new Proxy({}, {get: (_, key) => String(key)});'],
    ["import { TableSizeScope } from './table-size';", 'const TableSizeScope = ({children}) => children;'],
    ["from '@/lib/proof/token-project-links.mjs'", 'from ' + href('../lib/proof/token-project-links.mjs')],
  ]);
  const market = renderToStaticMarkup(createElement(marketModule.default, {
    market: { status: 'ready', pool: 'So11111111111111111111111111111111111111112', price: 1, marketCap: null, liquidity: null, volume: 20, change: null, at: Math.floor((now - 12000) / 1000) },
  }));
  const missingFact = renderToStaticMarkup(createElement(results.TokenFact, {
    fact: { value: 'Unknown', detail: 'No exact token launchpad evidence is available. The selected DEX is shown separately.' },
  })) || '';
  const knownFact = renderToStaticMarkup(createElement(results.TokenFact, {
    fact: { value: 'Pump.fun', detail: 'Launchpad read from the pool.' },
  }));
  const flow = renderToStaticMarkup(createElement(results.TokenFlow, { buys: null, sells: 4 })) || '';
  const panel = coinGeckoPanel({
    tier: 'demo',
    info: { ok: true, text: 'USD Coin (USDC).' },
    holders: { ok: false, read: 'top_holders' },
    trades: { ok: false, read: 'trades' },
  });
  const emptyPanel = coinGeckoPanel({ tier: 'geckoterminal', info: { ok: false }, holders: { ok: false }, trades: { ok: false } });
  const failed = refreshLabel({ at: now - 90_000, now, failed: true });
  const noteModule = await load('../components/buyer-coverage-note.tsx', []);
  const note = renderToStaticMarkup(createElement(noteModule.default, {
    coverage: { statement: 'Window covered: not recorded. In this window · not a census. 0/0 checked. Not measured. Not observed. —', partial: true, complete: false },
  }));
  const bare = renderToStaticMarkup(createElement(marketModule.default, {
    market: { status: 'ready', pool: 'So11111111111111111111111111111111111111112', price: 1, marketCap: null, liquidity: null, volume: null, change: null, at: 0 },
  }));
  const pages = (await Promise.all(['token-trail.tsx', 'pool-activity-list.tsx', 'buyer-coverage-note.tsx', 'market-strip.tsx'].map(name => readFile(new URL('../components/' + name, import.meta.url), 'utf8')))).join('\n');
  const fallbacks = (await Promise.all(['token-trail.tsx', 'wallet-workspace.tsx', 'token-overview.tsx', 'token-scanner.tsx', 'investigative-terminal.tsx', 'token-brief.tsx', 'workspace-hub.tsx', 'kol-activity.tsx', 'trade-board.tsx', 'atlas-movements.tsx', 'signal-wire.tsx', 'chain-scan.tsx'].map(name => readFile(new URL('../components/' + name, import.meta.url), 'utf8')))).join('\n');
  const html = [market, missingFact, knownFact, flow, JSON.stringify(panel), failed, note, bare].join('\n');
  assert.doesNotMatch(html, forbidden);
  assert.doesNotMatch(pages, /Not measured|Not observed|not recorded|not a census|0\/0|—/);
  assert.doesNotMatch(fallbacks, /Time unavailable|Awaiting market data|Partial coverage| Unverified|\|\|'Verifying'|\{num\(h\.balance\)\} · \{usd/);
  assert.match(note, /How this is counted/);
  assert.match(bare, /DEX Screener/);
  assert.doesNotMatch(bare, /<svg|market-spark/);
  const failedChart = renderToStaticMarkup(createElement(marketModule.default, {
    market: { status: 'ready', pool: 'So11111111111111111111111111111111111111112', price: 1, marketCap: 2, liquidity: 3, volume: 4, change: 1, at: Math.floor(now / 1000), sparkline: { closes: [], source: 'GeckoTerminal', window: '24h' } },
  }));
  assert.doesNotMatch(failedChart, /<svg|market-spark/);
  assert.match(failedChart, /Pool reserve/);
  assert.doesNotMatch(failedChart, />Liquidity</);
  const chart = renderToStaticMarkup(createElement(marketModule.default, {
    market: { status: 'ready', pool: 'So11111111111111111111111111111111111111112', price: 1, marketCap: 2, liquidity: 3, volume: 4, change: 1, at: Math.floor(now / 1000), sparkline: { closes: [1, 1.2, 1.1], source: 'GeckoTerminal', window: '24h' } },
  }));
  assert.match(chart, /<svg/);
  assert.match(chart, /GeckoTerminal · 24h/);
  assert.match(market, /24h volume/);
  assert.doesNotMatch(market, /Liquidity|Market cap/);
  assert.match(market, /Updated \d+s ago/);
  const milliseconds = renderToStaticMarkup(createElement(marketModule.default, {
    market: { status: 'ready', pool: 'So11111111111111111111111111111111111111112', price: 1, marketCap: null, liquidity: null, volume: 20, change: null, at: now - 12000 },
  }));
  assert.match(milliseconds, /Updated \d+s ago/);
  assert.equal(milliseconds.includes('Updated'), market.includes('Updated'));
  assert.equal(missingFact, '');
  assert.match(knownFact, /Pump\.fun/);
  assert.equal(flow, '');
  assert.equal(panel.lines.length, 1);
  assert.match(panel.lines[0].text, /USD Coin/);
  assert.equal(emptyPanel, null);
  assert.equal(failed, 'Could not refresh. Last update 1m ago');
  assert.equal(updatedAgo(now - 20_000, now), 'Updated 20s ago');
});
