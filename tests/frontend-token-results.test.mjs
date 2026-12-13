import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { tokenRowFacts, tokenSourceMatches } from '../components/token-results-model.ts';
import { tableSizeModule } from './frontend-table-size-helper.mjs';

const NOW = 1_800_000_000;
const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const coverage = (patch = {}) => ({
  launches: { status: 'available', checkedAt: NOW, sourceAsOf: NOW, from: NOW - 3600, truncated: false },
  kols: { status: 'available', checkedAt: NOW, sourceAsOf: NOW, from: NOW - 3600, truncated: false,
    cohortSize: 12, cohortAsOf: new Date(NOW * 1000).toISOString(), windowSeconds: 3600, ...patch },
});
const evidence = (patch = {}) => ({ mint,
  launchpad: { label: 'Pump.fun', basis: 'launch-record', sourceUrl: 'https://pumpdata.fun/check/' + mint, checkedAt: NOW, sourceAsOf: NOW },
  launch: { createdAt: NOW - 3600, migratedAt: NOW - 600, graduated: true, earlyBuyers: 3,
    earlySupplyShare: 0.25, earlyBuyShare: 0.4, launchSlotBuyout: false,
    sourceUrl: 'https://pumpdata.fun/check/' + mint, checkedAt: NOW, sourceAsOf: NOW },
  kols: { count: 2, buyers: 2, sellers: 1, wallets: ['sample-a', 'sample-b'], lastTradeAt: NOW - 20,
    sourceUrl: 'https://pumpdata.fun/', checkedAt: NOW, sourceAsOf: NOW }, ...patch });
const facts = (patch = {}) => tokenRowFacts({ network: 'solana', mint, now: NOW, ...patch });

test('new and trending categories require provider source membership, including combined pool memberships', () => {
  const freshLookingSearch = { sources: ['dex-search'], createdAt: NOW - 2 };
  assert.equal(tokenSourceMatches(freshLookingSearch, 'new'), false);
  assert.equal(tokenSourceMatches(freshLookingSearch, 'trending'), false);
  assert.equal(tokenSourceMatches(freshLookingSearch, 'all'), true);
  assert.equal(tokenSourceMatches({ sources: ['new-1', 'trending-2', 'top-1'] }, 'new'), true);
  assert.equal(tokenSourceMatches({ sources: ['new-1', 'trending-2', 'top-1'] }, 'trending'), true);
  assert.equal(tokenSourceMatches({ sources: ['search-1', 'renew-1', 'trending-spam'] }, 'trending'), false);
});

test('absent row evidence is unknown, while complete fresh cohort coverage alone can establish a sampled zero', () => {
  const unknown = facts();
  for (const field of ['launchpad', 'kols', 'bundle', 'bonded']) assert.equal(unknown[field].value, 'Unknown');
  assert.equal(facts({ coverage: coverage() }).kols.value, '0 traded');
  assert.match(facts({ coverage: coverage() }).kols.detail, /12 sampled labelled wallets/);
  for (const patch of [{ status: 'partial' }, { truncated: true }, { cohortSize: 0 }, { status: 'unavailable' }]) {
    assert.equal(facts({ coverage: coverage(patch) }).kols.value, 'Unknown');
  }
});

test('row facts enforce exact token and network identity, and never turn a DEX into a launchpad', () => {
  const wrong = evidence({ mint: 'another-mint' });
  const mismatch = facts({ evidence: wrong });
  assert.equal(mismatch.launchpad.value, 'Unknown');
  assert.equal(mismatch.bundle.value, 'Unknown');
  assert.equal(mismatch.bonded.value, 'Unknown');
  assert.equal(facts({ network: 'bsc', evidence: evidence(), coverage: coverage() }).kols.value, 'Unknown');
  assert.equal(facts({ evidence: evidence({ launchpad: undefined }) }).launchpad.value, 'Unknown');
  assert.equal(facts({ evidence: evidence() }).launchpad.value, 'Pump.fun');
});

