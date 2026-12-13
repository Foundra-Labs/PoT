import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import { buildHealth, cachedHealthBody, clearMarketProbeCache, coinGeckoPlanName, GECKO_TERMINAL_HEALTH_URL, handleHealth, healthHead, HEALTH_CACHE_MS, HEALTH_RATE_LIMIT, HEALTH_TIMEOUT_MS, MARKET_PROBE_TTL_MS, OPTIONAL_UPSTREAMS, publicError, publicHealthBody, takeHealthPermit, UPSTREAMS } from '../lib/proof/health-check.mjs';

beforeEach(() => clearMarketProbeCache());

const key = 'analyst-key-value-not-real-1234567890';
const wallet = 'FakeWallet111111111111111111111111111111111';

function okFetch() {
  return async () => ({ ok: true, status: 200, json: async () => ({ result: 250000000 }) });
}

test('health JSON names the CoinGecko plan and hides the key', async () => {
  assert.equal(coinGeckoPlanName({ POT_COINGECKO_PRO_KEY: key, POT_COINGECKO_DEMO_KEY: 'demo-key-value-1234567890' }), 'pro');
  assert.equal(coinGeckoPlanName({ POT_COINGECKO_DEMO_KEY: 'demo-key-value-1234567890' }), 'demo');
  assert.equal(coinGeckoPlanName({}), 'none');
  assert.equal(HEALTH_TIMEOUT_MS, 3000);
  assert.equal(HEALTH_CACHE_MS, 60_000);
  assert.equal(HEALTH_RATE_LIMIT, 30);
  const body = await buildHealth({
    env: { POT_COINGECKO_PRO_KEY: key, POT_RPC_URL: 'https://rpc.example/path?api-key=' + key, POT_SOURCE_COMMIT: 'abc1234', POT_RATE_SALT: 'rate-salt-value-16' },
    store: {
      async first() { return { ok: 1 }; },
      async getState() { return { day: '2023-11-14', total: 4, wallets: { [wallet]: 2 } }; },
    },
    fetchImpl: okFetch(),
    now: () => Date.parse('2023-11-14T00:00:00Z'),
    timeoutMs: 1000,
    marketAgeSec: 12,
    scannerAgeSec: 40,
  });
  const text = JSON.stringify(body);
  assert.equal(text.includes(key), false);
  assert.equal(text.includes(wallet), false);
  assert.equal(text.includes('rpc.example'), false);
  assert.equal(body.coingecko.plan, 'pro');
  assert.equal(body.status, 'ok');
  assert.equal(body.commit, 'abc1234');
  assert.equal(body.cache.marketAgeSec, 12);
  assert.equal(body.cache.scannerAgeSec, 40);
  assert.equal(body.promo.freeChecksUsedToday, 4);
  assert.equal(body.promo.siteCap, 2000);
  for (const name of ['coingecko', 'geckoterminal', 'dexscreener', 'rpc', 'd1']) {
    assert.equal(body.upstreams[name].ok, true);
    assert.equal(body.upstreams[name].lastError, null);
    assert.equal(Number.isFinite(body.upstreams[name].latencyMs), true);
  }
});

test('a hung upstream times out and a second call reuses the cached body', async () => {
  let calls = 0;
  const fetchImpl = (_url, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), 40);
      const abort = () => { clearTimeout(timer); reject(init?.signal?.reason || new Error('timed out')); };
      if (init?.signal?.aborted) abort();
      else init?.signal?.addEventListener('abort', abort, { once: true });
    });
  };
  const store = { async first() { return { ok: 1 }; }, async getState() { return null; } };
  const env = { POT_COINGECKO_DEMO_KEY: 'demo-key-value-1234567890' };
  const buckets = new Map();
  const cache = { at: 0, body: null };
  const now = 1_700_000_000_000;
  const request = new Request('https://staging.example/api/health', { headers: { 'cf-connecting-ip': '203.0.113.8' } });
  const first = await handleHealth(request, { env, store, fetchImpl, now: () => now, buckets, cache, timeoutMs: 30, marketAgeSec: 1, scannerAgeSec: 2 });
  assert.equal(first.status, 200);
  assert.equal(first.body.coingecko.plan, 'demo');
  assert.equal(first.body.upstreams.coingecko.ok, false);
  assert.equal(first.body.upstreams.coingecko.lastError, 'timed out');
  assert.equal(JSON.stringify(first.body).includes('203.0.113.8'), false);
  const callsAfterFirst = calls;
  const second = await handleHealth(request, { env, store, fetchImpl, now: () => now + 1000, buckets, cache, timeoutMs: 30, marketAgeSec: 1, scannerAgeSec: 2 });
  assert.equal(second.body, first.body);
  assert.equal(calls, callsAfterFirst);
  assert.equal(cachedHealthBody(cache, now + 60_000), null);
  assert.equal(takeHealthPermit(buckets, '203.0.113.8', now, 1), false);
});

