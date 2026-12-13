import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Production imports extensionless TypeScript through Vinext.
const resolver = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) return next(new URL('../' + specifier.slice(2) + '.ts', import.meta.url).href, context);
    return next(specifier === './newly-bonded' ? './newly-bonded.ts' : specifier, context);
  },
});
const { addBackupMarkets, hasPoolMetrics } = await import('../lib/proof/newly-bonded.ts');
const { createSetupRiskLoader, evmOpening, evmSecurity, loadSetupRisk, marketRisk, requestSetupRisk, retainRiskFindings, riskLevel, setupRiskLevel, setupRiskTarget, solanaOpening, solanaSecurity } =
  await import('../lib/proof/setup-risk.ts');
const { GET } = await import('../app/api/setup-risk/route.ts');
resolver.deregister();

const mint = 'So11111111111111111111111111111111111111112';
const solPool = '8uUuAqEQa39zDpRyx3JxAusAQEboFf1CnAHfxJuCrbGG';
const solOwner = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const at = 1_790_000_000;
const sol = { mint, pool: solPool, migratedAt: at - 600 };
const hex = (digit, width = 40) => '0x' + digit.repeat(width);
const evm = { mint: hex('a'), pool: hex('b'), createdAt: at - 600 };

test('an unavailable or missing matching risk check retains a prior concern until that check resolves it', () => {
  const previous = { checkedAt: at - 60, checks: [{ title: 'Early-buyer concentration', detail: '60% held at launch.', level: 'avoid', source: 'PumpData' }] };
  for (const checks of [
    [{ title: 'Early-buyer concentration', detail: 'Unavailable.', level: 'unknown', source: 'PumpData' }],
    [{ title: 'Launch group holdings', detail: 'Current holdings checked.', level: 'observed', source: 'PumpData' }],
    [{ title: 'Early-buyer concentration', detail: 'An unrelated source returned a different check.', level: 'observed', source: 'Other source' }],
    [],
  ]) {
    const next = retainRiskFindings(previous, { checkedAt: at, checks });
    assert.ok(next.checks.some(row => row.title === 'Early-buyer concentration' && row.level === 'avoid'));
    assert.equal(riskLevel(next.checks), 'avoid');
  }
  const resolved = retainRiskFindings(previous, { checkedAt: at, checks: [{ title: 'Early-buyer concentration', detail: 'Rechecked supply share.', level: 'watch', source: 'PumpData' }] });
  assert.equal(resolved.checks.length, 1);
  assert.equal(riskLevel(resolved.checks), 'watch');
  const authorities = { checkedAt: at - 60, checks: [
    { title: 'Mint authority active', detail: 'Active.', level: 'avoid', source: 'RugCheck' },
    { title: 'Freeze authority active', detail: 'Active.', level: 'avoid', source: 'RugCheck' },
  ] };
  const revoked = retainRiskFindings(authorities, { checkedAt: at, checks: [
    { title: 'Mint and freeze authorities', detail: 'Both revoked.', level: 'observed', source: 'RugCheck' },
  ] });
  assert.equal(revoked.checks.length, 1);
  assert.equal(riskLevel(revoked.checks), 'observed');
});

test('backup metrics apply only to the tracked migrated PumpSwap pool', () => {
  const row = {
    type: 'pool',
    relationships: { dex: { data: { id: 'pumpswap' } }, base_token: { data: { id: 'solana_' + mint } } },
    attributes: { address: solPool, fdv_usd: '50000', reserve_in_usd: '17500', volume_usd: { m5: '8000' },
      price_change_percentage: { m5: '3' }, transactions: { m5: { buys: 8, sells: 5 } } },
  };
  const input = [sol, { ...sol, pool: solOwner }];
  const result = addBackupMarkets(input, [{ data: [row] }], at);
  assert.equal(result[0].marketSource, 'GeckoTerminal');
  assert.equal(result[0].market.marketCap, null);
  assert.equal(hasPoolMetrics(result[0].market), true);
  assert.ok(result[0].rank.score > 0);
  assert.equal(result[1].market, undefined);
  const empty = { ...row, attributes: { address: solPool, reserve_in_usd: '0' } };
  const [emptyPool] = addBackupMarkets([sol], [{ data: [empty] }], at);
  assert.equal(emptyPool.market.liquidity, 0);
  assert.equal(marketRisk(emptyPool, true).level, 'avoid');
  assert.equal(marketRisk(emptyPool, false).level, 'unknown');
});

