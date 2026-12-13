import assert from 'node:assert/strict';
import test from 'node:test';
import { decode58 } from '../lib/proof/core.mjs';
import { readFileSync } from 'node:fs';
import { classifyFungibleHolders, classifyLpSupply, createMintMarketCache, decodeExtendedPool, fetchMintMarket, identityPool, lpMintFromPool, raydiumLpFields, readPoolLp, selectMintMarket, shownPoolLiquidity, storedMarketSummary } from '../lib/proof/mint-market-snapshot.mjs';
import { encode58 } from '../lib/proof/core.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const other = 'So11111111111111111111111111111111111111112';
const pool = 'SysvarRent111111111111111111111111111111111';
const pool2 = '11111111111111111111111111111112';
const at = Date.UTC(2026, 11, 3);
const SOL = 'So11111111111111111111111111111111111111112';
const gecko = (address, base, fields, quote = base === mint ? SOL : mint) => ({
  relationships: { base_token: { data: { id: 'solana_' + base } }, quote_token: { data: { id: 'solana_' + quote } } },
  attributes: { address, ...fields },
});

test('GeckoTerminal metrics stay on the best reported exact-base pool', () => {
  const result = selectMintMarket({data:[
    gecko(pool, other, { reserve_in_usd: '300', base_token_price_usd: '99999' }),
    gecko(pool2, mint, { reserve_in_usd: '20', volume_usd: { h24: '99000' } }),
    gecko(pool, mint, { reserve_in_usd: '100', base_token_price_usd: '0.0000013', price_change_percentage: {h24: '-10.25'} }),
  ]}, mint, 'GeckoTerminal');
  assert.deepEqual(result,{pool,liquidityUsd:100,priceUsd:0.0000013,volume24hUsd:null,change24h:-10.25});
});

test('the fallback requires Solana and preserves real zero, not blanks or malformed values', () => {
  const result = selectMintMarket([
    { chainId:'base', baseToken:{address:mint}, pairAddress:pool2, liquidity:{usd:1000}},
    { chainId:'solana', baseToken:{address:mint}, pairAddress:pool, liquidity:{usd:'0'}, priceUsd:'', volume:{h24:0}, priceChange:{h24:-200}},
  ], mint, 'DEX Screener');
  assert.deepEqual(result,{pool,liquidityUsd:0,priceUsd:null,volume24hUsd:0,change24h:null});
});

