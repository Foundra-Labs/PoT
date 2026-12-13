import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { enforceAlphaDailyRate, enforceMarketSnapshotDailyRate, enforceMarketAnalystDailyRate, enforceMintXDailyRate, enforceTrendingExampleDailyRate, enforceLaunchReceiptDailyRate, enforceLaunchFundingDailyRate, alphaDailyLimit, marketDailyLimit, analystDailyLimit, xDailyLimit, trendingDailyLimit, launchDailyLimit, fundingDailyLimit } from '../lib/proof/request-security.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const env = { POT_DEMO: '1' };
const origin = 'https://proofoftouch.com';
const mint = 'So11111111111111111111111111111111111111112';
const request = (path, method = 'GET') => new Request(origin + path, { method });

test('beta root serves the no-wallet page and permits the fixed receipt URL', () => {
  const source = request('/?view=credits');
  const routed = publicAlphaRequest(source, env);
  assert.equal(routed.url, origin + '/public-alpha');
  assert.equal(publicAlphaRequest(source, {}), source);
  const digest = 'a'.repeat(64);
  const shared = publicAlphaRequest(request('/?mint=' + mint), env);
  assert.equal(shared.url, origin + '/public-alpha?mint=' + mint);
  const tokenPage = publicAlphaRequest(request('/t/' + mint), env);
  assert.equal(tokenPage.url, origin + '/public-alpha?mint=' + mint);
  const withApi = publicAlphaRequest(request('/t/' + mint + '?api=1'), env);
  assert.equal(withApi.url, origin + '/public-alpha?mint=' + mint + '&api=1');
  assert.equal(publicAlphaRequest(request('/?api=1'), env).url, origin + '/public-alpha?api=1');
  assert.equal(publicAlphaRequest(request('/api/health'), env).url, origin + '/api/health');
  const head = request('/api/health', 'HEAD');
  assert.equal(publicAlphaRequest(head, env), head);
  for (const url of ['/launch-receipt?report=' + digest, '/api/launch-receipt?report=' + digest, '/api/launch-funding?mint=' + mint + '&buyer=' + mint, '/api/trending-example', '/api/live-launch-receipt?mint=' + mint, '/api/mint-quick-check?mint=' + mint, '/api/mint-market-snapshot?mint=' + mint, '/api/mint-market-snapshot?mint=' + mint + '&pool=' + mint, '/api/mint-x-mentions?mint=' + mint, '/mint-investigation?report=abr',
    '/api/mint-investigation?report=abr', '/api/explain?mint=' + mint, '/api/explain?mint=' + mint + '&receipt=' + digest, '/api/share-card?mint=' + mint, '/_next/static/chunks/home.js', '/assets/main-test.css', '/proof-mark.png', '/llms.txt',
    '/api/token-info?mint=' + mint, '/api/token-search?q=BONK', '/api/holders?mint=' + mint, '/wallet', '/api/wallet-health?address=' + mint, '/api/wallet-health?id=' + 'a'.repeat(32), '/api/wallet-health?id=' + 'ab'.repeat(16) + '&share=1',
    '/assets/fonts/Geist-Variable.woff2', '/assets/fonts/GeistMono-Variable.woff2', '/methodology', '/scanner', '/api/scanner?tab=movers', '/api/scanner?tab=early', '/support', '/receipt/' + mint, '/api/share-card?mint=' + mint + '&v=risk-some-concerns',
    '/receipt/' + mint + '?snapshot=' + digest, '/api/share-card?mint=' + mint + '&v=' + digest]) {
    const req = request(url);
    assert.equal(publicAlphaRequest(req, env), req);
  }
  const posted = request('/api/support/queue', 'POST');
  assert.equal(publicAlphaRequest(posted, env), posted);
  for (const path of ['/api/analytics', '/api/mint-x-mentions?mint=' + mint, '/api/verdict-receipt?mint=' + mint + '&snapshot=' + digest]) {
    const submitted = request(path, 'POST');
    assert.equal(publicAlphaRequest(submitted, env), submitted);
  }
  const reply = request('/api/support/queue/' + 'a'.repeat(8) + '-1111-4111-8111-' + 'b'.repeat(12) + '/reply', 'POST');
  assert.equal(publicAlphaRequest(reply, env), reply);
  assert.equal(publicAlphaRequest(request('/api/support/queue'), env).url, origin + '/api/support/queue');
});

