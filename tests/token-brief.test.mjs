import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

const resolver = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) return next(new URL('../' + specifier.slice(2) + '.ts', import.meta.url).href, context);
  return next(['./newly-bonded', './setup-risk', './token-scanner'].includes(specifier) ? specifier + '.ts' : specifier, context);
} });
const { createTokenBriefLoader, exactBriefMarket, exactDexBriefMarket, TokenBriefError, tokenBriefTarget } = await import('../lib/proof/token-brief.ts');
const { createSetupRiskLoader } = await import('../lib/proof/setup-risk.ts');
const { GET } = await import('../app/api/token-brief/route.ts');
resolver.deregister();

const NOW = 2_000_000_000;
const mint = encode58(new Uint8Array(32).fill(7));
const pool = encode58(new Uint8Array(32).fill(8));
const other = encode58(new Uint8Array(32).fill(9));
const target = { network: 'solana', mint, pool };
const body = (override = {}) => ({ data: { type: 'pool', id: 'solana_' + pool,
  attributes: { address: pool, name: 'Example / SOL', pool_created_at: new Date((NOW - 7200) * 1000).toISOString(),
    base_token_price_usd: '0.01', market_cap_usd: '500000', fdv_usd: '600000', reserve_in_usd: '15000',
    volume_usd: { m5: '1200', h1: '12000', h24: '100000' }, price_change_percentage: { m5: '2', h1: '4', h24: '8' },
    transactions: { m5: { buys: 15, sells: 10 }, h1: { buys: 100, sells: 80 } }, ...override },
  relationships: { base_token: { data: { id: 'solana_' + mint } }, dex: { data: { id: 'raydium' } } },
}, included: [{ type: 'token', id: 'solana_' + mint, attributes: { address: mint, name: 'Example', symbol: 'EX' } }] });
const dexBody = (override = {}) => ({ pairs: [{ chainId: 'solana', pairAddress: pool, dexId: 'raydium',
  baseToken: { address: mint, name: 'Example', symbol: 'EX' },
  quoteToken: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL' },
  pairCreatedAt: (NOW - 7200) * 1000, priceUsd: '0.02', marketCap: 700000, fdv: 800000,
  liquidity: { usd: 25000 }, volume: { m5: 2400, h1: 24000, h24: 200000 },
  priceChange: { m5: 3, h1: 5, h24: 9 }, txns: { m5: { buys: 20, sells: 12 }, h1: { buys: 150, sells: 110 } },
  ...override,
}] });
const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
const evidence = async () => ({ checkedAt: NOW, checks: [
  { title: 'Mint authority active', detail: 'An address can mint more supply.', level: 'avoid', source: 'RugCheck', url: 'https://rugcheck.xyz/tokens/' + mint },
  { title: 'Early-buyer concentration', detail: 'A launch-window sample returned.', level: 'observed', source: 'PumpData', url: 'https://pumpdata.fun/check/' + mint },
] });

test('target validation rejects arbitrary URLs, unsupported networks, native tokens, malformed keys and token-as-pool', () => {
  for (const candidate of [
    { ...target, network: 'unknown' }, { ...target, mint: 'https://example.com/token' },
    { ...target, pool: mint }, { ...target, mint: 'A'.repeat(32) },
    { ...target, mint: 'So11111111111111111111111111111111111111112' },
    { ...target, pool: '11111111111111111111111111111111' },
  ]) assert.throws(() => tokenBriefTarget(candidate.network, candidate.mint, candidate.pool),
    error => error instanceof TokenBriefError && error.code === 'invalid_target');
  assert.deepEqual(tokenBriefTarget('bsc', '0x' + 'A'.repeat(40), '0x' + 'B'.repeat(64)),
    { network: 'bsc', mint: '0x' + 'a'.repeat(40), pool: '0x' + 'b'.repeat(64) });
});