test('named providers are queried serially, without forwarding credentials', async () => {
  const calls = [];
  const waits = [];
  const result = await fetchMintMarket(mint, async (url, init) => {
    calls.push(String(url));
    assert.equal(init.redirect,'manual');
    assert.deepEqual(Object.fromEntries(init.headers),{accept:'application/json'});
    if (String(url).includes('geckoterminal')) return new Response(null, { status: 429, headers: { 'Retry-After': '5' } });
    return Response.json([{chainId:'solana',baseToken:{address:mint},pairAddress:pool,liquidity:{usd:50}}]);
  }, () => at, { sleep: async ms => { waits.push(ms); } });
  assert.equal(calls.filter(url => url.includes('geckoterminal')).length, 2);
  assert.match(calls.at(-1), /^https:\/\/api\.dexscreener\.com\/token-pairs\/v1\/solana\//);
  assert.deepEqual(waits, [1000]);
  assert.equal(result.kind,'market');
  assert.equal(result.source,'DEX Screener');
  assert.equal(result.checkedAt,'2026-12-03T00:00:00.000Z');
  assert.match(result.partials[0].label, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.equal(result.partials[0].asOf, '2026-12-03T00:00:00.000Z');
  assert.equal(storedMarketSummary(result).unread, true);
  assert.equal(storedMarketSummary(result).partials[0].provider, 'GeckoTerminal');
  assert.equal(storedMarketSummary({ kind: 'market', liquiditySource: 'vaults', vaultLiquidityUsd: 10, partials: [] }).unread, undefined);
  calls.length = 0;
  const single = await fetchMintMarket(mint, async url => {
    calls.push(String(url));
    return Response.json({data:[gecko(pool,mint,{reserve_in_usd:'10', volume_usd:{h24:'4'}})]});
  });
  assert.equal(single.source,'GeckoTerminal');
  assert.match(calls[0], /\/pools\?page=1$/);
  assert.ok(calls.slice(1).every(url => url.startsWith('https://api.geckoterminal.com/api/v2/networks/solana/tokens/')));
  assert.equal(single.volumeScope, 'pool');
  assert.equal(single.headlineVolume24hUsd, 4);
});

test('empty successful responses are different from unavailable or partial coverage', async () => {
  assert.equal((await fetchMintMarket(mint, async url => Response.json(String(url).includes('geckoterminal') ? { data: [] } : []))).kind,'no-pool');
  const limited = await fetchMintMarket(mint, async url => String(url).includes('geckoterminal') ? Response.json({ data: [] }) : new Response(null,{ status: 429 }), () => at, { sleep: async () => {} });
  assert.equal(limited.kind, 'partial');
  assert.match(limited.partials[0].label, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.equal((await fetchMintMarket(mint, async () => Response.json({ data: null }))).kind,'unavailable');
  assert.equal((await fetchMintMarket('SOL', async () => assert.fail('invalid mint made a request'))).kind,'invalid');
});

test('cache coalesces requests, retains observation time, and does not hide outages', async () => {
  let current = 0, calls = 0;
  const lookup = createMintMarketCache(() => current);
  let release;
  const first = lookup(mint, () => { calls++; return new Promise(resolve => { release = resolve; }); });
  const second = lookup(mint, async () => assert.fail('duplicate request'));
  await Promise.resolve();
  const observed = {kind:'market',checkedAt:'original'};
  release(observed);
  assert.deepEqual(await Promise.all([first,second]),[observed,observed]);
  assert.equal(calls,1);
  current = 59_999;
  assert.equal(await lookup(mint, async () => assert.fail('expired too early')), observed);
  current = 60_000;
  assert.equal((await lookup(mint, async () => ({kind:'unavailable'}))).kind,'unavailable');
  assert.equal((await lookup(mint, async () => ({kind:'market',checkedAt:'new'}))).checkedAt,'new');
});

test('Analyst is preferred after reserving one credit, with no fallback on success', async () => {
  const events = [];
  const result = await fetchMintMarket(mint, async (url, init) => {
    events.push(String(url));
    assert.equal(init.redirect, 'manual');
    if (String(url).includes('pro-api')) {
      assert.equal(init.headers.get('x-cg-pro-api-key'), 'fixture-not-a-real-key');
      if (!String(url).includes('/pools')) {
        return Response.json({ data: { attributes: { volume_usd: { h24: '1500000000' } } } });
      }
      return Response.json({ data:[gecko(pool,mint,{reserve_in_usd:'10', volume_usd:{h24:'4'}})] });
    }
    assert.equal(init.headers.has('x-cg-pro-api-key'), false);
    assert.fail('public host was used after CoinGecko Pro succeeded');
  }, () => at, { proKey:'fixture-not-a-real-key', reservePro:async () => { events.push('reserve'); } });
  assert.equal(events[0], 'reserve');
  assert.match(events[1], /pro-api\.coingecko\.com/);
  assert.ok(events.slice(2).every(url => url.startsWith('https://pro-api.coingecko.com/')));
  assert.equal(events.filter(item => item === 'reserve').length, 1);
  assert.equal(result.source,'CoinGecko');
  assert.equal(result.volumeScope, 'token');
  assert.equal(result.headlineVolume24hUsd, 1500000000);
  assert.doesNotMatch(JSON.stringify(result), /fixture-not-a-real-key/);
  assert.doesNotMatch(events.join('\n'), /dexscreener/);
});

test('exhausted budget skips Pro; a failed Pro call cannot leak to public providers', async () => {
  for (const exhaust of [true, false]) {
    const calls=[];
    const result = await fetchMintMarket(mint, async (url, init) => {
      calls.push(String(url));
      if (String(url).includes('pro-api')) {
        assert.equal(exhaust,false);
        return new Response(null,{ status:302, headers:{ location:'https://example.invalid' } });
      }
      assert.equal(init.headers.has('x-cg-pro-api-key'),false);
      return Response.json({data:[gecko(pool,mint,{reserve_in_usd:'30', volume_usd:{h24:'6'}})]});
    }, () => at, {
      proKey:'fixture-not-a-real-key', reservePro:async () => { if (exhaust) throw new Error('budget exhausted'); },
    });
    assert.equal(calls.some(url => url.includes('pro-api')), !exhaust);
    if (exhaust) {
      assert.equal(calls.some(url => url.includes('geckoterminal') || url.includes('dexscreener')), false);
      assert.equal(result.kind, 'partial');
      assert.match(result.partials.map(row => row.label).join(' '), /analyst budget is used for today/);
      assert.doesNotMatch(JSON.stringify(result), /rate-limited/);
    } else {
      assert.ok(calls.some(url => url.includes('geckoterminal') && url.includes('/pools?page=1')));
      assert.equal(result.source,'GeckoTerminal');
      assert.equal(result.volumeScope, 'pool');
    }
  }
});

test('priced vault liquidity keeps an imbalance note beside the amount', () => {
  const text = shownPoolLiquidity({
    liquiditySource: 'vaults', vaultLiquidityUsd: 85_000_000,
    vaultObservedAt: '2026-12-05T19:24:00.000Z',
    vaultWarnings: [{ status: 'imbalanced' }],
  });
  assert.match(text, /\$85/);
  assert.match(text, /Imbalanced/);
  assert.match(text, /as of 19:24 UTC/);
});

test('a caller pool pin does not replace the deeper pool used for the verdict', async () => {
  const raw = { data:[
    gecko(pool2,mint,{reserve_in_usd:'500000'}),
    gecko(pool,mint,{reserve_in_usd:'10000',volume_usd:{h24:123}}),
  ]};
  assert.equal(selectMintMarket(raw,mint,'CoinGecko').pool,pool2);
  const picked=await fetchMintMarket(mint, async()=>Response.json(raw), () => at, {
    pool,proKey:'fixture',reservePro:async()=>{},
  });
  assert.equal(picked.pool,pool2);
  assert.equal(picked.liquidityUsd, undefined);
  assert.equal(picked.volume24hUsd, null);
  assert.equal(selectMintMarket({data:[raw.data[0]]},mint,'CoinGecko',pool),null);
});

test('small and graduated allowlisted pools set the headline, and a fake quote does not', () => {
  const small = selectMintMarket({ data: [gecko(pool, mint, { reserve_in_usd: '4000', base_token_price_usd: '0.5', volume_usd: { h24: '0' } })] }, mint, 'GeckoTerminal');
  assert.equal(small.pool, pool);
  assert.equal(small.priceUsd, 0.5);
  assert.equal(small.liquidityUsd, 4000);
  const graduated = selectMintMarket({ data: [gecko(pool2, mint, { reserve_in_usd: '250000', base_token_price_usd: '1.25', volume_usd: { h24: '80000' } })] }, mint, 'GeckoTerminal');
  assert.equal(graduated.pool, pool2);
  assert.equal(graduated.priceUsd, 1.25);
  assert.equal(graduated.liquidityUsd, 250000);
  const fake = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  assert.equal(selectMintMarket({ data: [gecko(pool, mint, { reserve_in_usd: '900000', base_token_price_usd: '9', volume_usd: { h24: '1000' } }, fake)] }, mint, 'GeckoTerminal'), null);
  const young = gecko(pool, mint, { reserve_in_usd: '9614.7', base_token_price_usd: '0.0000167', volume_usd: { h24: '78858' }, price_change_percentage: { h24: '-62.88' } }, fake);
  const shown = identityPool({ data: [young] }, mint, 'GeckoTerminal');
  assert.equal(shown.pool, pool);
  assert.equal(shown.priceUsd, 0.0000167);
  assert.equal(shown.change24h, -62.88);
  assert.equal(shown.liquidityUsd, 9614.7);
  assert.equal(shown.volume24hUsd, 78858);
  assert.equal(shown.marketCapUsd, null);
});

test('LP status is burned only with supply evidence, otherwise not verified or source unavailable', async () => {
  const bytes = new Uint8Array(752);
  bytes.set(decode58(mint), 464);
  bytes.set(decode58(pool), 336);
  bytes.set(decode58(pool2), 368);
  new DataView(bytes.buffer).setBigUint64(720, 25n, true);
  assert.equal(lpMintFromPool('675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', bytes), mint);
  assert.equal(lpMintFromPool('11111111111111111111111111111111', bytes), null);
  const live = { lpReserve: 25n, baseVault: 4n, quoteVault: 9n, href: 'https://solscan.io/account/' + pool };
  const empty = { lpReserve: 0n, baseVault: 0n, quoteVault: 0n, href: 'https://solscan.io/account/' + pool };
  assert.equal(classifyLpSupply(mint, 0n, [], 10).status, 'not-verified');
  assert.equal(classifyLpSupply(mint, 0n, [], 10, live).status, 'burned');
  const withdrawn = classifyLpSupply(mint, 0n, [], 10, empty);
  assert.equal(withdrawn.status, 'withdrawn');
  assert.match(withdrawn.reason, /Liquidity withdrawn/);
  assert.equal(withdrawn.href, 'https://solscan.io/account/' + pool);
  const walletHeld = classifyLpSupply(mint, 5n, [{ owner: other, amount: 5n, address: pool }], 10, live);
  assert.equal(walletHeld.status, 'not-verified');
  assert.equal(walletHeld.unavailable, undefined);
  const incinerator = '1nc1nerator11111111111111111111111111111111';
  const burned = classifyLpSupply(mint, 5n, [{ owner: incinerator, amount: 5n, address: pool }], 11, live);
  assert.equal(burned.status, 'burned');
  assert.equal(burned.href, 'https://solscan.io/account/' + pool);
  const down = await readPoolLp(pool, async () => { throw new Error('down'); });
  assert.equal(down.status, 'not-verified');
  assert.equal(down.unavailable, 'source unavailable');
});

test('readPoolLp follows raydium fields through vault reads, mixed balances, and a failed vault', async () => {
  const owner = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
  const poolBytes = (reserve, base = pool, quote = pool2) => {
    const bytes = new Uint8Array(752);
    bytes.set(decode58(base), 336);
    bytes.set(decode58(quote), 368);
    bytes.set(decode58(mint), 464);
    new DataView(bytes.buffer).setBigUint64(720, reserve, true);
    return bytes;
  };
  const account = (bytes, slot = 9) => ({
    context: { slot },
    value: { owner, data: [Buffer.from(bytes).toString('base64'), 'base64'] },
  });
  const vault = amount => ({ data: { parsed: { info: { tokenAmount: { amount } } } } });
  const mintAccount = supply => ({ context: { slot: 9 }, value: { data: { parsed: { type: 'mint', info: { supply } } } } });
  const fields = raydiumLpFields(owner, poolBytes(0n));
  assert.equal(fields.lpMint, mint);
  assert.equal(fields.baseVault, pool);
  assert.equal(fields.quoteVault, pool2);
  assert.equal(fields.lpReserve, 0n);
  const read = (bytes, balances) => async (method, params) => {
    if (method === 'getAccountInfo' && params[0] === pool) return account(bytes);
    if (method === 'getAccountInfo') return mintAccount('0');
    if (method === 'getMultipleAccounts') return { value: balances };
    throw new Error(method);
  };
  const withdrawn = await readPoolLp(pool, read(poolBytes(0n), [vault('0'), vault('0')]));
  assert.equal(withdrawn.status, 'withdrawn');
  assert.match(withdrawn.reason, /Liquidity withdrawn/);
  const mixed = await readPoolLp(pool, read(poolBytes(8n), [vault('0'), vault('4')]));
  assert.equal(mixed.status, 'not-verified');
  assert.match(mixed.reason, /do not agree/);
  const failed = await readPoolLp(pool, read(poolBytes(8n), [null, vault('4')]));
  assert.equal(failed.unavailable, 'source unavailable');
  assert.match(failed.reason, /vault balance/);
});

test('a quote-side pool is used when the mint is not the base of any returned pool', () => {
  const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const row = {
    relationships: {
      base_token: { data: { id: 'solana_' + other } },
      quote_token: { data: { id: 'solana_' + usdc } },
    },
    attributes: {
      address: pool, reserve_in_usd: '1000', base_token_price_usd: '70', quote_token_price_usd: '0.999',
      volume_usd: { h24: '5' }, price_change_percentage: { h24: '4' },
    },
  };
  const result = selectMintMarket({ data: [row] }, usdc, 'GeckoTerminal');
  assert.equal(result.pool, pool);
  assert.equal(result.priceUsd, 0.999);
  assert.equal(result.liquidityUsd, 1000);
  assert.equal(result.change24h, null);
});

test('PumpSwap, Raydium CPMM, and CLMM pools decode from recorded accounts', async () => {
  const load = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
  const santa = load('lp-santa-pool.json');
  const santaBytes = Buffer.from(santa.data, 'base64');
  assert.equal(encode58(santaBytes.subarray(107, 139)), santa.lpMint);
  const santaPool = decodeExtendedPool(santa.owner, [santa.data, 'base64']);
  assert.equal(santaPool.lpMint, santa.lpMint);
  const flipped = Buffer.from(santaBytes);
  flipped[0] ^= 0xff;
  assert.equal(decodeExtendedPool(santa.owner, [flipped.toString('base64'), 'base64']), null);
  const vaults = (base, quote) => ({ value: [
    { data: { parsed: { info: { tokenAmount: { amount: base } } } } },
    { data: { parsed: { info: { tokenAmount: { amount: quote } } } } },
  ] });
  const readSanta = balances => readPoolLp(santa.pool, async (method, params) => {
    if (method === 'getAccountInfo' && params[0] === santa.pool) return { context: { slot: santa.slot }, value: { owner: santa.owner, data: [santa.data, 'base64'] } };
    if (method === 'getAccountInfo') return { context: { slot: santa.lpMintSlot }, value: { data: { parsed: { type: 'mint', info: { supply: santa.lpMintSupply } } } } };
    if (method === 'getMultipleAccounts' && params[0][0] === santaPool.baseVault) return vaults(...balances);
    throw new Error(method);
  });
  const burned = await readSanta(['5', '5']);
  assert.equal(burned.status, 'burned');
  assert.match(burned.reason, /both vaults still hold tokens/);
  assert.equal(burned.slot, santa.lpMintSlot);
  const drained = await readSanta(['0', '0']);
  assert.equal(drained.status, 'withdrawn');
  const mixed = await readSanta(['5', '0']);
  assert.equal(mixed.status, 'not-verified');
  const cpmm = load('lp-cpmm-pool.json');
  const cpmmBytes = Buffer.from(cpmm.data, 'base64');
  const cpmmMint = encode58(cpmmBytes.subarray(136, 168));
  assert.equal(cpmmMint, cpmm.lpMint);
  const wallet = 'FcSCwPNo9jEi6T2hpJyS6Qyf7gnbCQBMRp9j4EQq4G58';
  const cpmmPool = decodeExtendedPool(cpmm.owner, [cpmm.data, 'base64']);
  const cpmmFlipped = Buffer.from(cpmmBytes);
  cpmmFlipped[0] ^= 0xff;
  assert.equal(decodeExtendedPool(cpmm.owner, [cpmmFlipped.toString('base64'), 'base64']), null);
  const held = await readPoolLp(cpmm.pool, async (method, params) => {
    if (method === 'getAccountInfo' && params[0] === cpmm.pool) return { context: { slot: cpmm.slot }, value: { owner: cpmm.owner, data: [cpmm.data, 'base64'] } };
    if (method === 'getAccountInfo') return { context: { slot: cpmm.slot }, value: { data: { parsed: { type: 'mint', info: { supply: '5' } } } } };
    if (method === 'getTokenLargestAccounts') return { value: [{ address: pool, amount: '5' }] };
    if (method === 'getMultipleAccounts' && params[0][0] === cpmmPool.baseVault) return { value: [
      { data: { parsed: { info: { tokenAmount: { amount: '4' } } } } },
      { data: { parsed: { info: { tokenAmount: { amount: '4' } } } } },
    ] };
    if (method === 'getMultipleAccounts' && params[0][0] === pool) return { value: [{ data: { parsed: { info: { owner: wallet } } } }] };
    if (method === 'getMultipleAccounts') return { value: [{ owner: '11111111111111111111111111111111' }] };
    throw new Error(method);
  });
  assert.equal(held.status, 'withdrawable');
  assert.match(held.reason, new RegExp(wallet));
  assert.match(held.href, /^https:\/\/solscan\.io\/account\//);
  const clmm = load('lp-clmm-pool.json');
  const nft = await readPoolLp(clmm.pool, async () => ({ context: { slot: clmm.slot }, value: { owner: clmm.owner, data: [clmm.data, 'base64'] } }));
  assert.equal(nft.reason, 'Liquidity positions are NFTs; not checked');
  assert.equal(nft.status, 'not-verified');
  const blank = await readPoolLp(pool, async () => ({ context: { slot: 3 }, value: { owner: other, data: [Buffer.from('not-a-pool').toString('base64'), 'base64'] } }));
  assert.match(blank.reason, /not decoded for an LP mint/);
  const system = '11111111111111111111111111111111';
  const balances = { base: 4n, quote: 4n };
  assert.equal(classifyFungibleHolders(mint, 5n, [{ owner: other, amount: 5n, address: pool, accountOwner: system }], 9, balances).status, 'withdrawable');
  const systemHeld = classifyFungibleHolders(mint, 5n, [{ owner: system, amount: 5n, address: system, accountOwner: system }], 9, balances);
  assert.equal(systemHeld.href, 'https://solscan.io/account/' + mint);
  assert.equal(systemHeld.href.includes('/' + system), false);
  assert.equal(classifyFungibleHolders(mint, 5n, [{ owner: other, amount: 5n, address: pool, accountOwner: null }], 9, balances).status, 'not-verified');
  const market = selectMintMarket({ data: [gecko(santa.pool, mint, { reserve_in_usd: '1000', base_token_price_usd: '0.42' })] }, mint, 'GeckoTerminal');
  const thrown = await readPoolLp(santa.pool, async (method, params) => {
    if (method === 'getAccountInfo' && params[0] === santa.pool) return { context: { slot: santa.slot }, value: { owner: santa.owner, data: [santa.data, 'base64'] } };
    throw new Error('rpc down');
  });
  const snapshot = { kind: 'market', ...market, lp: thrown };
  assert.equal(snapshot.priceUsd, 0.42);
  assert.equal(snapshot.liquidityUsd, 1000);
  assert.equal(snapshot.lp.unavailable, 'source unavailable');
});
