import { TOKEN_PROGRAMS } from './wallet.mjs';
import { knownIssuer } from './known-issuers.mjs';
import { readTokenAccounts } from './token-account-read.mjs';
import { coinGeckoPlan, ONCHAIN, requestUrl } from './coingecko-onchain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { claimCoreRead, marketRetryDelay, temporaryMarketStatus } from './gecko-transport.mjs';
import { poolProviderPartial } from './token-page.mjs';
import { selectMintMarket } from './mint-market-snapshot.mjs';
import {
  assembleBriefing,
  includeUnchecked,
  metadataFromMint,
  mintAccountEvidence,
  parseTokenAccount,
  readSetAuthorityChanges,
  reclaimableRent,
  uiAmount,
  pricesFromDex,
  searchHit,
  solanaMintFromCoin,
  withProOrPublic,
} from './wallet-health.mjs';

const PARSED = { encoding: 'jsonParsed', commitment: 'finalized' };
/** One exact-pool read covers 30 mints. Ten calls is the whole price budget. */
export const PRICE_CHUNK = 30;
export const PRICE_CALL_CAP = 10;
export const PRICE_MINT_CAP = PRICE_CHUNK * PRICE_CALL_CAP;
export const PRICE_BUDGET_MS = 12_000;
export const LISTING_BUDGET_MS = 12_000;
/** Fresh quotes survive a short rate limit so the wallet view keeps its prices. */
export const PRICE_CACHE_MS = 60_000;
/** A rate limit or temporary failure is tried once more, then the next source runs. */
export const RATE_RETRY_LIMIT = 1;
export const RATE_BACKOFF_MS = 50;
const PRICE_SOURCES = ['CoinGecko', 'GeckoTerminal', 'DEX Screener'];
const priceCache = new Map();
/** Dollar stables we can rank before a price host answers. wSOL stays in balance order. */
const STABLE_USD = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB',
]);

function unitUsd(mint, explicit, prices) {
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const quoted = prices && (typeof prices[mint] === 'number' ? prices[mint] : prices[mint]?.usd);
  if (Number.isFinite(quoted) && quoted > 0) return quoted;
  if (STABLE_USD.has(mint)) return 1;
  return null;
}

/** Known USD value first, then the existing balance order. */
export function priceCapOrder(entries, prices) {
  const known = [];
  const rest = [];
  for (const row of entries || []) {
    const mint = row[0];
    const balance = Number(row[1]) || 0;
    const usd = unitUsd(mint, Number(row[2]), prices);
    if (usd != null) known.push([mint, balance, usd * balance]);
    else rest.push([mint, balance]);
  }
  known.sort((a, b) => b[2] - a[2] || b[1] - a[1] || a[0].localeCompare(b[0]));
  rest.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [...known.map(row => row[0]), ...rest.map(row => row[0])];
}

function headerValue(response, name) {
  const headers = response?.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value == null || value === '' ? '' : String(value);
  }
  const value = headers[name] ?? headers[name.toLowerCase()] ?? headers['Retry-After'];
  return typeof value === 'string' ? value : '';
}

/** Retry-After wins when the provider sends one. The wait stays within a second. */
export function priceRetryDelay(retryAfter, exponentialIndex, now = Date.now()) {
  if (typeof retryAfter === 'string' && retryAfter.trim()) return marketRetryDelay(retryAfter, now);
  const shift = RATE_BACKOFF_MS * (2 ** exponentialIndex);
  return Math.min(shift, 1000);
}

async function readJson(fetchImpl, url, headers, timeoutMs = 6000) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json', ...headers },
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const retryAfter = headerValue(response, 'retry-after');
  if (!response?.ok) return { ok: false, status: response?.status || 0, body: null, retryAfter };
  return { ok: true, status: response.status, body: await response.json(), retryAfter };
}

function pickKey(mint, sourceLabel, pool) {
  return mint + '\n' + (sourceLabel || '') + '\n' + (pool || '');
}

function freshPick(entry, now) {
  const pick = entry?.pick;
  if (!pick || now < pick.savedAt || now >= entry.until) {
    return null;
  }
  return pick;
}