test('exact identity mismatch fails before any risk fanout and never returns unrelated metrics', async () => {
  for (const change of [
    value => { value.data.attributes.address = other; },
    value => { value.data.id = 'solana_' + other; },
    value => { value.data.relationships.base_token.data.id = 'solana_' + other; },
    value => { value.data.relationships.base_token.data.id = 'bsc_' + mint; },
    value => { value.included[0].attributes.address = other; },
  ]) {
    const payload = body(); change(payload); let risks = 0, markets = 0;
    const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => { markets++; return json(payload); },
      loadRisk: async () => { risks++; return evidence(); } });
    await assert.rejects(load(target), error => error instanceof TokenBriefError && error.code === 'identity_mismatch');
    assert.equal(risks, 0);
    assert.equal(markets, 1, 'an explicit Gecko identity mismatch must not be masked by recovery');
  }
  assert.equal(exactBriefMarket(target, { data: null }, NOW), null);
});

test('bounded report preserves exact metrics, source citations, concerns and zero-credit preview billing', async () => {
  const requests = []; let riskInput;
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async (url, init) => { requests.push({ url, init }); return json(body()); },
    loadRisk: async (network, input) => { riskInput = input; return evidence(); } });
  const result = await load(target);
  assert.deepEqual(result.target, target);
  assert.deepEqual(result.billing, { mode: 'preview', creditsCharged: 0 });
  assert.equal(result.market.marketCap, 500000);
  assert.equal(result.market.fdv, 600000);
  assert.equal(result.market.pool, pool);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.coverage, { available: 3, total: 3 });
  assert.ok(result.checks.some(check => check.level === 'concern' && check.title === 'Mint authority active'));
  assert.ok(result.checks.every(check => check.source && check.url.startsWith('https://')));
  assert.ok(result.limitations.some(item => item.includes('not a safety clearance')));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.redirect, 'manual');
  assert.equal(requests[0].url, 'https://api.geckoterminal.com/api/v2/networks/solana/pools/' + pool + '?include=base_token,dex');
  assert.equal(riskInput.createdAt, NOW - 7200);
  assert.equal('bondedAt' in riskInput, false);
  assert.equal('migratedAt' in riskInput, false);
  assert.equal('rank' in riskInput, false);
  assert.deepEqual(result.execution, { durationMs: 0, requestBudget: 3, marketRequestsAttempted: 1, riskRequestsMaximum: 2, riskRequestsMeasured: false });
});

test('missing risk sources and cap remain unknown, with FDV never substituted for market cap', async () => {
  let requests = 0;
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => { requests++; return json(body({ market_cap_usd: null })); },
    loadRisk: async () => { throw new Error('Source unavailable'); } });
  const result = await load(target);
  assert.equal(result.market.marketCap, null);
  assert.equal(result.market.fdv, 600000);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.coverage, { available: 1, total: 3 });
  assert.deepEqual(result.sources.map(source => source.status), ['partial', 'unavailable', 'unavailable']);
  assert.ok(result.checks.filter(check => check.id.startsWith('security') || check.id.startsWith('launch')).every(check => check.level === 'unknown'));
  assert.equal(result.billing.creditsCharged, 0);
  assert.equal(requests, 1, 'partial usable Gecko metrics do not trigger another provider or mix snapshots');
});

test('risk groups retain each cached provider retrieval time instead of the new brief assembly time', async () => {
  let now = NOW * 1000;
  const load = createTokenBriefLoader({ clock: () => now, fetch: async () => json(body()), loadRisk: async () => ({
    ...await evidence(), checkedAt: NOW - 200, sources: [
      { name: 'RugCheck', checkedAt: NOW - 90 }, { name: 'PumpData', checkedAt: NOW - 30 },
    ],
  }) });
  const first = await load(target);
  assert.equal(first.sources.find(source => source.id === 'security').checkedAt, NOW - 90);
  assert.equal(first.sources.find(source => source.id === 'launch').checkedAt, NOW - 30);
  assert.equal(first.fetchedAt, NOW);
  assert.equal(first.status, 'complete');
  assert.ok(first.sources.every(source => source.checkedAt <= first.fetchedAt));
  now += 20000;
  const cached = await load(target);
  assert.equal(cached.cached, true);
  assert.deepEqual(cached.sources, first.sources);
  assert.equal(cached.fetchedAt, first.fetchedAt);
});