test('a wallet link with a valid base58 address passes the gate and the page renders the briefing', async () => {
  const live = '6tZT9AUcQn4iHMH79YZEXSy55kDLQ4VbA3PMtfLVNsFX';
  const allowed = request('/wallet?address=' + live);
  const passed = publicAlphaRequest(allowed, env);
  assert.equal(passed, allowed);
  assert.equal(passed.url, origin + '/wallet?address=' + live);
  const page = readFileSync(new URL('../app/wallet/page.tsx', import.meta.url), 'utf8');
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(page, /<WalletHealth/);
  assert.match(view, /walletPageAddress\(new URLSearchParams\(window\.location\.search\)\.get\('address'\)/);
  assert.match(view, /void load\(shared\)/);
  assert.match(view, />Briefing/);
  const invalid = publicAlphaRequest(request('/wallet?address=not-a-wallet'), env);
  assert.equal(invalid.status, 404);
  assert.equal(await invalid.text(), 'Not available in the public alpha.');
  const extra = publicAlphaRequest(request('/wallet?address=' + live + '&share=1'), env);
  assert.equal(extra.status, 404);
});

test('public alpha does not route privileged pages, API records or writes', () => {
  for (const [url, method] of [
    ['/api/live-launch-receipt?mint=' + mint, 'POST'], ['/api/live-launch-receipt?mint=' + mint + '&page=2', 'GET'],
    ['/api/trending-example?mint=' + mint, 'GET'], ['/api/trending-example', 'POST'],
    ['/api/launch-funding?mint=' + mint, 'GET'], ['/api/launch-funding?mint=' + mint + '&buyer=bad', 'GET'],
    ['/api/launch-funding?mint=' + mint + '&buyer=' + mint, 'POST'],
    ['/api/launch-funding?mint=' + mint + '&buyer=' + mint + '&pay=1', 'GET'], ['/api/account?summary=1', 'GET'], ['/api/chain-scans', 'POST'], ['/api/wallet', 'POST'],
    ['/admin', 'GET'], ['/api/admin', 'GET'], ['/api/support', 'POST'], ['/api/swap', 'POST'],
    ['/daily-deep-scan', 'GET'], ['/case/abr', 'GET'], ['/api/token-health?mint=' + mint, 'GET'],
    ['/api/mint-quick-check?mint=' + mint + '&mint=' + mint, 'GET'], ['/api/mint-quick-check?mint=' + mint, 'POST'],
    ['/api/mint-x-mentions?mint=JUP', 'POST'], ['/api/mint-x-mentions?mint=JUP','GET'],
    ['/api/mint-x-mentions?mint='+mint+'&query=wrong','GET'], ['/api/mint-x-mentions?mint='+mint+'&mint='+mint,'GET'],
    ['/api/mint-market-snapshot?mint=' + mint + '&pool=not-a-pool', 'GET'],
    ['/api/mint-market-snapshot?mint=' + mint + '&pool=' + mint + '&pool=' + mint, 'GET'],
    ['/api/mint-market-snapshot?mint=' + mint, 'POST'], ['/api/mint-market-snapshot?mint=' + mint + '&network=base', 'GET'],
    ['/api/mint-market-snapshot?mint=SOL', 'GET'], ['/api/token-market?mint=' + mint, 'GET'],
    ['/api/mint-investigation?report=abr&report=private', 'GET'], ['/api/mint-investigation?report=private', 'GET'],
    ['/api/mint-investigation?report=abr', 'POST'], ['/api/mint-investigation?report=abr&mint=' + mint,'GET'],
    ['/assets/private.json', 'GET'], ['/public-alpha', 'GET'], ['/api/health?verbose=1', 'GET'], ['/t/not-a-mint', 'GET'],
    ['/api/explain?mint=' + mint, 'POST'], ['/api/explain?mint=SOL', 'GET'],
    ['/api/explain?mint=' + mint + '&receipt=' + 'a'.repeat(64) + '&extra=1', 'GET'],
    ['/api/share-card?mint=' + mint, 'POST'], ['/api/share-card?mint=' + mint + '&pool=' + mint, 'GET'],
    ['/api/share-card?mint=' + mint + '&v=a&v=b', 'GET'], ['/receipt/' + mint + '?snapshot=wrong', 'GET'],
    ['/api/verdict-receipt?mint=' + mint + '&snapshot=wrong', 'POST'],
    ['/api/verdict-receipt?mint=' + mint + '&snapshot=' + 'a'.repeat(64), 'GET'],
    ['/wallet?mint=' + mint, 'GET'], ['/wallet?address=not-a-wallet', 'GET'], ['/wallet?address=' + mint + '&share=1', 'GET'], ['/wallet?address=' + mint, 'POST'], ['/api/wallet-health', 'GET'], ['/api/wallet-health?address=bad', 'GET'], ['/api/wallet-health?address=' + mint, 'POST'],
    ['/api/wallet-health?card=1&red=9999&share=1&address=' + mint, 'GET'], ['/api/wallet-health?id=' + 'a'.repeat(32) + '&address=' + mint, 'GET'],
    ['/terms?x=1', 'GET'], ['/privacy?x=1', 'GET'], ['/terms', 'POST'], ['/privacy', 'POST'], ['/terms/x', 'GET'], ['/privacyx', 'GET'],
  ]) assert.equal(publicAlphaRequest(request(url, method), env).status, 404, method + ' ' + url);
});

test('daily cap is shared and atomic, then resets at the UTC boundary', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceAlphaDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: alphaDailyLimit - 1 }), 'mint-alpha-daily:v1');
  const results = await Promise.allSettled([enforceAlphaDailyRate(store, now), enforceAlphaDailyRate(store, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 429);
  await enforceAlphaDailyRate(store, now + 60_000);
});