/** One cached pick is price, source, pool, and time together. A different pool or source is a miss. */
function recallPrice(mint, now, wanted = {}) {
  const wantPool = typeof wanted.pool === 'string' ? wanted.pool : '';
  const wantSource = typeof wanted.source === 'string' ? wanted.source : '';
  const key = wantPool && wantSource ? pickKey(mint, wantSource, wantPool)
    : wantPool ? mint + '\n' + wantPool
      : wantSource ? mint + '\n' + wantSource
        : mint;
  const pick = freshPick(priceCache.get(key), now);
  if (!pick) return null;
  if ((wantPool && pick.pool !== wantPool) || (wantSource && pick.sourceLabel !== wantSource)) return null;
  return {
    usd: pick.price,
    source: pick.sourceLabel,
    pool: pick.pool,
    savedAt: pick.savedAt,
    liquidityUsd: Number.isFinite(pick.liquidityUsd) ? pick.liquidityUsd : null,
    ...(pick.skipped ? { skipped: pick.skipped } : {}),
  };
}

function rememberPrice(mint, row, now) {
  if (!(row?.usd > 0) || !PRICE_SOURCES.includes(row.source)) return;
  const pick = {
    price: row.usd,
    sourceLabel: row.source,
    pool: typeof row.pool === 'string' ? row.pool : '',
    savedAt: Number.isFinite(row.savedAt) ? row.savedAt : now,
    liquidityUsd: Number.isFinite(row.liquidityUsd) ? row.liquidityUsd : null,
    skipped: typeof row.skipped === 'string' ? row.skipped : '',
  };
  const entry = { pick, until: now + PRICE_CACHE_MS };
  for (const key of [mint, mint + '\n' + pick.pool, mint + '\n' + pick.sourceLabel, pickKey(mint, pick.sourceLabel, pick.pool)]) {
    priceCache.set(key, entry);
  }
  while (priceCache.size > 512) priceCache.delete(priceCache.keys().next().value);
}

function quoteRow(snapshot, source) {
  const usd = Number(snapshot?.priceUsd ?? snapshot?.usd);
  const liquidity = Number(snapshot?.liquidityUsd);
  const row = {
    usd: Number.isFinite(usd) && usd > 0 ? usd : null,
    liquidityUsd: Number.isFinite(liquidity) ? liquidity : null,
    pool: typeof snapshot?.pool === 'string' ? snapshot.pool : '',
  };
  if (row.usd && PRICE_SOURCES.includes(source)) row.source = source;
  return row;
}

function poolRows(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (Array.isArray(body.included)) {
    const pools = body.included.filter(row => row?.attributes && (row.type === 'pool' || row.relationships?.base_token));
    if (pools.length) return pools;
  }
  if (Array.isArray(body.data) && body.data.some(row => row?.relationships?.base_token && row?.attributes?.address)) return body.data;
  return null;
}

function pricesFromPools(body, mints, source) {
  const rows = poolRows(body);
  if (!rows) return null;
  const prices = {};
  for (const mint of mints) {
    let snapshot = null;
    try { snapshot = selectMintMarket({ data: rows }, mint, source); }
    catch { snapshot = null; }
    if (snapshot) prices[mint] = quoteRow(snapshot, source);
  }
  return prices;
}

function poolListUrl(plan, joined) {
  const path = (plan.tier === 'geckoterminal' ? '' : '/onchain') + '/networks/solana/tokens/multi/' + joined;
  return String(requestUrl(plan, { path, query: { include: 'top_pools' } }));
}

/** Why the wallet-balances price was not used. A failed body is never a price. */
export function walletBalanceSkip(status) {
  if (status === 401) return 'CoinGecko wallet balances returned 401';
  if (status === 402 || status === 403) return 'CoinGecko wallet balances are not on this plan';
  if (status === 429) return 'CoinGecko wallet balances are rate-limited right now';
  return 'CoinGecko wallet balances are unavailable right now';
}