test('geckoterminal health checks the solana dexes route', async () => {
  const urls = [];
  await buildHealth({
    env: {},
    store: { async first() { return { ok: 1 }; }, async getState() { return null; } },
    fetchImpl: async url => { urls.push(String(url)); return { ok: true, status: 200, json: async () => ({ result: 250000000 }) }; },
    now: () => Date.parse('2026-12-03T00:00:00Z'),
  });
  assert.equal(GECKO_TERMINAL_HEALTH_URL, 'https://api.geckoterminal.com/api/v2/networks/solana/dexes');
  assert.equal(urls.includes(GECKO_TERMINAL_HEALTH_URL), true);
  assert.equal(urls.some(url => url.endsWith('/networks/solana')), false);
});

test('status is degraded when one upstream fails and down when every upstream fails', async () => {
  const now = () => Date.parse('2023-11-14T00:00:00Z');
  const down = await buildHealth({
    env: {},
    store: { async first() { throw new Error('database unavailable'); }, async getState() { return null; } },
    fetchImpl: async () => { throw new Error('status 503'); },
    now,
    timeoutMs: 50,
  });
  assert.equal(down.status, 'down');
  assert.equal(down.coingecko.plan, 'none');
  for (const row of Object.values(down.upstreams)) {
    assert.equal(row.ok, false);
    assert.equal(typeof row.lastError, 'string');
  }
  const degraded = await buildHealth({
    env: {},
    store: { async first() { return { ok: 1 }; }, async getState() { return null; } },
    fetchImpl: async () => { throw new Error('status 503'); },
    now,
    timeoutMs: 50,
  });
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.upstreams.d1.ok, true);
  assert.equal(degraded.upstreams.rpc.ok, false);
});

test('a configured health token is required and a bad bearer does not probe upstreams', async () => {
  const token = 'health-token-value-16';
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
  };
  const deps = {
    env: { POT_HEALTH_TOKEN: token },
    store: { async first() { return { ok: 1 }; }, async getState() { return null; } },
    fetchImpl,
    now: () => 1_700_000_000_000,
    buckets: new Map(),
    cache: { at: 0, body: null },
    timeoutMs: 1000,
    marketAgeSec: 0,
    scannerAgeSec: 0,
  };
  const missing = await handleHealth(new Request('https://staging.example/api/health'), deps);
  assert.equal(missing.status, 401);
  assert.equal(calls, 0);
  const wrong = await handleHealth(new Request('https://staging.example/api/health', { headers: { authorization: 'Bearer nope-nope-nope-nope' } }), deps);
  assert.equal(wrong.status, 401);
  assert.equal(calls, 0);
  const ok = await handleHealth(new Request('https://staging.example/api/health', {
    headers: { authorization: 'Bearer ' + token, 'cf-connecting-ip': '198.51.100.4' },
  }), deps);
  assert.equal(ok.status, 200);
  assert.equal(JSON.stringify(ok.body).includes(token), false);
});