test('Solana opening concentration triggers a trade hold even when launch group has sold down', () => {
  const report = { mint, launch: { mint, bundle_at_creation: { buyers_first_10s: 25, supply_share: 0.60 }, insider_supply_share: 0.04 } };
  const checks = solanaOpening(sol, report);
  assert.equal(riskLevel(checks), 'avoid');
  assert.equal(checks[0].title, 'Early-buyer concentration');
  assert.equal(riskLevel(solanaOpening(sol, { ...report, mint: solOwner })), 'unknown');
  assert.equal(riskLevel(solanaOpening({ ...sol, sameSecond: true }, null)), 'avoid');
  const invalidCounts = solanaOpening(sol, { mint, launch: { mint, bundle_at_creation: { buyers_first_10s: 4.5, supply_share: 0.6 },
    sold_together: { wallets: 3.5, supply_share: 0.6 } } });
  assert.equal(invalidCounts.find(check => check.title === 'Early-buyer concentration').level, 'unknown');
  assert.equal(invalidCounts.some(check => check.title === 'Same-block selling'), false);
});

test('Solana holder concentration excludes the matching pool vault and quote reserve uses the other asset', () => {
  const report = {
    mint, mintAuthority: null, freezeAuthority: null,
    markets: [{
      pubkey: solPool, mintA: solOwner, mintB: mint, liquidityB: solPool,
      lp: { baseUSD: 1_700, quoteUSD: 30_000, lpTotalSupply: 100, lpLockedPct: 100 },
    }],
    topHolders: [{ address: solPool, owner: solPool, pct: 89 }, { address: mint, owner: solOwner, pct: 6 }],
  };
  const checks = solanaSecurity(sol, report);
  assert.match(checks.find(check => check.title === 'Largest sampled holder').detail, /6%/);
  assert.equal(checks.find(check => check.title === 'Quote reserves').level, 'avoid');
  assert.equal(solanaSecurity({ ...sol, pool: solOwner }, report).find(check => check.title === 'Pool liquidity lock').level, 'unknown');
  const invalidAuthority = solanaSecurity(sol, { ...report, mintAuthority: 'A'.repeat(32) });
  assert.equal(invalidAuthority.some(check => check.title === 'Mint authority active'), false);
  assert.equal(invalidAuthority.find(check => check.title === 'Mint and freeze authorities').level, 'unknown');
});

test('EVM timing cluster deduplicates swaps by transaction and signals caution', () => {
  const makeTrade = (sender, hash, block, volume, offset = 2) => ({ attributes: {
    kind: 'buy', block_number: block, block_timestamp: new Date((evm.createdAt + offset) * 1000).toISOString(),
    tx_hash: hex(hash, 64), tx_from_address: hex(sender), to_token_address: evm.mint, volume_in_usd: volume,
  } });
  const trades = [makeTrade('1', '1', 1, 250), makeTrade('1', '1', 1, 140), makeTrade('2', '2', 1, 250),
    makeTrade('3', '3', 1, 250), makeTrade('4', '4', 2, 100)];
  const risk = evmOpening('bsc', evm, trades);
  assert.equal(risk.level, 'watch');
  assert.match(risk.detail, /3 sending addresses bought \$750/);
  assert.equal(evmOpening('robinhood', evm, [makeTrade('1', '1', 3, 1000, 61)]).level, 'unknown');
});