function walletBalancesUrl(plan, wallet) {
  return String(requestUrl(plan, {
    path: ONCHAIN.walletBalances(wallet),
    query: { networks: 'solana', token_type: 'non_native', per_page: '100' },
  }));
}

/** Priced SPL rows only. A null price is absent, not zero. */
function pricesFromWalletBalances(body, mints, now) {
  const balances = body?.data?.attributes?.balances;
  if (!Array.isArray(balances)) return null;
  const updated = new Map();
  for (const network of Array.isArray(body?.data?.attributes?.networks) ? body.data.attributes.networks : []) {
    const at = Date.parse(network?.last_updated_at || '');
    if (typeof network?.network === 'string' && Number.isFinite(at)) updated.set(network.network, at);
  }
  const wanted = new Set(mints);
  const prices = {};
  for (const row of balances) {
    if (row?.network && row.network !== 'solana') continue;
    const mint = typeof row?.address === 'string' ? row.address : '';
    if (!wanted.has(mint)) continue;
    const usd = Number(row.price_usd);
    if (!(usd > 0)) continue;
    const liquidity = Number(row.total_reserve_in_usd);
    prices[mint] = {
      usd,
      liquidityUsd: Number.isFinite(liquidity) ? liquidity : null,
      pool: '',
      source: 'CoinGecko',
      savedAt: updated.get('solana') || now,
    };
  }
  return prices;
}

async function readHost(fetchImpl, url, headers, gate) {
  let exponential = 0;
  let last = { ok: false, status: 0, body: null, retryAfter: '' };
  for (let attempt = 0; attempt <= RATE_RETRY_LIMIT; attempt += 1) {
    if (!gate.permit()) return { ...last, skipped: true };
    const timeoutMs = Math.min(6000, Math.max(1, gate.remaining()));
    try { last = await readJson(fetchImpl, url, headers, timeoutMs); }
    catch { last = { ok: false, status: 0, body: null, retryAfter: '' }; }
    const temporary = last.status === 0 || temporaryMarketStatus(last.status);
    if (!temporary || attempt === RATE_RETRY_LIMIT) return last;
    const delay = priceRetryDelay(last.retryAfter, exponential, gate.now());
    if (!last.retryAfter) exponential += 1;
    if (!(delay > 0) || delay > gate.remaining()) return last;
    await gate.sleep(delay);
  }
  return last;
}

async function readDexChunk(fetchImpl, list, gate) {
  const joined = list.join(',');
  const url = 'https://api.dexscreener.com/tokens/v1/solana/' + joined;
  let read = { ok: false, status: 0, body: null, retryAfter: '' };
  for (let attempt = 0; attempt <= RATE_RETRY_LIMIT; attempt += 1) {
    const timeoutMs = Math.min(6000, Math.max(1, gate.remaining()));
    try { read = await readJson(fetchImpl, url, {}, timeoutMs); }
    catch { read = { ok: false, status: 0, body: null, retryAfter: '' }; }
    const temporary = read.status === 0 || temporaryMarketStatus(read.status);
    if (read.ok || !temporary || attempt === RATE_RETRY_LIMIT) break;
    const delay = priceRetryDelay(read.retryAfter, attempt, gate.now());
    if (!(delay > 0) || delay > gate.remaining()) break;
    await gate.sleep(delay);
  }
  if (!read.ok) return { failed: true, status: read.status || 0 };
  const parsed = pricesFromDex(read.body, list);
  if (!parsed) return { failed: true, status: read.status || 0 };
  const prices = {};
  for (const [mint, row] of Object.entries(parsed)) prices[mint] = quoteRow(row, 'DEX Screener');
  return { failed: false, prices, status: read.status };
}

function absorb(quotes, map) {
  if (!map) return;
  for (const [mint, row] of Object.entries(map)) {
    const current = quotes[mint];
    if (current?.usd > 0) continue;
    if (row?.usd > 0 || !current) quotes[mint] = row;
  }
}

