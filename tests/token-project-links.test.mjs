import assert from 'node:assert/strict';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { publicProjectUrl, xProjectUrl, parseDexProjectLinks, parseGeckoProjectLinks, mergeProjectLinks } from '../lib/proof/token-project-links.mjs';
import { collectScannerPools, collectDexScannerSearch, enrichScannerCaps, createScannerLoader } from '../lib/proof/token-scanner.ts';
import { addMarkets, addPoolSetupLinks, newPoolSetups } from '../lib/proof/newly-bonded.ts';

const NOW = 2_000_000_000;
const key = n => encode58(new Uint8Array(32).fill(n));
const mint = key(1), pool = key(130);
const metadata = { websites: [{ url: 'https://project.example.org/about' }],
  socials: [{ type: 'twitter', url: 'https://x.com/i/communities/123456789' }] };
const observation = { sourceUrl: 'https://dexscreener.com/solana/' + pool, observedAt: NOW };
const pair = (overrides = {}) => ({ chainId: 'solana', pairAddress: pool, dexId: 'pumpswap', baseToken: { address: mint },
  marketCap: 5_000_000, liquidity: { usd: 90_000 }, volume: { m5: 9000 }, info: metadata, ...overrides });
const geckoPage = (count = 1, links = false) => ({ data: Array.from({ length: count }, (_, i) => ({
  type: 'pool', id: 'solana_' + key(i + 130),
  attributes: { address: key(i + 130), pool_created_at: new Date((NOW - 3600) * 1000).toISOString(),
    reserve_in_usd: '20000', market_cap_usd: '80000', base_token_price_usd: '0.1',
    volume_usd: { m5: '2000', h1: '10000', h24: '50000' }, price_change_percentage: { m5: '2', h1: '3' },
    transactions: { m5: { buys: 20, sells: 10 }, h1: { buys: 50, sells: 40 } } },
  relationships: { base_token: { data: { id: 'solana_' + key(i + 1) } } },
})), included: Array.from({ length: count }, (_, i) => ({ type: 'token', id: 'solana_' + key(i + 1),
  attributes: { address: key(i + 1), name: 'Fixture', symbol: 'FIX', ...(links ? {
    websites: ['https://project.example.org/about'], twitter_handle: 'project_fixture',
  } : {}) } })) });
const scannerToken = () => collectScannerPools('solana', [{ id: 'new', label: 'New', data: geckoPage() }], NOW).tokens[0];

test('project navigation accepts public HTTP(S) only and rejects active, credentialed, local and ambiguous URLs', () => {
  for (const url of ['https://project.example.org/about?a=1#team', 'http://project.example.org/']) assert.equal(publicProjectUrl(url), url);
  for (const url of [undefined, null, {}, '', 'project.example.org', '//project.example.org',
    'javascript:alert(1)', 'data:text/html,hello', 'file:///etc/passwd', 'ftp://project.example.org/',
    'https://user:pass@project.example.org', 'https://user@project.example.org',
    'https://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://[::1]/',
    'https://server.internal/', 'https://printer.local/', 'https://intranet/', 'https://app.invalid/',
    'https://example.org:8443/', ' https://example.org', 'https://exam\nple.org', 'https://example.org/\u202ehidden']) {
    assert.equal(publicProjectUrl(url), undefined, String(url));
  }
});

test('X keeps supplied profile, status and community destinations while refusing lookalike hosts and action URLs', () => {
  for (const url of ['https://x.com/project_fixture', 'https://twitter.com/project_fixture/status/123456?s=20',
    'https://x.com/i/communities/123456789', 'https://x.com/i/web/status/123456',
    'https://www.x.com/project_fixture', 'https://mobile.twitter.com/project_fixture']) assert.equal(xProjectUrl(url), url);
  for (const url of ['https://x.com/', 'https://x.com.evil.example.org/project_fixture',
    'https://x.com/intent/tweet?url=https://example.org', 'https://x.com/share', 'https://x.com/search?q=fixture',
    'https://x.com/i/redirect?url=https://example.org', 'https://x.com/i/communities/not-an-id',
    'https://project.example.org/project_fixture']) assert.equal(xProjectUrl(url), undefined, url);
});