test('public health returns only status unless the bearer matches', async () => {
  const token = 'health-token-value-16';
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
  };
  const deps = {
    env: { POT_HEALTH_TOKEN: token, POT_DEMO: '1' },
    store: { async first() { return { ok: 1 }; }, async getState() { return null; } },
    fetchImpl,
    now: () => 1_700_000_000_000,
    buckets: new Map(),
    cache: { at: 0, body: null },
    timeoutMs: 1000,
    marketAgeSec: 0,
    scannerAgeSec: 0,
    public: true,
  };
  const open = await handleHealth(new Request('https://proofoftouch.com/api/health'), deps);
  assert.equal(open.status, 200);
  assert.equal(open.body.status, 'degraded');
  assert.deepEqual(open.body.degradedBy, ['rateSalt']);
  assert.deepEqual(Object.keys(open.body), ['status', 'degradedBy', 'checks', 'coingeckoWalletBalances']);
  for (const name of UPSTREAMS) {
    assert.equal(open.body.checks[name].ok, true, name);
    assert.equal(open.body.checks[name].lastError, null, name);
  }
  const probed = calls;
  const again = await handleHealth(new Request('https://proofoftouch.com/api/health', { headers: { authorization: 'Bearer wrong-token-value' } }), deps);
  assert.deepEqual(again.body, open.body);
  assert.equal(calls, probed);
  const full = await handleHealth(new Request('https://proofoftouch.com/api/health', { headers: { authorization: 'Bearer ' + token } }), deps);
  assert.equal(full.body.status, 'degraded');
  assert.equal(typeof full.body.upstreams, 'object');
  assert.equal(full.body.rateSalt, 'missing');
  assert.equal('rateSalt' in open.body, false);
  assert.equal(JSON.stringify(full.body).includes(token), false);
  assert.deepEqual(full.body.degradedBy, ['rateSalt']);
  const invalid = await buildHealth({
    env: { POT_RATE_SALT: 'short', POT_DEMO: '1' },
    store: deps.store,
    fetchImpl,
    now: deps.now,
  });
  assert.equal(invalid.status, 'degraded');
  assert.equal(invalid.rateSalt, 'missing');
  assert.deepEqual(publicHealthBody(invalid).degradedBy, ['rateSalt']);
  assert.equal(publicHealthBody(invalid).status, 'degraded');
});

