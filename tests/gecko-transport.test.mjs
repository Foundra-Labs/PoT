import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { coinGeckoCredentials, createGeckoTransport, ProviderRateLimitError, retryAfterSeconds } from '../lib/proof/gecko-transport.mjs';

const root = 'https://api.geckoterminal.com/api/v2';
const reply = (body, status = 200, headers = {}) => Response.json(body, { status, headers });

test('provider Retry-After supports seconds and HTTP dates without a retry loop', async () => {
  let now = 2_000_000_000_000, calls = 0;
  assert.equal(retryAfterSeconds('90', now), 90);
  assert.equal(retryAfterSeconds(new Date(now + 120_000).toUTCString(), now), 120);
  for (const value of [null, '', 'unknown', '-10']) assert.equal(retryAfterSeconds(value, now), 60);
  const get = createGeckoTransport({ clock: () => now, fetch: async () => {
    calls++;
    return calls === 1 ? reply({}, 429, { 'Retry-After': '90' }) : reply({ ok: true });
  } });
  assert.equal((await get(root + '/networks/solana/pools')).status, 429);
  now += 40_000;
  const limited = await get(root + '/networks/bsc/pools/example/ohlcv/minute');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '50');
  assert.equal(calls, 1, 'a different endpoint/network must respect the same cooldown');
  now += 50_000;
  assert.deepEqual(await (await get(root + '/networks/solana/pools')).json(), { ok: true });
  assert.equal(calls, 2);
});

test('identical concurrent reads share one request but each consumer can read its own body', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const get = createGeckoTransport({ fetch: async (_url, init) => {
    calls++;
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    await gate;
    return reply({ data: ['evidence'] });
  } });
  const first = get(root + '/pools?page=1&include=dex');
  const second = get(root + '/pools?include=dex&page=1');
  release();
  assert.deepEqual(await Promise.all([first.then(r => r.json()), second.then(r => r.json())]),
    [{ data: ['evidence'] }, { data: ['evidence'] }]);
  assert.equal(calls, 1);
});

test('cancelling one subscriber cannot cancel another subscriber or poison the next request', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const get = createGeckoTransport({ fetch: async () => { calls++; await gate; return reply({ ok: true }); } });
  const controller = new AbortController();
  const first = get(root + '/pools', { signal: controller.signal });
  const second = get(root + '/pools');
  const rejected = assert.rejects(first, { name: 'AbortError' });
  controller.abort();
  await rejected;
  release();
  assert.deepEqual(await (await second).json(), { ok: true });
  assert.equal(calls, 1);
  await get(root + '/pools');
  assert.equal(calls, 2, 'data caching and observation timestamps remain owned by the caller');
});

test('transport never shares other providers, authenticated requests, or writes', async () => {
  const calls = [];
  const get = createGeckoTransport({ fetch: async (url, init) => { calls.push({ url, init }); return reply({}); } });
  const secret = { headers: { authorization: 'test-only' } };
  const write = { method: 'POST', body: '{}' };
  const remote = { redirect: 'error' };
  await get(root + '/pools', secret);
  await get(root + '/pools', write);
  await get('https://example.com/data', remote);
  assert.equal(calls[0].init, secret);
  assert.equal(calls[1].init, write);
  assert.equal(calls[2].init, remote);
});

const hook = registerHooks({ resolve(specifier, context, next) {
  return next(['./market-chart', './token-metadata'].includes(specifier) ? specifier + '.ts' : specifier, context);
} });
const { createPoolChartLoader } = await import('../lib/proof/market-chart-live.ts');
const { fetchTokenScanner } = await import('../lib/proof/token-scanner.ts');
hook.deregister();

test('chart cache deduplicates concurrency and preserves original observation time for a full minute', async () => {
  let now = 2_000_000_000_000, calls = 0;
  const mint = 'So11111111111111111111111111111111111111112';
  const target = { network: 'solana', pool: 'pool', mint, name: 'Example' };
  const load = createPoolChartLoader(async () => {
    calls++;
    return reply({ data: { attributes: { ohlcv_list: [[Math.floor(now / 1000) - 60, 1, 2, 1, 2, 50]] } },
      meta: { base: { address: mint, symbol: 'EX' } } });
  }, () => now);
  const [first, second] = await Promise.all([load(target, '1H'), load(target, '1H')]);
  assert.equal(calls, 1);
  assert.equal(first.checkedAt, second.checkedAt);
  now += 40_000;
  assert.equal((await load(target, '1H')).checkedAt, first.checkedAt);
  assert.equal(calls, 1);
  now += 20_000;
  assert.equal((await load(target, '1H')).checkedAt, now);
  assert.equal(calls, 2);
});