test('last-hour KOL counts expire with either observation clock and partial counts remain lower bounds', () => {
  const row = evidence();
  assert.equal(facts({ evidence: row, coverage: coverage() }).kols.value, '2 traded');
  assert.equal(facts({ evidence: row, coverage: coverage({ status: 'partial' }) }).kols.value, '≥2 traded');
  assert.match(facts({ evidence: row, coverage: coverage() }).kols.detail, /does not establish current holdings/);
  for (const patch of [
    { checkedAt: NOW - 181 }, { sourceAsOf: NOW - 181 }, { checkedAt: NOW + 31 },
    { sourceAsOf: NOW + 31 }, { status: 'stale' },
  ]) assert.equal(facts({ evidence: row, coverage: coverage(patch) }).kols.value, 'Unknown');
  assert.equal(facts({ evidence: evidence({ kols: { ...row.kols, sourceAsOf: NOW - 181 } }), coverage: coverage() }).kols.value, 'Unknown');
  assert.equal(facts({ evidence: evidence({ kols: { ...row.kols, lastTradeAt: NOW - 3601 } }), coverage: coverage() }).kols.value, 'Unknown');
});

test('early holding and buying percentages remain distinct and never claim a confirmed bundle', () => {
  const row = evidence();
  const held = facts({ evidence: row });
  assert.equal(held.bundle.value, '25% early');
  assert.match(held.bundle.detail, /of supply held at the first 10 seconds/);
  assert.match(held.bundle.detail, /bundle membership is unproven/);
  const bought = facts({ evidence: evidence({ launch: { ...row.launch, earlySupplyShare: null } }) });
  assert.equal(bought.bundle.value, '40% bought');
  assert.match(bought.bundle.detail, /not retained ownership/);
  assert.equal(facts({ evidence: evidence({ launch: { ...row.launch, earlySupplyShare: 4, earlyBuyShare: -1 } }) }).bundle.value, 'Unknown');
});

test('purchase-only opening share does not borrow a settled holdings watermark', () => {
  const launch = { ...evidence().launch, sourceAsOf: null, earlySourceAsOf: NOW - 200,
    queriedThrough: NOW, earlySupplyShare: null, earlyBuyers: null, earlyBuyShare: 0.4 };
  const bought = facts({ evidence: evidence({ launch }) });
  assert.equal(bought.bundle.value, 'Unknown', 'an unverified live watermark cannot support a current purchase metric');
  const held = facts({ evidence: evidence({ launch: { ...launch, earlySupplyShare: 0.25, earlyBuyers: 3 } }) });
  assert.equal(held.bundle.value, '25% early');
  assert.match(held.bundle.detail, /Source as of/);
  assert.doesNotMatch(held.bundle.detail, /Source observation time unavailable/);
});

test('explicit historical bonding and migration remain facts while future or missing events remain unknown', () => {
  const clock = { bondCheckedAt: NOW, bondSourceAsOf: NOW - 10 };
  assert.equal(facts({ ...clock, bond: { mint, bondedAt: NOW - 100000 } }).bonded.value, 'Bonded');
  assert.equal(facts({ ...clock, bond: { mint, bondedAt: NOW - 100000, migratedAt: NOW - 90000 } }).bonded.value, 'Migrated');
  assert.equal(facts({ bond: { mint, bondedAt: NOW - 100000 } }).bonded.value, 'Unknown', 'legacy event values without source dates are not live evidence');
  assert.equal(facts({ bond: { mint, bondedAt: NOW + 100, migratedAt: NOW + 100 } }).bonded.value, 'Unknown');
  assert.equal(facts({ bond: { mint: 'another-mint', bondedAt: NOW - 600 } }).bonded.value, 'Unknown');
  const row = evidence();
  assert.equal(facts({ evidence: evidence({ launch: { ...row.launch, migratedAt: null, graduated: null } }) }).bonded.value, 'Unknown');
  assert.equal(facts({ evidence: evidence({ launch: { ...row.launch, migratedAt: null, graduated: false } }) }).bonded.value, 'Not observed');
});