test('risk groups use a valid original aggregate time when matching provider timestamps are missing or invalid', async () => {
  for (const providerTime of [undefined, 0, NaN, Infinity, NOW + 1, NOW - 0.5]) {
    const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => json(body()), loadRisk: async () => ({
      ...await evidence(), checkedAt: NOW - 90,
      sources: [{ name: 'Unrelated source', checkedAt: NOW }, { name: 'RugCheck', checkedAt: providerTime }],
    }) });
    const result = await load(target);
    assert.equal(result.sources.find(source => source.id === 'security').checkedAt, NOW - 90);
    assert.equal(result.sources.find(source => source.id === 'launch').checkedAt, NOW - 90);
    assert.equal(result.status, 'complete');
  }
});

test('unverifiable risk timestamps cannot turn findings into apparently fresh current evidence', async () => {
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => json(body()), loadRisk: async () => ({
    ...await evidence(), checkedAt: NOW + 100, sources: [{ name: 'RugCheck', checkedAt: -1 }],
  }) });
  const result = await load(target);
  assert.deepEqual(result.coverage, { available: 1, total: 3 });
  const riskGroups = result.sources.filter(source => source.id !== 'market');
  assert.ok(riskGroups.every(source => source.status === 'unavailable' && source.checkedAt === NOW));
  assert.ok(riskGroups.every(source => source.detail.includes('retrieval time could not be verified')));
  assert.ok(result.checks.filter(check => !check.id.startsWith('market-')).every(check => check.level === 'unknown'));
});

test('exact DEX recovery preserves the failed source, original times, provider-only metrics and bounded request accounting', async () => {
  let now = NOW * 1000, riskInput;
  const requests = [];
  const load = createTokenBriefLoader({ clock: () => now, fetch: async (url, init) => {
    requests.push({ url: String(url), init });
    now += 1000;
    if (requests.length === 1) return new Response('{}', { status: 429, headers: { 'Retry-After': '60' } });
    return json(dexBody());
  }, loadRisk: async (network, input) => { riskInput = input; now += 1000; return { checkedAt: NOW + 3, checks: [] }; } });
  const result = await load(target), source = result.sources.find(source => source.id === 'market');
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.coverage, { available: 1, total: 3 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, 'https://api.dexscreener.com/latest/dex/pairs/solana/' + pool);
  assert.ok(requests.every(request => request.init.redirect === 'manual' && request.init.credentials === 'omit'));
  assert.equal(result.market.mint, mint);
  assert.equal(result.market.pool, pool);
  assert.equal(result.market.priceUsd, 0.02);
  assert.equal(result.market.marketCap, 700000);
  assert.equal(result.market.fdv, 800000);
  assert.equal(result.market.liquidity, 25000);
  assert.equal(result.market.volume.m5, 2400);
  assert.equal(result.market.txns.m5.buys, 20);
  assert.deepEqual(result.market.sources, ['DEX Screener']);
  assert.equal(result.market.checkedAt, NOW + 2);
  assert.equal(result.market.marketCapSource, 'DEX Screener');
  assert.equal(riskInput.createdAt, NOW - 7200);
  const dexUrl = 'https://dexscreener.com/solana/' + pool;
  assert.equal(result.market.sourceUrl, dexUrl);
  assert.equal(source.url, dexUrl);
  assert.equal(source.checkedAt, NOW + 2);
  assert.equal(source.status, 'ok');
  assert.match(source.detail, /after GeckoTerminal was unavailable/);
  assert.deepEqual(source.attempts.map(attempt => [attempt.provider, attempt.status, attempt.checkedAt]),
    [['GeckoTerminal', 'unavailable', NOW + 1], ['DEX Screener', 'ok', NOW + 2]]);
  assert.match(source.attempts[0].detail, /rate/i);
  assert.equal(source.attempts[0].url, 'https://www.geckoterminal.com/solana/pools/' + pool);
  assert.ok(source.attempts.every(attempt => attempt.checkedAt <= result.fetchedAt));
  assert.ok(result.checks.filter(check => check.id.startsWith('market-')).every(check => check.source === 'DEX Screener' && check.url === dexUrl));
  assert.deepEqual(result.execution, { durationMs: 3000, requestBudget: 4, marketRequestsAttempted: 2,
    riskRequestsMaximum: 2, riskRequestsMeasured: false });
  assert.equal(result.billing.creditsCharged, 0);
  now += 20000;
  const saved = await load(target);
  assert.equal(saved.cached, true);
  assert.equal(saved.fetchedAt, result.fetchedAt);
  assert.deepEqual(saved.sources[0].attempts, source.attempts);
  assert.equal(saved.market.checkedAt, NOW + 2);
  assert.equal(requests.length, 2);
});