test('every public nav link resolves under the alpha allowlist', () => {
  const files = ['../components/public-proof-shell.tsx', '../components/mint-quick-check.tsx', '../components/wallet-pill.tsx'];
  const hrefs = new Set();
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const match of source.matchAll(/href="(\/[^"]*)"/g)) hrefs.add(match[1]);
  }
  assert.ok(hrefs.has('/wallet'));
  assert.ok(hrefs.has('/methodology'));
  assert.ok(hrefs.has('/'));
  for (const href of hrefs) {
    if (href === '/admin') {
      assert.equal(publicAlphaRequest(request(href), env).status, 404);
      continue;
    }
    if (href === '/api/auth/x') {
      assert.equal(publicAlphaRequest(request(href), env).status, 404);
      const enabled = publicAlphaRequest(request(href), { ...env, POT_X_CLIENT_ID: 'runtime-x-client', POT_X_CLIENT_SECRET: 'runtime-x-secret' });
      assert.equal(enabled instanceof Response, false);
      continue;
    }
    const result = publicAlphaRequest(request(href), env);
    assert.notEqual(result instanceof Response && result.status === 404, true, href);
  }
});

test('private password check still runs before the optional no-login routing', () => {
  const worker = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  assert.ok(worker.indexOf('await stagingGate(request, env)') < worker.indexOf('publicAlphaRequest(request, env)'));
});

test('market budget resets at midnight and cannot consume the mint budget', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceMarketSnapshotDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: marketDailyLimit - 1 }), 'mint-market-daily:v1');
  const results = await Promise.allSettled([enforceMarketSnapshotDailyRate(store, now), enforceMarketSnapshotDailyRate(store, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 429);
  await enforceAlphaDailyRate(store, now);
  await enforceMarketSnapshotDailyRate(store, now + 60_000);
});

test('Analyst credits have a distinct atomic daily budget', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceMarketAnalystDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: analystDailyLimit - 1 }), 'mint-market-analyst-daily:v1');
  const results = await Promise.allSettled([enforceMarketAnalystDailyRate(store, now), enforceMarketAnalystDailyRate(store, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 429);
  await enforceMarketSnapshotDailyRate(store, now);
  await enforceMarketAnalystDailyRate(store, now + 60_000);
});

test('the public X allowance is atomic and separate from the other budgets', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceMintXDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: xDailyLimit - 1 }), 'mint-x-links-daily:v1');
  const results = await Promise.allSettled([enforceMintXDailyRate(store, now), enforceMintXDailyRate(store, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 429);
  await enforceMarketSnapshotDailyRate(store, now);
  await enforceMintXDailyRate(store, now + 60_000);
});

test('the homepage trending budget is separate and atomic', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceTrendingExampleDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: trendingDailyLimit - 1 }), 'alpha-trending-daily:v1');
  const results = await Promise.allSettled([enforceTrendingExampleDailyRate(store, now), enforceTrendingExampleDailyRate(store, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 429);
  await enforceMarketAnalystDailyRate(store, now);
  await enforceTrendingExampleDailyRate(store, now + 60_000);
});

test('live launch reads have a distinct daily allowance', async t => {
  const db = sqliteAdapter(); t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceLaunchReceiptDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: launchDailyLimit - 1 }), 'alpha-launch-receipt-daily:v1');
  const results = await Promise.allSettled([enforceLaunchReceiptDailyRate(store, now), enforceLaunchReceiptDailyRate(store, now)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 429);
  await enforceAlphaDailyRate(store, now);
});

test('funding work has its own atomic budget', async t => {
  const db = sqliteAdapter(); t.after(() => db.database.close());
  const store = new EvidenceStore(db);
  const now = Date.UTC(2026,11,2,23,59,0);
  await enforceLaunchFundingDailyRate(store, now);
  await store.run('UPDATE system_state SET value_json=? WHERE key=?',
    JSON.stringify({ window: Math.floor(now / 86_400_000), used: fundingDailyLimit - 1 }), 'alpha-launch-funding-daily:v1');
  const results = await Promise.allSettled([enforceLaunchFundingDailyRate(store, now), enforceLaunchFundingDailyRate(store, now)]);
  assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
  assert.equal(results.find(row=>row.status==='rejected').reason.status,429);
  await enforceLaunchReceiptDailyRate(store, now);
});