/** No cached dollar is reused once the core pool is full. */
export function rateLimitedPrices(now = Date.now) {
  const at = new Date(typeof now === 'function' ? now() : now).toISOString();
  return {
    status: 'unavailable',
    prices: {},
    source: 'unavailable',
    covered: [],
    partials: [
      { provider: 'CoinGecko', label: walletBalanceSkip(429) + ', so this price is not shown', asOf: at },
      poolProviderPartial('GeckoTerminal', 429, at),
      poolProviderPartial('DEX Screener', 429, at),
    ],
  };
}

/** Briefing shape for a full core pool: labelled partials, and no holding figure. */
export function rateLimitedWalletBriefing(now = Date.now) {
  const at = new Date(typeof now === 'function' ? now() : now).toISOString();
  return {
    counts: { green: 0, amber: 0, red: 0, grey: 0 },
    total: 0,
    checked: 0,
    clear: 0,
    checkedAt: at,
    priceStatus: 'unavailable',
    listingStatus: 'hidden',
    mintStatus: 'unavailable',
    airdropStatus: 'unavailable',
    authorityStatus: 'unavailable',
    coverage: [],
    checks: [],
    risky: [],
    holdings: [],
    expected: [],
    delegates: [],
    authorities: [],
    partials: rateLimitedPrices(now).partials,
  };
}

export async function readPrices(fetchImpl, mints, options = {}) {
  const now = options.now || Date.now;
  const list = (mints || []).slice(0, PRICE_MINT_CAP);
  if (!list.length) return { status: 'ok', prices: {}, source: 'none', covered: [] };
  const release = claimCoreRead(options.budget);
  if (!release) return rateLimitedPrices(now);
  return readPricesAdmitted(fetchImpl, mints, options).finally(() => release());
}