test('DEX recovery never substitutes FDV, guesses missing counts or accepts a different chain, pool or base token', async () => {
  const partial = exactDexBriefMarket(target, dexBody({ marketCap: null, volume: { m5: null },
    txns: { m5: { buys: 1.2, sells: 0 } } }), NOW);
  assert.equal(partial.marketCap, null);
  assert.equal(partial.fdv, 800000);
  assert.equal(partial.volume.m5, null);
  assert.deepEqual(partial.txns.m5, { buys: null, sells: 0 });
  for (const change of [
    payload => { payload.pairs[0].chainId = 'bsc'; },
    payload => { payload.pairs[0].pairAddress = other; },
    payload => { payload.pairs[0].baseToken.address = other; payload.pairs[0].quoteToken.address = mint; },
    payload => { payload.pairs.push({ ...payload.pairs[0], pairAddress: other, liquidity: { usd: 10000000 } }); },
  ]) {
    const payload = dexBody(); change(payload); let risks = 0, requests = 0;
    const load = createTokenBriefLoader({ clock: () => NOW * 1000,
      fetch: async () => ++requests === 1 ? json({}, 503) : json(payload),
      loadRisk: async () => { risks++; return evidence(); } });
    await assert.rejects(load(target), error => error instanceof TokenBriefError && error.code === 'identity_mismatch');
    assert.equal(requests, 2);
    assert.equal(risks, 0);
  }
  for (const payload of [{}, { pairs: null }, { pairs: [] }, { pairs: [{}] }, dexBody({ baseToken: {} })]) {
    assert.equal(exactDexBriefMarket(target, payload, NOW), null);
  }
});

test('DEX recovery accepts exact normalized BSC identity and never requests unsupported Robinhood recovery', async () => {
  const evm = tokenBriefTarget('bsc', '0x' + 'a'.repeat(40), '0x' + 'b'.repeat(64));
  const parsed = exactDexBriefMarket(evm, dexBody({ chainId: 'bsc', pairAddress: '0x' + 'B'.repeat(64),
    baseToken: { address: '0x' + 'A'.repeat(40), symbol: 'EX' } }), NOW);
  assert.equal(parsed.pool, evm.pool);
  assert.equal(parsed.mint, evm.mint);
  assert.equal(parsed.network, 'bsc');
  let requests = 0;
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => { requests++; return json({}, 503); },
    loadRisk: async () => ({ checkedAt: NOW, checks: [] }) });
  const result = await load({ ...evm, network: 'robinhood' });
  assert.equal(requests, 1);
  assert.equal(result.market, null);
  assert.equal(result.execution.requestBudget, 3);
  assert.equal(result.sources[0].attempts.length, 1);
});