test('public degradedBy names each failed upstream and nothing else', async () => {
  const now = () => Date.parse('2023-11-14T00:00:00Z');
  const storeOk = { async first() { return { ok: 1 }; }, async getState() { return null; } };
  function fetchFailing(down) {
    return async url => {
      const href = String(url);
      const name = href.includes('dexscreener') ? 'dexscreener'
        : href.includes('geckoterminal') ? 'geckoterminal'
        : href.includes('coingecko') ? 'coingecko'
        : 'rpc';
      if (name === down) throw new Error('status 503 ' + href);
      return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
    };
  }
  for (const name of UPSTREAMS) {
    clearMarketProbeCache();
    const body = await buildHealth({
      env: name === 'coingecko' ? { POT_COINGECKO_PRO_KEY: key, POT_RATE_SALT: 'rate-salt-value-16' } : { POT_RATE_SALT: 'rate-salt-value-16' },
      store: name === 'd1'
        ? { async first() { throw new Error('database unavailable'); }, async getState() { return null; } }
        : storeOk,
      fetchImpl: fetchFailing(name),
      now,
      timeoutMs: 50,
    });
    const optional = OPTIONAL_UPSTREAMS.includes(name);
    assert.equal(body.status, optional ? 'ok' : 'degraded', name);
    assert.deepEqual(body.degradedBy, optional ? [] : [name]);
    const pub = publicHealthBody(body);
    assert.equal(pub.status, body.status);
    assert.deepEqual(pub.degradedBy, optional ? [] : [name]);
    if (optional) assert.equal(pub.checks[name].via, 'backup');
    assert.equal(pub.checks[name].ok, false);
    assert.equal(typeof pub.checks[name].lastError, 'string');
    assert.deepEqual(Object.keys(pub), ['status', 'degradedBy', 'checks', 'coingeckoWalletBalances']);
    assert.equal(JSON.stringify(pub).includes(key), false);
    assert.equal(/https?:\/\//.test(JSON.stringify(pub)), false);
    const handled = await handleHealth(new Request('https://proofoftouch.com/api/health'), {
      env: name === 'coingecko' ? { POT_COINGECKO_PRO_KEY: key, POT_DEMO: '1', POT_RATE_SALT: 'rate-salt-value-16' } : { POT_DEMO: '1', POT_RATE_SALT: 'rate-salt-value-16' },
      store: name === 'd1'
        ? { async first() { throw new Error('database unavailable'); }, async getState() { return null; } }
        : storeOk,
      fetchImpl: fetchFailing(name),
      now,
      buckets: new Map(),
      cache: { at: 0, body: null },
      timeoutMs: 50,
      public: true,
    });
    assert.deepEqual(handled.body.degradedBy, optional ? [] : [name]);
    assert.equal(handled.body.status, optional ? 'ok' : 'degraded');
    assert.equal(handled.body.checks[name].ok, false);
    const detailed = await handleHealth(new Request('https://proofoftouch.com/api/health', {
      headers: { authorization: 'Bearer health-token-value-16' },
    }), {
      env: { ...(name === 'coingecko' ? { POT_COINGECKO_PRO_KEY: key } : {}), POT_DEMO: '1', POT_HEALTH_TOKEN: 'health-token-value-16', POT_RATE_SALT: 'rate-salt-value-16' },
      store: name === 'd1'
        ? { async first() { throw new Error('database unavailable'); }, async getState() { return null; } }
        : storeOk,
      fetchImpl: fetchFailing(name),
      now,
      buckets: new Map(),
      cache: { at: 0, body: null },
      timeoutMs: 50,
      public: true,
    });
    assert.deepEqual(detailed.body.degradedBy, optional ? [] : [name]);
  }
  const stripped = publicHealthBody({ status: 'ok', degradedBy: ['rpc', 'not-a-check'], upstreams: {} });
  assert.equal(stripped.status, 'ok');
  assert.deepEqual(stripped.degradedBy, ['rpc']);
  assert.equal(stripped.checks.rpc.ok, false);
  assert.equal(stripped.checks.d1.lastError, 'failed');
});

test('HEAD /api/health is an empty 200', () => {
  assert.deepEqual(healthHead(), { status: 200, body: null });
});

test('each failing check is named, a bad salt is rateSalt, and one warn is sanitised', async () => {
  const fakeKey = 'analyst-key-value-not-real-1234567890';
  const longToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/=';
  const secretUrl = 'https://rpc.example/v1?api-key=' + fakeKey;
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  const now = () => Date.parse('2023-11-14T00:00:00Z');
  const store = { async first() { return { ok: 1 }; }, async getState() { return null; } };
  try {
    const salted = await buildHealth({
      env: { POT_RATE_SALT: 'short', POT_RPC_URL: secretUrl, POT_COINGECKO_PRO_KEY: fakeKey },
      store,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ result: 250000000 }) }),
      now,
      timeoutMs: 50,
    });
    assert.equal(salted.status, 'degraded');
    assert.deepEqual(salted.degradedBy, ['rateSalt']);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][0], 'health degraded');
    assert.deepEqual(warnings[0][1].degradedBy, ['rateSalt']);
    assert.equal(warnings[0][1].errors.rateSalt, 'missing');

    const quiet = warnings.length;
    await buildHealth({
      env: { POT_RATE_SALT: 'rate-salt-value-16' },
      store,
      fetchImpl: async url => {
        if (String(url).includes('dexscreener')) throw new Error('status 503 ' + secretUrl + ' ' + longToken);
        return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
      },
      now,
      timeoutMs: 50,
    });
    assert.equal(warnings.length, quiet);

    for (const name of UPSTREAMS) {
      warnings.length = 0;
      const body = await buildHealth({
        env: { POT_RATE_SALT: 'rate-salt-value-16', POT_RPC_URL: secretUrl, POT_COINGECKO_PRO_KEY: fakeKey },
        store: name === 'd1' ? { async first() { throw new Error('database unavailable ' + secretUrl + ' ' + longToken + ' ' + fakeKey); }, async getState() { return null; } } : store,
        fetchImpl: async url => {
          const href = String(url);
          const hit = href.includes('dexscreener') ? 'dexscreener'
            : href.includes('geckoterminal') ? 'geckoterminal'
            : href.includes('coingecko') ? 'coingecko'
            : 'rpc';
          if (hit === name) throw new Error('status 503 ' + secretUrl + ' token ' + longToken + ' key ' + fakeKey);
          return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
        },
        now,
        timeoutMs: 50,
      });
      const optional = OPTIONAL_UPSTREAMS.includes(name);
      assert.deepEqual(body.degradedBy, optional ? [] : [name], name);
      const pub = publicHealthBody(body);
      assert.deepEqual(pub.degradedBy, optional ? [] : [name], name);
      if (optional) assert.equal(pub.checks[name].via, 'backup', name);
      const dumped = JSON.stringify(pub) + JSON.stringify(warnings);
      assert.equal(dumped.includes(fakeKey), false, name);
      assert.equal(dumped.includes(longToken), false, name);
      assert.equal(dumped.includes('rpc.example'), false, name);
      assert.equal(dumped.includes('api-key'), false, name);
      assert.equal(/https?:\/\//.test(dumped), false, name);
      assert.equal(/[?&]/.test(dumped), false, name);
      if (OPTIONAL_UPSTREAMS.includes(name)) {
        assert.equal(body.status, 'ok', name);
        assert.equal(warnings.length, 0, name);
      } else {
        assert.equal(body.status, 'degraded', name);
        assert.equal(warnings.length, 1, name);
        assert.equal(warnings[0][0], 'health degraded');
        assert.deepEqual(warnings[0][1].degradedBy, [name]);
        assert.equal(typeof warnings[0][1].errors[name], 'string');
      }
    }
  } finally {
    console.warn = original;
  }
  const cleaned = publicError(new Error('status 500 ' + secretUrl + ' ' + longToken), [fakeKey]);
  assert.equal(cleaned, 'status 500');
  assert.equal(cleaned.includes(fakeKey), false);
  assert.equal(cleaned.includes(longToken), false);
  assert.equal(cleaned.includes('rpc.example'), false);
  assert.equal(cleaned.length <= 80, true);
});