test('metadata links contain explicit provenance and unknown, unsafe or unsupported links remain absent', () => {
  const links = parseDexProjectLinks({ ...metadata,
    websites: [...metadata.websites, { url: metadata.websites[0].url }, { url: 'javascript:alert(1)' }],
    socials: [...metadata.socials, { type: 'telegram', url: 'https://t.me/project_fixture' },
      { type: 'twitter', url: 'https://project.example.org/not-x' }],
    links: [{ label: 'Website', url: 'https://project.example.org/docs' }],
  }, observation);
  assert.equal(links.length, 3);
  for (const link of links) {
    assert.equal(link.source, 'DEX Screener'); assert.equal(link.sourceUrl, observation.sourceUrl);
    assert.equal(link.observedAt, NOW); assert.equal(link.provenance, 'provider');
  }
  assert.deepEqual(links.map(link => link.kind), ['x', 'website', 'website']);
  for (const value of [null, undefined, {}, [], { websites: ['http://localhost'], socials: [{ type: 'twitter', url: 'unsafe' }] }]) {
    assert.deepEqual(parseDexProjectLinks(value, observation), []);
  }
  assert.deepEqual(parseDexProjectLinks(metadata, { ...observation, observedAt: NaN }), []);
  assert.deepEqual(parseGeckoProjectLinks({}, observation), []);
  const gecko = parseGeckoProjectLinks({ twitter_handle: '@project_fixture', websites: ['https://project.example.org/about'] }, observation);
  assert.equal(gecko[0].url, 'https://x.com/project_fixture'); assert.equal(gecko[0].source, 'GeckoTerminal');
  assert.equal(mergeProjectLinks(links, gecko).length, 4, 'duplicate destinations do not duplicate rows');
});

test('scanner metadata enrichment works with an existing market cap, preserves metrics, and never uses quote or foreign identities', () => {
  const original = scannerToken();
  const result = enrichScannerCaps([original], { pairs: [pair()] }, NOW + 3)[0];
  assert.equal(result.projectLinks.length, 2);
  assert.equal(result.projectLinks[0].url, metadata.socials[0].url);
  assert.equal(result.projectLinks[0].observedAt, NOW + 3);
  assert.equal(result.checkedAt, NOW);
  for (const field of ['marketCap', 'priceUsd', 'liquidity', 'volume', 'change', 'txns']) assert.deepEqual(result[field], original[field]);
  assert.deepEqual(original.projectLinks, []);
  for (const invalid of [pair({ chainId: 'bsc' }), pair({ pairAddress: key(131) }),
    pair({ baseToken: { address: key(2) }, quoteToken: { address: mint } })]) {
    assert.deepEqual(enrichScannerCaps([original], { pairs: [invalid] })[0].projectLinks, []);
  }
  assert.deepEqual(enrichScannerCaps([original], { pairs: [pair(), pair()] })[0].projectLinks, []);
  const direct = collectDexScannerSearch('solana', [pair()], NOW, mint);
  assert.equal(direct.tokens[0].projectLinks[0].url, metadata.socials[0].url);
  const gecko = collectScannerPools('solana', [{ id: 'new', label: 'New', data: geckoPage(1, true) }], NOW);
  assert.equal(gecko.tokens[0].projectLinks.length, 2);
});

test('missing links use bounded batches even with reported caps, and cached observations keep their real timestamps', async () => {
  const calls = []; let now = NOW * 1000;
  const load = createScannerLoader(async (url, options) => {
    calls.push(url); assert.equal(options.redirect, 'manual');
    if (url.includes('geckoterminal')) return Response.json(geckoPage(31));
    assert.equal(new URL(url).hostname, 'api.dexscreener.com');
    const pools = url.split('/').at(-1).split(','); assert.ok(pools.length <= 30);
    assert.ok(options.signal instanceof AbortSignal); now += 1000;
    return Response.json({ pairs: pools.map(address => {
      const i = Array.from({ length: 31 }, (_, n) => key(n + 130)).indexOf(address);
      return pair({ pairAddress: address, baseToken: { address: key(i + 1) } });
    }) });
  }, () => now);
  const first = await load('solana');
  assert.equal(calls.length, 7, 'five discovery requests plus two batch metadata requests');
  assert.equal(first.tokens.length, 31);
  assert.equal(first.tokens.every(token => token.projectLinks.length === 2), true);
  assert.equal(first.marketCapEnrichment, 'not-needed'); assert.equal(first.projectLinksEnrichment, 'complete');
  assert.equal(first.checkedAt, NOW); assert.equal(first.tokens[0].projectLinks[0].observedAt, NOW + 2);
  now += 30000;
  const cached = await load('solana');
  assert.equal(cached, first); assert.equal(cached.tokens[0].projectLinks[0].observedAt, NOW + 2);
  assert.equal(calls.length, 7);
});

test('metadata failures do not fabricate links or discard current market snapshots, and enrichment has a hard sample bound', async () => {
  let requests = 0;
  const failed = createScannerLoader(async url => {
    if (url.includes('geckoterminal')) return Response.json(geckoPage());
    requests++; return Response.json({}, { status: 503 });
  }, () => NOW * 1000);
  const failure = await failed('solana');
  assert.equal(requests, 1); assert.equal(failure.projectLinksEnrichment, 'unavailable');
  assert.equal(failure.tokens[0].marketCap, 80000); assert.deepEqual(failure.tokens[0].projectLinks, []);
  let batched = 0;
  const bounded = createScannerLoader(async url => {
    if (url.includes('geckoterminal')) return Response.json(geckoPage(121));
    batched++; assert.equal(url.split('/').at(-1).split(',').length, 30);
    return Response.json({ pairs: [] });
  }, () => NOW * 1000);
  const limited = await bounded('solana');
  assert.equal(batched, 4); assert.equal(limited.tokens.length, 121);
  assert.equal(limited.projectLinksEnrichment, 'partial');
});