test('unusable DEX recovery retains both failures and never upgrades missing source coverage', async () => {
  let requests = 0;
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => ++requests === 1
    ? new Response('{}', { status: 429, headers: { 'Retry-After': '60' } }) : json({ pairs: [] }),
  loadRisk: async () => ({ checkedAt: NOW, checks: [] }) });
  const result = await load(target);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.market, null);
  assert.deepEqual(result.coverage, { available: 0, total: 3 });
  assert.deepEqual(result.sources[0].attempts.map(attempt => attempt.status), ['unavailable', 'unavailable']);
  assert.match(result.sources[0].attempts[0].detail, /rate/i);
  assert.match(result.sources[0].attempts[1].detail, /did not supply/);
  assert.equal(result.execution.requestBudget, 4);
  assert.equal(result.execution.marketRequestsAttempted, 2);
  assert.equal(requests, 2);
  assert.equal(result.billing.creditsCharged, 0);
});

test('unresponsive DEX recovery obeys the same whole-job deadline without starting risk fanout', async () => {
  let requests = 0, risks = 0, recoverySignal;
  const load = createTokenBriefLoader({ timeoutMs: 30, fetch: async (url, init) => {
    if (++requests === 1) return json({}, 503);
    recoverySignal = init.signal;
    return new Promise(() => {});
  }, loadRisk: async () => { risks++; return evidence(); } });
  const started = Date.now(), result = await load(target);
  assert.ok(Date.now() - started < 1000);
  assert.equal(recoverySignal.aborted, true);
  assert.equal(requests, 2);
  assert.equal(risks, 0);
  assert.equal(result.execution.riskRequestsMaximum, 0);
  assert.equal(result.execution.requestBudget, 4);
  assert.equal(result.status, 'unavailable');
});

test('cancelled fallback caller cannot abort another caller or cause duplicate recovery calls', async () => {
  let finish, startedRecovery, requests = 0;
  const recoveryStarted = new Promise(resolve => { startedRecovery = resolve; });
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => {
    if (++requests === 1) return json({}, 503);
    startedRecovery();
    return new Promise(resolve => { finish = resolve; });
  }, loadRisk: evidence });
  const controller = new AbortController(), cancelled = load(target, controller.signal), surviving = load(target);
  await recoveryStarted;
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  finish(json(dexBody()));
  const result = await surviving;
  assert.equal(result.market.mint, mint);
  assert.equal(result.market.pool, pool);
  assert.equal(requests, 2);
  assert.equal((await load(target)).cached, true);
  assert.equal(requests, 2);
});

test('all missing providers produce an unavailable brief with explicit unknowns, never a clear result', async () => {
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => json({}, 503),
    loadRisk: async () => ({ checkedAt: NOW, checks: [] }) });
  const result = await load(target);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.market, null);
  assert.deepEqual(result.coverage, { available: 0, total: 3 });
  assert.ok(result.checks.length >= 3 && result.checks.every(check => check.level === 'unknown'));
  assert.equal(result.billing.creditsCharged, 0);
});

test('whole-job timeout bounds an unresponsive market without starting additional risk work', async () => {
  let risks = 0, marketSignal;
  const load = createTokenBriefLoader({ timeoutMs: 20, fetch: async (url, init) => { marketSignal = init.signal; return new Promise(() => {}); },
    loadRisk: async () => { risks++; return evidence(); } });
  const started = Date.now(), result = await load(target);
  assert.ok(Date.now() - started < 1000);
  assert.equal(marketSignal.aborted, true);
  assert.equal(risks, 0);
  assert.equal(result.execution.riskRequestsMaximum, 0);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.billing.creditsCharged, 0);
});

test('risk timeout preserves a usable exact market and releases the job with zero charges', async () => {
  let riskSignal;
  const load = createTokenBriefLoader({ timeoutMs: 20, fetch: async () => json(body()),
    loadRisk: async (network, input, signal) => { riskSignal = signal; return new Promise(() => {}); } });
  const result = await load(target);
  assert.equal(riskSignal.aborted, true);
  assert.equal(result.status, 'partial');
  assert.equal(result.market.mint, mint);
  assert.equal(result.billing.creditsCharged, 0);
});