test('EVM provider gaps and unrelated liquidity pools never release the buy hold', () => {
  const controls = { is_honeypot: '0', cannot_sell_all: '0', is_mintable: '0', transfer_pausable: '0' };
  const unrelated = { ...controls, is_in_dex: '1', sell_tax: '0', dex: [{ pair: hex('c'), liquidity_type: 'UniV2' }],
    holder_count: '0', holders: [{ address: hex('d'), percent: '1', is_locked: 0, is_contract: 0 }] };
  assert.equal(riskLevel(evmSecurity('bsc', evm, unrelated)), 'unknown');
  const match = { ...unrelated, dex: [{ pair: evm.pool, liquidity_type: 'UniV2' }], sell_tax: '0.20' };
  assert.equal(riskLevel(evmSecurity('robinhood', evm, match)), 'avoid');
  const holder = { address: hex('d'), percent: '0.55', is_locked: 0, is_contract: 0 };
  const unlocked = { ...match, sell_tax: '0', lp_holders: [holder] };
  assert.ok(evmSecurity('bsc', evm, unlocked).some(check => check.title === 'Concentrated unlocked liquidity'));
  assert.equal(riskLevel(evmSecurity('bsc', evm, { ...match, sell_tax: '0', is_honeypot: '1' })), 'avoid');
  assert.equal(setupRiskLevel([{ title: 'Sample present', detail: '', level: 'observed' }], false), 'unknown');
});

test('EVM contract restrictions are checked without inventing an absent or invalid pool creation time', async t => {
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push(String(url));
    assert.equal(init.redirect, 'manual');
    return Response.json({ code: 1, result: { [evm.mint]: { is_honeypot: '1' } } });
  });
  for (const createdAt of [undefined, null, NaN, Infinity, 0, -1, Date.now() / 1000 + 3600]) {
    const result = await loadSetupRisk('bsc', { mint: evm.mint, pool: evm.pool, createdAt }, new AbortController().signal);
    assert.ok(result.checks.some(check => check.title === 'GoPlus flags a honeypot' && check.level === 'avoid'));
    assert.ok(result.checks.some(check => check.title === 'Opening-buy cluster' && check.level === 'unknown'));
  }
  assert.equal(requested.length, 1, 'invalid or absent creation times reuse the same bounded contract check without a new timing fetch');
  assert.ok(requested.every(url => url.startsWith('https://api.gopluslabs.io/')));
});

const launchReport = (changes = {}) => ({ mint, checked_at: at - 10, data_as_of: at - 20,
  launch: { mint, created: at - 900, bundle_at_creation: { buyers_first_10s: 8, supply_share: 0.35 },
    insider_supply_share: 0.7, ...changes } });
const signal = () => new AbortController().signal;

test('risk loader preserves source watermarks and exact historical opening values across its shared cache', async () => {
  let now = at, calls = 0;
  const report = { ...launchReport(), data_as_of: at - 600, checked_at: at - 590 };
  const load = createSetupRiskLoader({ clock: () => now, fetch: async (url, init) => {
    calls++; assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    return Response.json(String(url).includes('pumpdata') ? report : { mint, mintAuthority: null, freezeAuthority: null,
      detectedAt: new Date((at - 1) * 1000).toISOString(), topHolders: [{ address: mint, owner: solOwner, pct: 98 }],
      markets: [{ pubkey: solPool, mintA: mint, mintB: solOwner, lp: { lpLockedPct: 100, lpTotalSupply: 10, quoteUSD: 1_000_000 } }] });
  } });
  const first = await load('solana', sol, signal());
  assert.deepEqual(first.opening, { mint, createdAt: at - 900, buyersFirst10s: 8, supplyShareAt10s: 0.35,
    sourceUrl: `https://pumpdata.fun/check/${mint}`, checkedAt: at, sourceAsOf: at - 600 });
  assert.equal(first.sources[0].reportAt, at - 590);
  assert.equal(first.sources[0].freshness, 'historical');
  assert.equal(first.sources[1].sourceAsOf, null, 'token detection is not full report freshness');
  for (const title of ['Launch group holdings', 'Pool liquidity lock', 'Quote reserves', 'Holder concentration']) {
    assert.equal(first.checks.find(row => row.title === title).level, 'unknown', title);
  }
  assert.equal(first.checks.some(row => row.title === 'Largest sampled holder'), false);
  now += 60;
  const cached = await load('solana', sol, signal());
  assert.equal(calls, 2);
  assert.equal(cached.checkedAt, at);
  assert.equal(cached.opening.checkedAt, at);
  assert.equal(cached.sources[0].sourceAsOf, at - 600);
  now += 61;
  const fresh = await load('solana', sol, signal());
  assert.equal(calls, 4);
  assert.equal(fresh.checkedAt, now);
  assert.equal(fresh.sources[0].sourceAsOf, at - 600, 'a new request never advances the provider watermark');
});