test('profile fallback associates reported links with exact selected network/base without adding a request', async () => {
  let calls = 0;
  const load = createScannerLoader(async url => {
    calls++;
    if (url.includes('geckoterminal')) return Response.json({}, { status: 503 });
    if (url.includes('token-profiles')) return Response.json([
      { chainId: 'bsc', tokenAddress: mint, links: [{ label: 'Website', url: 'https://wrong.example.org' }] },
      { chainId: 'solana', tokenAddress: mint, links: [{ type: 'twitter', url: metadata.socials[0].url },
        { label: 'Website', url: metadata.websites[0].url }] },
    ]);
    return Response.json([pair({ info: {} })]);
  }, () => NOW * 1000);
  const feed = await load('solana');
  assert.equal(calls, 12); assert.equal(feed.tokens[0].projectLinks.length, 2);
  assert.equal(feed.tokens[0].projectLinks.some(link => link.url.includes('wrong')), false);
  assert.equal(feed.tokens[0].projectLinks[0].sourceUrl, 'https://api.dexscreener.com/token-profiles/latest/v1');
});

test('Solana launch rows and EVM pool rows retain links only for exact market identities', () => {
  const bond = { mint, pool, migratedAt: NOW - 600 };
  const result = addMarkets([bond], [pair()], NOW)[0];
  assert.equal(result.projectLinks.length, 2);
  assert.equal(addMarkets([bond], [pair({ baseToken: { address: key(2) } })], NOW)[0].projectLinks, undefined);
  const evmMint = '0x' + 'a'.repeat(40), evmPool = '0x' + 'b'.repeat(40);
  const setup = { mint: evmMint, pool: evmPool, createdAt: NOW - 600, rank: { score: 60 }, market: { liquidity: 20000 } };
  const evmPair = pair({ chainId: 'bsc', pairAddress: evmPool.toUpperCase(), baseToken: { address: evmMint.toUpperCase() } });
  const enriched = addPoolSetupLinks('bsc', [setup], [evmPair], NOW)[0];
  assert.equal(enriched.projectLinks.length, 2); assert.deepEqual(enriched.market, setup.market);
  assert.equal(addPoolSetupLinks('bsc', [setup], [{ ...evmPair, baseToken: { address: evmPool } }], NOW)[0], setup);
  assert.equal(addPoolSetupLinks('bsc', [setup], [evmPair, evmPair], NOW)[0], setup);
  assert.equal(addPoolSetupLinks('bsc', [setup], [null, { ...evmPair, pairAddress: 10 },
    { ...evmPair, baseToken: { address: {} } }], NOW)[0], setup);
});

test('BNB new-pool links hydrate in a batch and the completed feed is cached without refreshing observation times', async t => {
  const evmMint = '0x' + 'a'.repeat(40), evmPool = '0x' + 'b'.repeat(40);
  let now = NOW * 1000, dexCalls = 0, geckoCalls = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'manual');
    if (url.includes('geckoterminal')) {
      geckoCalls++;
      return Response.json({ data: [{ type: 'pool', id: 'bsc_' + evmPool, attributes: {
        address: evmPool, pool_created_at: new Date((NOW - 600) * 1000).toISOString(), market_cap_usd: '60000',
        fdv_usd: '80000', reserve_in_usd: '20000', volume_usd: { m5: '3000' },
        price_change_percentage: { m5: '3' }, transactions: { m5: { buys: 12, sells: 8 } },
      }, relationships: { base_token: { data: { id: 'bsc_' + evmMint } } } }],
      included: [{ type: 'token', id: 'bsc_' + evmMint, attributes: { address: evmMint } }] });
    }
    dexCalls++; assert.equal(url, 'https://api.dexscreener.com/latest/dex/pairs/bsc/' + evmPool);
    return Response.json({ pairs: [pair({ chainId: 'bsc', pairAddress: evmPool, baseToken: { address: evmMint } })] });
  });
  const feed = await newPoolSetups('bsc', new AbortController().signal);
  assert.equal(geckoCalls, 3); assert.equal(dexCalls, 1);
  assert.equal(feed.tokens[0].projectLinks.length, 2); assert.equal(feed.projectLinksEnrichment, 'complete');
  now += 30000;
  const cached = await newPoolSetups('bsc', new AbortController().signal);
  assert.equal(cached, feed); assert.equal(cached.tokens[0].projectLinks[0].observedAt, NOW);
  assert.equal(dexCalls, 1);
});