test('rpc and coingecko probes use the public endpoint when the primary fails', async () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  const seen = [];
  try {
  const body = await buildHealth({
    env: {
      POT_RATE_SALT: 'rate-salt-value-16',
      POT_RPC_URL: 'https://rpc.example/v1?api-key=analyst-key-value-not-real-1234567890',
      POT_COINGECKO_PRO_KEY: key,
    },
    store: { async first() { return { ok: 1 }; }, async getState() { return null; } },
    fetchImpl: async url => {
      const href = String(url);
      seen.push(href);
      if (href.includes('rpc.example') || href.includes('pro-api.coingecko.com')) throw new Error('status 503 ' + href);
      return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
    },
    now: () => Date.parse('2023-11-14T00:00:00Z'),
    timeoutMs: 50,
  });
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.degradedBy, []);
  assert.equal(body.upstreams.rpc.ok, true);
  assert.equal(body.upstreams.rpc.via, 'public fallback');
  assert.equal(body.upstreams.coingecko.ok, true);
  assert.equal(body.upstreams.coingecko.via, 'public fallback');
  assert.equal(body.upstreams.rpc.primaryError, 'status 503');
  assert.equal(body.upstreams.coingecko.primaryError, 'status 503');
  assert.equal(seen.includes('https://api.mainnet-beta.solana.com'), true);
  assert.equal(seen.includes('https://api.coingecko.com/api/v3/ping'), true);
  const pub = publicHealthBody(body);
  assert.equal(pub.checks.rpc.via, 'public fallback');
  assert.equal(pub.checks.coingecko.via, 'public fallback');
  assert.equal(pub.checks.rpc.primaryError, 'status 503');
  assert.equal(pub.checks.coingecko.primaryError, 'status 503');
  assert.equal(JSON.stringify(pub).includes(key), false);
  assert.equal(JSON.stringify(body).includes('rpc.example'), false);
  const recovered = warnings.filter(args => args[0] === 'health public fallback');
  assert.deepEqual(recovered.map(args => args[1].check).sort(), ['coingecko', 'rpc']);
  for (const args of recovered) {
    assert.equal(args[1].primaryError, 'status 503');
    const text = JSON.stringify(args);
    assert.equal(text.includes(key), false);
    assert.equal(text.includes('rpc.example'), false);
    assert.equal(text.includes('pro-api'), false);
  }
  } finally {
    console.warn = original;
  }
});