test('only current indexed PumpData observations may supply dynamic early-group holdings', async () => {
  const load = createSetupRiskLoader({ clock: () => at, fetch: async url => Response.json(String(url).includes('pumpdata') ? launchReport() : { mint }) });
  const result = await load('solana', sol, signal());
  assert.equal(result.sources[0].freshness, 'current');
  assert.equal(result.checks.find(row => row.title === 'Launch group holdings').level, 'avoid');
  assert.equal(result.opening.buyersFirst10s, 8);
});

test('a cached report fetched before the opening interval closed cannot mature into settled evidence', async () => {
  let now = at;
  const data = { ...launchReport({ created: at - 5 }), data_as_of: at + 20 };
  const load = createSetupRiskLoader({ clock: () => now, fetch: async url => Response.json(String(url).includes('pumpdata') ? data : { mint }) });
  assert.equal((await load('solana', sol, signal())).opening, null);
  now += 60;
  const cached = await load('solana', sol, signal());
  assert.equal(cached.opening, null);
  assert.equal(cached.checks.find(row => row.title === 'Early-buyer concentration').level, 'unknown');
});

test('mismatched, settling, impossible or unwatermarked opening reports never produce reusable row evidence', async () => {
  const base = launchReport();
  const invalid = [
    { ...base, mint: solOwner }, { ...base, launch: { ...base.launch, mint: solOwner } },
    { ...base, data_as_of: undefined }, { ...base, data_as_of: at + 1000 },
    { ...base, data_as_of: at - 950 }, { ...base, launch: { ...base.launch, settling: true } },
    { ...base, launch: { ...base.launch, created: at - 5 } },
    { ...base, launch: { ...base.launch, bundle_at_creation: { buyers_first_10s: 0, supply_share: 0.5 } } },
    { ...base, launch: { ...base.launch, bundle_at_creation: { buyers_first_10s: 8.5, supply_share: 0.5 } } },
  ];
  for (const data of invalid) {
    const load = createSetupRiskLoader({ clock: () => at, fetch: async url => Response.json(String(url).includes('pumpdata') ? data : { mint }) });
    const result = await load('solana', sol, signal());
    assert.equal(result.opening, null);
    assert.equal(result.checks.find(row => row.title === 'Early-buyer concentration').level, 'unknown');
  }
});

test('provider access failures remain explicit and trigger bounded cooldown without paid paths or retries', async () => {
  for (const [status, expected] of [[401, 'key-required'], [402, 'payment-required'], [429, 'rate-limited']]) {
    let pumpCalls = 0;
    const load = createSetupRiskLoader({ clock: () => at, fetch: async (url, init) => {
      assert.equal(init.method, undefined); assert.equal(new Headers(init.headers).has('x-payment'), false);
      if (String(url).includes('pumpdata')) { pumpCalls++; return Response.json({ secret: 'never render this error body' }, { status, headers: { 'Retry-After': '300' } }); }
      return Response.json({ mint: String(url).includes(solOwner) ? solOwner : mint });
    } });
    const first = await load('solana', sol, signal());
    await load('solana', { mint: solOwner }, signal());
    assert.equal(pumpCalls, 1, 'cooldown also bounds new mints on the same provider');
    assert.equal(first.sources[0].status, expected);
    assert.equal(first.sources[0].retryAfterSeconds, 300);
    assert.equal(first.opening, null);
    assert.ok(first.checks.some(row => row.title === 'PumpData unavailable' && row.level === 'unknown'));
    assert.doesNotMatch(JSON.stringify(first), /never render|secret/);
  }
});