async function readPricesAdmitted(fetchImpl, mints, options = {}) {
  const list = (mints || []).slice(0, PRICE_MINT_CAP);
  const now = options.now || Date.now;
  const budgetMs = Number.isFinite(options.budgetMs) ? options.budgetMs : PRICE_BUDGET_MS;
  const maxCalls = Number.isInteger(options.maxCalls) ? options.maxCalls : PRICE_CALL_CAP;
  const proKey = typeof options.proKey === 'string' ? options.proKey : '';
  const reservePro = options.reservePro;
  const started = now();
  if (!list.length) return { status: 'ok', prices: {}, source: 'none', covered: [] };
  const prices = {};
  const covered = [];
  let calls = 0;
  let status = 'unavailable';
  let source = 'unavailable';
  let coinDown = !proKey || !reservePro;
  let geckoDown = false;
  let dexDown = false;
  const limited = [];
  const rememberLimit = (provider, status) => {
    if (limited.some(row => row.provider === provider)) return;
    if (!(status === 0 || temporaryMarketStatus(status))) return;
    limited.push(poolProviderPartial(provider, status, new Date(now()).toISOString()));
  };
  const gate = {
    now,
    sleep: options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms))),
    remaining: () => budgetMs - (now() - started),
    permit: () => {
      if (calls >= maxCalls || now() - started >= budgetMs) return false;
      calls += 1;
      return true;
    },
  };
  const note = label => {
    if (!label) return;
    if (source === 'unavailable' || source === label) source = label;
    else source = 'mixed';
  };
  const pending = [];
  for (const mint of list) {
    const hit = recallPrice(mint, now(), { pool: options.pool, source: options.source });
    if (!hit) { pending.push(mint); continue; }
    prices[mint] = hit;
    covered.push(mint);
    status = 'ok';
    note(hit.source);
  }
  let walletSkip = '';
  let walletAnswered = false;
  const wallet = isMintAddress(options.wallet) ? options.wallet : '';
  if (!coinDown && wallet && pending.length) {
    let reserved = false;
    try { await reservePro(); reserved = true; }
    catch { coinDown = true; }
    if (reserved) {
      const plan = coinGeckoPlan({ pro: proKey });
      const headers = {};
      if (plan.header && plan.key) headers[plan.header] = plan.key;
      const read = await readHost(fetchImpl, walletBalancesUrl(plan, wallet), headers, gate);
      const parsed = read.ok ? pricesFromWalletBalances(read.body, pending, now()) : null;
      if (parsed) {
        walletAnswered = true;
        for (const [mint, row] of Object.entries(parsed)) {
          prices[mint] = row;
          covered.push(mint);
          status = 'ok';
          rememberPrice(mint, row, now());
          note(row.source);
        }
      } else if (!(read.skipped && !read.status)) {
        walletSkip = walletBalanceSkip(read.status);
      }
    }
  }
  const fallbackSkip = walletSkip || (walletAnswered ? 'CoinGecko did not price this token' : '');
  const stillPending = pending.filter(mint => !(prices[mint]?.usd > 0));
  for (let index = 0; index < stillPending.length; index += PRICE_CHUNK) {
    const slice = stillPending.slice(index, index + PRICE_CHUNK);
    const quotes = {};
    const missing = () => slice.filter(mint => !(quotes[mint]?.usd > 0));
    if (!coinDown && missing().length) {
      let reserved = false;
      try { await reservePro(); reserved = true; }
      catch { coinDown = true; }
      if (reserved) {
        const plan = coinGeckoPlan({ pro: proKey });
        const headers = {};
        if (plan.header && plan.key) headers[plan.header] = plan.key;
        const wanted = missing();
        const read = await readHost(fetchImpl, poolListUrl(plan, wanted.join(',')), headers, gate);
        if (!read.skipped && !read.ok) coinDown = true;
        if (read.ok) absorb(quotes, pricesFromPools(read.body, wanted, 'CoinGecko'));
      }
    }
    if (!geckoDown && missing().length) {
      const wanted = missing();
      const read = await readHost(fetchImpl, poolListUrl(coinGeckoPlan({}), wanted.join(',')), {}, gate);
      if (!read.skipped && !read.ok) {
        geckoDown = true;
        rememberLimit('GeckoTerminal', read.status);
      }
      if (read.ok) absorb(quotes, pricesFromPools(read.body, wanted, 'GeckoTerminal'));
    }
    if (!dexDown && missing().length) {
      const wanted = missing();
      if (gate.permit()) {
        const dex = await readDexChunk(fetchImpl, wanted, gate);
        if (dex.failed) {
          dexDown = true;
          rememberLimit('DEX Screener', dex.status);
        } else absorb(quotes, dex.prices);
      }
    }
    for (const mint of slice) {
      const row = quotes[mint];
      if (!row) continue;
      prices[mint] = row;
      covered.push(mint);
      status = 'ok';
      if (row.usd > 0) {
        if (fallbackSkip) row.skipped = fallbackSkip;
        if (!Number.isFinite(row.savedAt)) row.savedAt = now();
        rememberPrice(mint, row, now());
        note(row.source);
      }
    }
  }
  const missingPool = list.some(mint => !Number.isFinite(prices[mint]?.liquidityUsd));
  const partials = missingPool ? limited.slice() : [];
  if (fallbackSkip && list.some(mint => !(prices[mint]?.usd > 0))) {
    partials.push({
      provider: 'CoinGecko',
      label: fallbackSkip + ', so this price is not shown',
      asOf: new Date(now()).toISOString(),
    });
  }
  return { status, prices, source, covered, partials };
}

async function coinBySymbol(fetchImpl, origin, symbol, headers, timeoutFor) {
  const query = encodeURIComponent(symbol);
  const foundRead = await readJson(fetchImpl, origin + '/api/v3/search?query=' + query, headers, timeoutFor());
  const found = foundRead.ok ? foundRead.body : null;
  const hit = searchHit(found, symbol);
  if (!hit?.id) return found ? { none: true } : null;
  const coinRead = await readJson(fetchImpl, origin + '/api/v3/coins/' + encodeURIComponent(hit.id) + '?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false', headers, timeoutFor());
  const coin = coinRead.ok ? coinRead.body : null;
  if (!coin) return null;
  const mint = solanaMintFromCoin(coin);
  return mint ? { id: hit.id, name: coin.name || hit.name || '', symbol: coin.symbol || hit.symbol || symbol, mint } : { none: true };
}