test('chart rate limit surfaces the provider retry time and never fabricates a price snapshot', async () => {
  const load = createPoolChartLoader(async () => reply({}, 429, { 'Retry-After': '75' }));
  await assert.rejects(load({ network: 'solana', pool: 'pool', name: 'Example' }, '1H'), error =>
    error instanceof ProviderRateLimitError && error.retryAfterSeconds === 75);
});

test('scanner does not retry a rate-limited server request directly against the same provider', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async url => {
    assert.ok(String(url).startsWith('/api/token-scanner?'));
    calls++;
    return reply({}, 429, { 'Retry-After': '42' });
  };
  try {
    await assert.rejects(fetchTokenScanner('solana', new AbortController().signal), error =>
      error instanceof ProviderRateLimitError && error.retryAfterSeconds === 42);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('server CoinGecko key is added only to official onchain hosts as a header', async () => {
  for (const tier of ['demo','pro']) {
    const calls=[];
    const get=createGeckoTransport({ credentials:()=>({[tier]:'mock-server-key'}),fetch:async(url,init)=>{
      calls.push({url,headers:new Headers(init?.headers),redirect:init?.redirect});return reply({ok:true});
    } });
    await get(root+'/networks/solana/trending_pools?duration=1h&page=1');
    await get(root+'/networks/solana/pools/M1/ohlcv/minute');
    await get('https://api.dexscreener.com/token-profiles/latest/v1');
    const base=tier==='demo'?'https://api.coingecko.com':'https://pro-api.coingecko.com';
    for(const call of calls.slice(0,2)){
      assert.ok(String(call.url).startsWith(base+'/api/v3/onchain/'));
      assert.equal(call.headers.get('x-cg-'+tier+'-api-key'),'mock-server-key');
      assert.equal(call.redirect,'manual');
      assert.ok(!String(call.url).includes('mock-server-key'));
    }
    assert.equal(calls[2].headers.get('x-cg-'+tier+'-api-key'),null);
  }
});

test('browser does not bypass scanner entitlement failure or unavailable market data', async t => {
  const requests=[];
  t.mock.method(globalThis,'fetch',async url=>{
    requests.push(String(url));
    return Response.json({error:'No workspace access'},{ status: requests.length===1?402:503 });
  });
  await assert.rejects(fetchTokenScanner('solana',new AbortController().signal,true),/No workspace access/);
  await assert.rejects(fetchTokenScanner('solana',new AbortController().signal),/No workspace access/);
  assert.equal(requests.length,2);
  assert.match(requests[0],/^\/api\/token-scanner\?.*mode=workspace/);
  assert.doesNotMatch(requests[1], /mode=workspace/);
});

test('CoinGecko uses the pro key when both are set, the demo key alone, and GeckoTerminal when neither is set', async () => {
  assert.deepEqual(coinGeckoCredentials({ POT_COINGECKO_PRO_KEY: 'pro-key', POT_COINGECKO_DEMO_KEY: 'demo-key' }), { pro: 'pro-key' });
  assert.deepEqual(coinGeckoCredentials({ POT_COINGECKO_DEMO_KEY: 'demo-key' }), { demo: 'demo-key' });
  assert.equal(coinGeckoCredentials({ POT_COINGECKO_PRO_KEY: '', POT_COINGECKO_DEMO_KEY: '' }), undefined);
  assert.equal(coinGeckoCredentials({}), undefined);
  const calls = [];
  const both = createGeckoTransport({ credentials: () => coinGeckoCredentials({ POT_COINGECKO_PRO_KEY: 'pro-key', POT_COINGECKO_DEMO_KEY: 'demo-key' }),
    fetch: async (url, init) => { calls.push({ url: String(url), headers: new Headers(init?.headers) }); return reply({ ok: true }); } });
  await both(root + '/networks/solana/trending_pools?page=1');
  assert.ok(calls[0].url.startsWith('https://pro-api.coingecko.com/api/v3/onchain/'));
  assert.equal(calls[0].headers.get('x-cg-pro-api-key'), 'pro-key');
  assert.equal(calls[0].headers.get('x-cg-demo-api-key'), null);
  assert.equal(calls[0].url.includes('pro-key'), false);
  const none = [];
  const plain = createGeckoTransport({ credentials: () => coinGeckoCredentials({}),
    fetch: async url => { none.push(String(url)); return reply({ ok: true }); } });
  await plain(root + '/networks/solana/trending_pools?page=1');
  assert.ok(none[0].startsWith(root));
});