test('one cancelled caller cannot strand a shared bounded risk read for another caller', async () => {
  let release, pumpCalls = 0;
  const held = new Promise(resolve => { release = resolve; });
  const load = createSetupRiskLoader({ clock: () => at, fetch: async url => {
    if (String(url).includes('pumpdata')) { pumpCalls++; await held; return Response.json(launchReport()); }
    return Response.json({ mint });
  } });
  const abandoned = new AbortController();
  const one = load('solana', sol, abandoned.signal), two = load('solana', sol, signal());
  abandoned.abort();
  await assert.rejects(one, { name: 'AbortError' });
  release();
  const result = await two;
  assert.equal(pumpCalls, 1);
  assert.equal(result.opening.supplyShareAt10s, 0.35);
});

test('risk targets reject injected URLs and aliases before any provider read', async () => {
  for (const args of [['ethereum', mint], ['solana', 'https://example.com'], ['solana', mint, mint],
    ['solana', mint, 'https://example.com'], ['bsc', evm.mint, 'file:///data'], ['bsc', evm.mint]]) {
    assert.throws(() => setupRiskTarget(...args));
  }
  let calls = 0;
  const load = createSetupRiskLoader({ fetch: async () => { calls++; throw Error('must not call'); } });
  await assert.rejects(load('solana', { mint: 'https://example.com' }, signal()));
  assert.equal(calls, 0);
});

test('browser risk request uses one same-origin route and rejects a response for a different token', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls++; assert.match(String(url), /^\/api\/setup-risk\?/); assert.equal(init.credentials, 'same-origin');
    assert.equal(new URL(String(url), 'https://app.example').searchParams.get('mint'), mint);
    return Response.json({ checkedAt: at, checks: [], target: { network: 'solana', mint: solOwner, pool: solPool } });
  });
  await assert.rejects(requestSetupRisk('solana', sol, signal()), /did not match/);
  assert.equal(calls, 1);
});

test('same-origin route rejects malformed targets and returns exact provider statuses with no-store headers', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    return String(url).startsWith('https://pumpdata.fun/check/') ? Response.json({}, { status: 401 }) : Response.json({ mint });
  });
  const invalid = await GET(new Request('https://app.example/api/setup-risk?network=solana&mint=https://external.example'));
  assert.equal(invalid.status, 400); assert.equal(calls, 0);
  const response = await GET(new Request(`https://app.example/api/setup-risk?network=solana&mint=${mint}&pool=${solPool}`));
  assert.equal(response.status, 200); assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const report = await response.json();
  assert.deepEqual(report.target, { network: 'solana', mint, pool: solPool });
  assert.equal(report.sources.find(row => row.name === 'PumpData').status, 'key-required');
  assert.equal(report.opening, null); assert.equal(calls, 2);
});

test('oversized provider reports are cancelled and never become opening evidence', async () => {
  let cancelled = false;
  const load = createSetupRiskLoader({ clock: () => at, fetch: async url => {
    if (!String(url).includes('pumpdata')) return Response.json({ mint });
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{}')); },
      cancel() { cancelled = true; } });
    return new Response(stream, { headers: { 'Content-Length': '2000001' } });
  } });
  const result = await load('solana', sol, signal());
  assert.equal(cancelled, true);
  assert.equal(result.sources[0].status, 'invalid-response');
  assert.equal(result.opening, null);
});