export async function readListing(symbol, { fetchImpl, proKey, reservePro, now = Date.now, budgetMs = LISTING_BUDGET_MS, started = now() } = {}) {
  const clock = typeof now === 'function' ? now : () => now;
  const timeoutFor = () => Math.min(6000, Math.max(1, budgetMs - (clock() - started)));
  const headers = proKey ? { 'x-cg-pro-api-key': proKey } : {};
  const proCall = proKey ? () => coinBySymbol(fetchImpl, 'https://pro-api.coingecko.com', symbol, headers, timeoutFor) : null;
  return withProOrPublic(reservePro, proCall, () => coinBySymbol(fetchImpl, 'https://api.coingecko.com', symbol, {}, timeoutFor));
}

function walletSigned(tx, wallet) {
  const keys = tx?.transaction?.message?.accountKeys || [];
  return keys.some(key => typeof key !== 'string' && key?.pubkey === wallet && key.signer === true);
}

async function readInbound(rpc, account, wallet) {
  try {
    const sigs = await rpc('getSignaturesForAddress', [account, { limit: 1, commitment: 'finalized' }]);
    const signature = Array.isArray(sigs) ? sigs[0]?.signature : sigs?.value?.[0]?.signature;
    if (typeof signature !== 'string') return null;
    const tx = await rpc('getTransaction', [signature, { ...PARSED, maxSupportedTransactionVersion: 1 }]);
    if (!tx) return { failed: true };
    return { signature, selfSigned: walletSigned(tx, wallet) };
  } catch { return { failed: true }; }
}

/**
 * @param {string} address
 * @param {{ rpc: (method: string, params: unknown[]) => Promise<any>, fetchImpl: typeof fetch, proKey?: string, reservePro?: () => Promise<void>, now?: () => number }} [options]
 */