test('shared cache preserves original retrieval times and one cancelled caller cannot abort another', async () => {
  let finish, calls = 0, now = NOW * 1000;
  const load = createTokenBriefLoader({ clock: () => now, fetch: async () => { calls++; return new Promise(resolve => { finish = resolve; }); }, loadRisk: evidence });
  const controller = new AbortController();
  const cancelled = load(target, controller.signal), surviving = load(target);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  finish(json(body()));
  const first = await surviving;
  assert.equal(calls, 1);
  now += 20_000;
  const cached = await load(target);
  assert.equal(cached.cached, true);
  assert.equal(cached.fetchedAt, first.fetchedAt);
  assert.equal(cached.market.checkedAt, first.market.checkedAt);
  assert.equal(cached.cacheExpiresAt, first.cacheExpiresAt);
  assert.equal(calls, 1);
});

test('missing EVM pool creation time leaves timing unknown while contract screening still runs', async () => {
  const evm = tokenBriefTarget('bsc', '0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40));
  const payload = body({ address: evm.pool, pool_created_at: null });
  payload.data.id = 'bsc_' + evm.pool;
  payload.data.relationships.base_token.data.id = 'bsc_' + evm.mint;
  payload.included = [];
  let risks = 0;
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => json(payload),
    loadRisk: async (network, input) => {
      risks++;
      assert.equal(network, 'bsc');
      assert.equal(input.createdAt, undefined);
      return { checkedAt: NOW, checks: [{ title: 'GoPlus flags a honeypot', detail: 'Reported by contract screening.',
        level: 'avoid', source: 'GoPlus report', url: 'https://api.gopluslabs.io/api/v1/token_security/56?contract_addresses=' + evm.mint }] };
    } });
  const result = await load(evm);
  assert.equal(result.market.createdAt, null);
  assert.equal(result.status, 'partial');
  assert.equal(risks, 1);
  assert.equal(result.execution.riskRequestsMaximum, 1);
  assert.ok(result.checks.some(check => check.level === 'concern' && check.title === 'GoPlus flags a honeypot'));
  assert.ok(result.checks.some(check => check.level === 'unknown' && check.detail.includes('creation time')));
});

test('opening-buy cluster transaction evidence survives brief grouping with its warning and citation intact', async () => {
  const evm = tokenBriefTarget('bsc', '0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40));
  const payload = body({ address: evm.pool });
  payload.data.id = 'bsc_' + evm.pool;
  payload.data.relationships.base_token.data.id = 'bsc_' + evm.mint;
  payload.included = [];
  const cluster = { title: 'Opening buys clustered in one block', detail: 'Three addresses bought in one opening block.',
    level: 'watch', source: 'Sample transaction', url: 'https://bscscan.com/tx/0x' + '1'.repeat(64) };
  const load = createTokenBriefLoader({ clock: () => NOW * 1000, fetch: async () => json(payload),
    loadRisk: async () => ({ checkedAt: NOW - 200, checks: [cluster], sources: [{ name: 'GeckoTerminal', checkedAt: NOW - 90 }] }) });
  const result = await load(evm);
  assert.deepEqual(result.checks.find(check => check.title === cluster.title), { ...cluster, id: 'opening-0' });
  assert.equal(result.sources.find(source => source.id === 'opening').status, 'ok');
  assert.equal(result.sources.find(source => source.id === 'opening').checkedAt, NOW - 90);
  assert.equal(result.coverage.available, 2);
});

test('route rejects malformed identities without performing provider work', async () => {
  const response = await GET(new Request('https://example.com/api/token-brief?network=solana&mint=bad&pool=bad'));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'invalid_target');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
});