test('geckoterminal and dexscreener probe results are reused for about 60 seconds', async () => {
  assert.equal(MARKET_PROBE_TTL_MS, 60_000);
  let calls = 0;
  const fetchImpl = async url => {
    calls += 1;
    const href = String(url);
    if (href.includes('geckoterminal') || href.includes('dexscreener')) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
  };
  const store = { async first() { return { ok: 1 }; }, async getState() { return null; } };
  const env = { POT_RATE_SALT: 'rate-salt-value-16' };
  const firstAt = 1_700_000_000_000;
  const first = await buildHealth({ env, store, fetchImpl, now: () => firstAt, timeoutMs: 50, cacheProbes: true });
  assert.equal(first.upstreams.geckoterminal.ok, false);
  assert.equal(first.upstreams.geckoterminal.lastError, 'status 429');
  assert.equal(first.upstreams.dexscreener.lastError, 'status 429');
  assert.equal(first.status, 'ok');
  const afterFirst = calls;
  const second = await buildHealth({ env, store, fetchImpl, now: () => firstAt + 30_000, timeoutMs: 50, cacheProbes: true });
  assert.equal(second.upstreams.geckoterminal.lastError, 'status 429');
  assert.equal(calls, afterFirst + 2);
  const third = await buildHealth({ env, store, fetchImpl, now: () => firstAt + MARKET_PROBE_TTL_MS, timeoutMs: 50, cacheProbes: true });
  assert.equal(third.upstreams.dexscreener.lastError, 'status 429');
  assert.equal(calls > afterFirst + 2, true);
});

test('the via explanation lives on the health paragraph, not the holder row', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const holders = readme.split('\n').find(line => line.includes('top_holders'));
  assert.equal(holders.includes('via'), false);
  assert.match(readme, /`via` is `primary` when the configured host answers, `public` when no distinct host is configured, and `public fallback` only after that primary failed/);
});

test('via is public when no distinct RPC is configured, and primary only when that RPC answers', async () => {
  const store = { async first() { return { ok: 1 }; }, async getState() { return null; } };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ result: 250000000 }) });
  const now = () => Date.parse('2023-11-14T00:00:00Z');
  const open = await buildHealth({ env: { POT_RATE_SALT: 'rate-salt-value-16' }, store, fetchImpl, now, timeoutMs: 50 });
  assert.equal(open.upstreams.rpc.via, 'public');
  assert.equal(open.upstreams.coingecko.via, 'public');
  assert.equal(open.upstreams.rpc.primaryError, undefined);
  const explicit = await buildHealth({
    env: { POT_RATE_SALT: 'rate-salt-value-16', POT_RPC_URL: 'https://api.mainnet-beta.solana.com' },
    store, fetchImpl, now, timeoutMs: 50,
  });
  assert.equal(explicit.upstreams.rpc.via, 'public');
  const dedicated = await buildHealth({
    env: { POT_RATE_SALT: 'rate-salt-value-16', POT_RPC_URL: 'https://rpc.example/v1' },
    store, fetchImpl, now, timeoutMs: 50,
  });
  assert.equal(dedicated.upstreams.rpc.via, 'primary');
  assert.equal(dedicated.upstreams.rpc.primaryError, undefined);
});