test('documented PumpData event origin fills the launchpad only for exact Solana token evidence', () => {
  const origin = { network: 'solana', mint, launchpad: 'Pump.fun', provider: 'PumpData', kind: 'migration',
    eventAt: NOW - 600, sourceAsOf: NOW - 300, checkedAt: NOW - 20,
    sourceUrl: 'https://pumpdata.fun/events/since.json?kinds=graduation,migration&since=' + (NOW - 3600) };
  const bond = { mint, migratedAt: origin.eventAt, eventOrigin: origin };
  const result = facts({ bond });
  assert.equal(result.launchpad.value, 'Pump.fun');
  assert.match(result.launchpad.detail, /Exact token migration event reported by PumpData/);
  assert.match(result.launchpad.detail, /Source as of/);
  assert.equal(result.launchpad.sourceUrl, origin.sourceUrl);
  assert.equal(result.bonded.value, 'Migrated');
  assert.equal(facts({ bond: { ...bond, eventOrigin: undefined } }).launchpad.value, 'Unknown');
  assert.equal(facts({ network: 'bsc', bond }).launchpad.value, 'Unknown');
  assert.equal(facts({ bond: { ...bond, mint: 'another-mint' } }).launchpad.value, 'Unknown');
  for (const patch of [
    { mint: 'another-mint' }, { network: 'bsc' }, { provider: 'Unknown' }, { launchpad: 'Other' },
    { kind: 'trade' }, { eventAt: NaN }, { eventAt: NOW + 600 }, { eventAt: NOW - 500 },
    { checkedAt: NOW + 600 }, { checkedAt: NOW - 181 }, { checkedAt: null }, { sourceAsOf: NOW + 600 }, { sourceAsOf: 'invalid' },
    { sourceAsOf: NOW - 1000 }, { sourceUrl: 'https://example.test/events/since.json' },
    { sourceUrl: 'https://pumpdata.fun/trades/since.json' },
  ]) assert.equal(facts({ bond: { ...bond, eventOrigin: { ...origin, ...patch } } }).launchpad.value, 'Unknown');
  const unknownWatermark = facts({ bond: { ...bond, eventOrigin: { ...origin, sourceAsOf: null } } });
  assert.equal(unknownWatermark.launchpad.value, 'Unknown');
});

test('stale, future or missing source receipts never populate current row evidence', () => {
  const row = evidence();
  for (const checkedAt of [NOW - 181, NOW + 31, NaN, null]) {
    const result = facts({ evidence: evidence({
      launchpad: { ...row.launchpad, checkedAt },
      launch: { ...row.launch, checkedAt },
      kols: { ...row.kols, checkedAt },
    }), coverage: coverage() });
    for (const field of ['launchpad', 'kols', 'bundle', 'bonded']) assert.equal(result[field].value, 'Unknown', field + ' requires a current retrieval');
  }
  for (const sourceAsOf of [null, NaN, NOW + 31]) {
    const result = facts({ evidence: evidence({ launchpad: { ...row.launchpad, sourceAsOf },
      launch: { ...row.launch, sourceAsOf, earlySourceAsOf: sourceAsOf }, kols: { ...row.kols, sourceAsOf } }), coverage: coverage() });
    for (const field of ['launchpad', 'kols', 'bundle', 'bonded']) assert.equal(result[field].value, 'Unknown', field + ' requires a valid source observation time');
  }
  const dynamic = facts({ evidence: evidence({ launch: { ...row.launch, sourceAsOf: NOW - 181,
    earlySupplyShare: null, migratedAt: null, graduated: false } }) });
  assert.equal(dynamic.bundle.value, 'Unknown');
  assert.equal(dynamic.bonded.value, 'Unknown');
});

test('live KOL rows cannot mix different snapshots or manufacture counts from invalid windows', () => {
  const row = evidence();
  for (const patch of [
    { sourceAsOf: NOW - 1 }, { checkedAt: NOW - 1 }, { lastTradeAt: NOW + 1 },
    { count: 13 }, { buyers: -1 }, { buyers: 3 }, { sellers: null }, { buyers: 0, sellers: 0 },
  ]) assert.equal(facts({ evidence: evidence({ kols: { ...row.kols, ...patch } }), coverage: coverage() }).kols.value, 'Unknown');
  for (const patch of [{ from: null }, { from: NOW + 1 }, { from: NOW - 3500 }, { cohortSize: 1.5 }]) {
    assert.equal(facts({ coverage: coverage(patch) }).kols.value, 'Unknown');
  }
});