test('default brief transport works with the Workers redirect contract and resolves fetch in request context', async () => {
  const originalFetch = globalThis.fetch;
  const load = createTokenBriefLoader({ clock: () => NOW * 1000 });
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), redirect: init.redirect });
    if (init.redirect === 'error') throw new TypeError('Invalid redirect value: error is not implemented at the edge');
    if (String(url).startsWith('https://api.geckoterminal.com/')) return json(body());
    return json({});
  };
  try {
    const result = await load(target);
    assert.equal(result.market.mint, mint);
    assert.equal(result.market.pool, pool);
    assert.equal(result.status, 'partial');
    assert.equal(result.coverage.available, 1);
    assert.equal(requests.length, 3, 'exact market plus the two existing Solana risk source requests');
    assert.ok(requests.every(request => request.redirect === 'manual'));
    assert.equal(result.billing.creditsCharged, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('market and risk redirects are refused without following or parsing the redirect response', async () => {
  const originalFetch = globalThis.fetch, requests = [];
  let parsed = 0;
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), redirect: init.redirect });
    return { ok: false, status: 302, headers: new Headers({ Location: 'https://example.com/redirect-target' }),
      json: async () => { parsed++; throw new Error('Redirect response must not be parsed'); } };
  };
  try {
    const load = createTokenBriefLoader({ clock: () => NOW * 1000, loadRisk: createSetupRiskLoader({ clock: () => NOW }) });
    const result = await load(target);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.market, null);
    assert.equal(result.coverage.available, 0);
    assert.equal(requests.length, 4, 'two bounded market attempts plus two existing risk requests');
    assert.ok(requests.every(request => request.redirect === 'manual' && !request.url.startsWith('https://example.com')));
    assert.equal(parsed, 0);
    assert.equal(result.billing.creditsCharged, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('Solana comparison keeps matched provider readings separate, with original times and missing fields', async () => {
  let now = NOW;
  const load = createTokenBriefLoader({ clock: () => now * 1000, loadRisk: evidence, fetch: async url => {
    now++;
    return json(url.includes('dexscreener') ? dexBody({marketCap: null}) : body());
  } });
  const result = await load(target, undefined, true);
  assert.deepEqual(result.poolReadings.map(r => [r.provider,r.priceUsd,r.txns.m5.buys,r.txns.h24.sells,r.checkedAt]),
    [['GeckoTerminal',0.01,15,null,NOW+2],['DEX Screener',0.02,20,null,NOW+2]]);
  assert.equal(result.market.priceUsd,0.01);
  assert.equal(result.market.checkedAt,NOW+2);
  assert.equal(result.sources[0].checkedAt,NOW+2);
  assert.equal((await load(target, undefined, true)).cached,true);
  assert.equal((await load(target)).poolReadings,undefined);
});

test('a failing or mismatched corroborating provider leaves a timestamped single-source Solana brief', async () => {
  for (const secondary of [()=>json({},503),()=>json(dexBody({pairAddress:other}))]) {
    const load = createTokenBriefLoader({ clock:()=>NOW*1000, loadRisk:evidence,
      fetch: async url => url.includes('dexscreener') ? secondary() : json(body()) });
    const result = await load(target,undefined,true);
    assert.equal(result.poolReadings.length,1);
    assert.equal(result.sources[0].attempts[1].status,'unavailable');
    assert.equal(result.sources[0].status,'partial');
    assert.equal(result.market.priceUsd,0.01);
  }
});

test('a slow Gecko response does not delay the other provider or renew its retrieval time', async () => {
  let receiveGecko, now=NOW;
  const load=createTokenBriefLoader({ clock:()=>now*1000, loadRisk:evidence, fetch:async url => {
    if(url.includes('geckoterminal')) return new Promise(resolve=>{receiveGecko=resolve;});
    return json(dexBody());
  }});
  const pending=load(target,undefined,true);
  await new Promise(resolve=>setImmediate(resolve));
  now+=3;receiveGecko(json(body()));
  const brief=await pending;
  assert.deepEqual(brief.poolReadings.map(r=>r.checkedAt),[NOW+3,NOW]);
});