export async function loadWalletHealth(address, options = {}) {
  const { rpc, fetchImpl, proKey, reservePro, now = Date.now } = options;
  const accounts = [];
  const rentRows = [];
  const rentSlots = [];
  let programs = 0;
  let rentRead = true;
  let rentSlotKnown = true;
  const coverage = [];
  for (const programId of TOKEN_PROGRAMS) {
    try {
      const result = await readTokenAccounts(rpc, 'getTokenAccountsByOwner', [address, { programId }, PARSED]);
      programs += 1;
      coverage.push({ programId, status: 'ok' });
      const slot = result?.context?.slot;
      if (Number.isSafeInteger(slot) && slot >= 0) rentSlots.push(slot);
      else rentSlotKnown = false;
      const list = result?.value || [];
      rentRows.push(...list);
      for (const row of list) {
        const parsed = parseTokenAccount(row, programId);
        if (parsed) accounts.push(parsed);
      }
    } catch {
      rentRead = false;
      coverage.push({ programId, status: 'unavailable' });
    }
  }
  if (!programs) {
    const error = new Error('source unavailable');
    error.code = 'unavailable';
    throw error;
  }
  const balance = new Map();
  for (const account of accounts) balance.set(account.mint, (balance.get(account.mint) || 0) + (uiAmount(account.amount, account.decimals) || 0));
  const entries = [...balance.entries()];
  const clock = typeof now === 'function' ? now : () => now;
  const market = await readPrices(fetchImpl, priceCapOrder(entries).slice(0, PRICE_MINT_CAP), { now: clock, proKey, reservePro, wallet: address });
  const byValue = priceCapOrder(entries, market.prices);
  const priced = new Set(market.covered || []);
  const pricedMints = byValue.filter(mint => priced.has(mint)).sort((a, b) => {
    const av = Number.isFinite(market.prices?.[a]?.usd) ? market.prices[a].usd * balance.get(a) : -1;
    const bv = Number.isFinite(market.prices?.[b]?.usd) ? market.prices[b].usd * balance.get(b) : -1;
    return bv - av || balance.get(b) - balance.get(a) || a.localeCompare(b);
  }).slice(0, 30);
  // A failed price read still lists every holding. Rows stay visible with the amount.
  const mints = pricedMints.length ? pricedMints : byValue;
  let mintReads = {};
  let mintStatus = 'ok';
  for (let index = 0; index < mints.length; index += 100) {
    const slice = mints.slice(index, index + 100);
    try {
      const result = await rpc('getMultipleAccounts', [slice, PARSED]);
      const slot = Number.isSafeInteger(result?.context?.slot) ? result.context.slot : null;
      slice.forEach((mint, mintIndex) => {
        const value = result?.value?.[mintIndex];
        const info = value?.data?.parsed?.type === 'mint' ? value.data.parsed.info : null;
        mintReads[mint] = info ? mintAccountEvidence(info, slot) : { ok: false, read: 'getMultipleAccounts' };
      });
    } catch {
      mintStatus = 'unavailable';
      for (const mint of slice) mintReads[mint] = { ok: false, read: 'getMultipleAccounts' };
    }
  }
  const symbols = [];
  for (const mint of mints) {
    const meta = mintReads[mint]?.metadata || metadataFromMint(mintReads[mint]);
    const symbol = meta?.symbol || '';
    if (symbol && !symbols.includes(symbol)) symbols.push(symbol);
    if (symbols.length === 4) break;
  }
  const listings = [];
  let listingStatus = symbols.length ? 'ok' : 'hidden';
  let listingSource = '';
  const listingStarted = clock();
  for (const symbol of symbols) {
    const read = await readListing(symbol, { fetchImpl, proKey, reservePro, now: clock, budgetMs: LISTING_BUDGET_MS, started: listingStarted });
    listingSource = listingSource || read.source;
    if (read.source === 'unavailable') { listingStatus = 'unavailable'; break; }
    if (read.result && !read.result.none && read.result.mint) listings.push(read.result);
  }
  const inbound = {};
  let airdropTried = 0;
  let airdropFailed = 0;
  const checkedMints = new Set(mints);
  const dusty = accounts.filter(account => {
    const liquidity = market.prices?.[account.mint]?.liquidityUsd;
    return checkedMints.has(account.mint) && !knownIssuer(account.mint) && Number.isFinite(liquidity) && liquidity < 1000;
  }).slice(0, 2);
  for (const account of dusty) {
    airdropTried += 1;
    const delivery = await readInbound(rpc, account.address, address);
    if (!delivery || delivery.failed) airdropFailed += 1;
    else inbound[account.address] = delivery;
  }
  let authorityStatus = 'unavailable';
  let authorityChanges = [];
  try {
    if (!accounts.length) authorityStatus = 'ok';
    else {
      const scan = await readSetAuthorityChanges(rpc, accounts);
      authorityStatus = scan.status;
      authorityChanges = scan.changes;
    }
  } catch { authorityStatus = 'unavailable'; }
  const briefing = assembleBriefing({
    wallet: address,
    accounts,
    mints: mintReads,
    prices: market.prices,
    listings,
    inbound,
    priceStatus: market.status,
    listingStatus,
    verdictMints: mints,
    authorityChanges,
  });
  briefing.authorityStatus = authorityStatus;
  const covered = includeUnchecked(briefing, byValue.length, mints.length);
  Object.assign(briefing, covered);
  briefing.coverage = coverage;
  briefing.mintStatus = mintStatus;
  briefing.priceSource = market.source;
  if (market.partials?.length) briefing.partials = market.partials;
  briefing.listingSource = listingSource;
  briefing.airdropStatus = airdropTried && airdropFailed === airdropTried ? 'unavailable' : 'ok';
  briefing.checkedAt = new Date(typeof now === 'function' ? now() : now).toISOString();
  const rent = rentRead ? reclaimableRent(rentRows, address) : { status: 'unavailable' };
  if (rent.status === 'ok') {
    rent.readAt = briefing.checkedAt;
    if (rentSlotKnown && rentSlots.length === programs) rent.slot = Math.max(...rentSlots);
  }
  briefing.rent = rent;
  return briefing;
}