test('a fresh exact-token opening check can supply settled concentration with its historical timestamp', () => {
  const opening = { mint, createdAt: NOW - 100000, buyersFirst10s: 4, supplyShareAt10s: 0.32,
    sourceUrl: 'https://pumpdata.fun/check/' + mint, checkedAt: NOW, sourceAsOf: NOW - 50000 };
  const result = facts({ opening });
  assert.equal(result.bundle.value, '32% early');
  assert.match(result.bundle.detail, /4 early buyers/);
  assert.match(result.bundle.detail, /first 10 seconds/);
  assert.match(result.bundle.detail, /bundle membership is unproven/);
  assert.match(result.bundle.detail, /Source as of/);
  assert.equal(result.bundle.sourceUrl, opening.sourceUrl);
  for (const patch of [
    { mint: 'another-mint' }, { checkedAt: NOW - 181 }, { checkedAt: NOW + 31 }, { checkedAt: null },
    { sourceAsOf: null }, { sourceAsOf: NOW + 31 }, { sourceAsOf: opening.createdAt + 9 },
    { createdAt: NOW - 5, sourceAsOf: NOW + 10 }, { createdAt: NaN }, { buyersFirst10s: null },
    { buyersFirst10s: 1.5 }, { buyersFirst10s: 0 }, { supplyShareAt10s: -1 }, { supplyShareAt10s: 2 },
  ]) assert.equal(facts({ opening: { ...opening, ...patch } }).bundle.value, 'Unknown');
  assert.equal(facts({ opening, network: 'bsc' }).bundle.value, 'Unknown');
  assert.equal(facts({ opening: { ...opening, buyersFirst10s: 0, supplyShareAt10s: 0 } }).bundle.value, '0% early');
});

test('compact results retain semantic column headers, accessible scrolling, exact CA actions and honest missing flow', async () => {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const source = (await readFile(new URL('../components/token-results.tsx', import.meta.url), 'utf8'))
    .replace("import s from './token-results.module.css';", 'const s = new Proxy({}, {get: (_, key) => String(key)});')
    .replace("from './table-size'", 'from ' + JSON.stringify(tableSizeModule))
    .replace("from '@/lib/proof/token-project-links.mjs'", 'from ' + JSON.stringify(new URL('../lib/proof/token-project-links.mjs', import.meta.url).href));
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react\/jsx-runtime|lucide-react)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
  const { TokenResultsTable, TokenIdentity, TokenFlow } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  const h = createElement;
  const html = renderToStaticMarkup(h(TokenResultsTable, { label: 'Trending results', order: 'Top 1 of 1 · Momentum rating', columns: [
    { key: 'token', label: '# / Token' }, { key: 'flow', label: '5m buys / sells' },
  ] }, h('tr', null,
    h('th', { scope: 'row', className: 'identityCell' }, h(TokenIdentity, { rank: 1, icon: null, label: h('a', { href: '/chart' }, 'TOKEN'), name: 'TOKEN', address: mint, copyAddress: async () => {} })),
    h('td', null, h(TokenFlow, { buys: null, sells: null })),
  )));
  assert.match(html, /<table/);
  assert.doesNotMatch(html, /table options/);
  assert.doesNotMatch(html, /data-table-size=/);
  assert.equal((html.match(/scope="col"/g) || []).length, 2);
  assert.match(html, /scope="row"/);
  assert.match(html, /role="region"[^>]*tabindex="0"/);
  assert.match(html, /Rank 1/);
  assert.match(html, /Copy exact contract address for TOKEN/);
  assert.ok(html.includes(`title="${mint}"`));
  assert.doesNotMatch(html, /unknown|—|No trades/i);
});