test('the wallet-balances probe reports status only and never the key or body', async () => {
  const now = () => Date.parse('2026-12-05T21:06:00.000Z');
  const store = { async first() { return { ok: 1 }; }, async getState() { return null; } };
  const secret = 'analyst-key-value-not-real-1234567890';
  const probeWallet = '6tZT9AUcQn4iHMH79YZEXSy55kDLQ4VbA3PMtfLVNsFX';
  const open = await buildHealth({
    env: { POT_RATE_SALT: 'rate-salt-value-16' },
    store,
    fetchImpl: async url => {
      assert.equal(String(url).includes('/wallets/'), false);
      return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
    },
    now,
    timeoutMs: 50,
  });
  assert.deepEqual(open.coingeckoWalletBalances, { state: 'not-configured', status: null });
  assert.deepEqual(Object.keys(open.coingeckoWalletBalances).sort(), ['state', 'status']);
  const cases = [
    [200, 'ok'],
    [401, 'unauthorized'],
    [403, 'plan-limited'],
    [429, 'rate-limited'],
  ];
  for (const [status, state] of cases) {
    clearMarketProbeCache();
    let walletCalls = 0;
    const body = await buildHealth({
      env: { POT_COINGECKO_PRO_KEY: secret, POT_RATE_SALT: 'rate-salt-value-16' },
      store,
      fetchImpl: async url => {
        const href = String(url);
        if (href.includes('/wallets/')) {
          walletCalls += 1;
          assert.equal(href.includes(secret), false);
          return {
            ok: status >= 200 && status < 300,
            status,
            headers: { get: () => secret, 'x-cg-pro-api-key': secret },
            json: async () => ({ error: secret, price_usd: '999', wallet: probeWallet }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ result: 250000000, secret }) };
      },
      now,
      timeoutMs: 50,
    });
    assert.equal(walletCalls, 1, String(status));
    assert.deepEqual(body.coingeckoWalletBalances, { state, status });
    assert.equal(body.status, 'ok', String(status));
    assert.deepEqual(body.degradedBy, []);
    const pub = publicHealthBody(body);
    assert.deepEqual(pub.coingeckoWalletBalances, { state, status });
    const dumped = JSON.stringify(body) + JSON.stringify(pub);
    assert.equal(dumped.includes(secret), false, String(status));
    assert.equal(dumped.includes(probeWallet), false, String(status));
    assert.equal(dumped.includes('price_usd'), false, String(status));
    assert.equal(dumped.includes('999'), false, String(status));
    assert.equal(dumped.includes('x-cg-pro-api-key'), false, String(status));
  }
  clearMarketProbeCache();
  let calls = 0;
  const env = { POT_COINGECKO_PRO_KEY: secret, POT_RATE_SALT: 'rate-salt-value-16' };
  const fetchImpl = async url => {
    calls += 1;
    if (String(url).includes('/wallets/')) return { ok: false, status: 401 };
    return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
  };
  const first = await buildHealth({ env, store, fetchImpl, now: () => 1_700_000_000_000, timeoutMs: 50, cacheProbes: true });
  assert.deepEqual(first.coingeckoWalletBalances, { state: 'unauthorized', status: 401 });
  const after = calls;
  const second = await buildHealth({ env, store, fetchImpl, now: () => 1_700_000_000_000 + 30_000, timeoutMs: 50, cacheProbes: true });
  assert.deepEqual(second.coingeckoWalletBalances, { state: 'unauthorized', status: 401 });
  assert.equal(calls, after + 2);
  const thrown = await buildHealth({
    env, store, now, timeoutMs: 50,
    fetchImpl: async url => {
      if (String(url).includes('/wallets/')) throw new Error('status 503 ' + secret + ' ' + probeWallet);
      return { ok: true, status: 200, json: async () => ({ result: 250000000 }) };
    },
  });
  assert.deepEqual(thrown.coingeckoWalletBalances, { state: 'error', status: 0 });
  assert.equal(JSON.stringify(thrown).includes(secret), false);
  assert.equal(JSON.stringify(thrown).includes(probeWallet), false);
});
