import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { flagPools } from './readout.mjs';
import { ANALYST_BUDGET_REASON, isAnalystBudgetError } from './request-security.mjs';

export const DEPTH_WINDOWS = {
  '1m': { unit: 'minute', aggregate: '1', limit: '60', seconds: 60 * 60 },
  '15m': { unit: 'minute', aggregate: '15', limit: '96', seconds: 15 * 60 * 96 },
  '1hr': { unit: 'hour', aggregate: '1', limit: '24', seconds: 24 * 3600 },
  '4hr': { unit: 'hour', aggregate: '4', limit: '42', seconds: 4 * 3600 * 42 },
  '24hr': { unit: 'day', aggregate: '1', limit: '30', seconds: 30 * 86400 },
  'w': { unit: 'day', aggregate: '1', limit: '12', seconds: 12 * 7 * 86400 },
};

const number = value => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

export function parseOhlcv(body, nowSeconds) {
  const rows = body?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(rows)) return null;
  const candles = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const [time, open, high, low, close, volume] = row.map(number);
    if (![time, open, high, low, close, volume].every(value => value !== null)) continue;
    if (!Number.isInteger(time) || time <= 0 || time > nowSeconds + 120) continue;
    if (low <= 0 || high < Math.max(open, close) || low > Math.min(open, close) || volume < 0) continue;
    candles.push({ time, open, high, low, close, volume });
  }
  candles.sort((a, b) => a.time - b.time);
  const unique = [];
  for (const candle of candles) {
    if (unique.length && unique[unique.length - 1].time === candle.time) unique.pop();
    unique.push(candle);
  }
  return unique.length ? unique : null;
}

export function parseDepthPools(body, mint) {
  const rows = Array.isArray(body?.data) ? body.data : null;
  if (!rows) return null;
  const pools = [];
  for (const row of rows) {
    const attrs = row?.attributes || {};
    const base = row?.relationships?.base_token?.data?.id;
    const quote = row?.relationships?.quote_token?.data?.id;
    const side = base === 'solana_' + mint ? 'base' : quote === 'solana_' + mint ? 'quote' : null;
    if (!side || !isMintAddress(attrs.address)) continue;
    const liquidity = number(attrs.reserve_in_usd);
    if (liquidity === null) continue;
    const changes = {};
    for (const key of ['m5', 'h1', 'h6', 'h24']) {
      const value = number(attrs.price_change_percentage?.[key]);
      if (side === 'base' && value !== null) changes[key] = value;
    }
    const tx = attrs.transactions?.h24 || attrs.transactions?.h1 || {};
    const volumeUsd = number(attrs.volume_usd?.h24);
    const quoteId = typeof quote === 'string' && quote.startsWith('solana_') ? quote.slice('solana_'.length) : '';
    pools.push({
      pool: attrs.address,
      side,
      quoteMint: quoteId,
      name: typeof attrs.name === 'string' ? attrs.name.slice(0, 80) : '',
      liquidityUsd: liquidity,
      fdvUsd: number(attrs.fdv_usd),
      marketCapUsd: number(attrs.market_cap_usd),
      priceUsd: side === 'base' ? number(attrs.base_token_price_usd) : number(attrs.quote_token_price_usd),
      changes,
      buys: number(tx.buys),
      sells: number(tx.sells),
      volumeUsd,
      href: 'https://www.geckoterminal.com/solana/pools/' + attrs.address,
    });
  }
  const flagged = new Map(flagPools(pools).map(row => [row.pool, row.flagged]));
  for (const row of pools) row.flagged = flagged.get(row.pool) === true;
  pools.sort((a, b) => (a.flagged === b.flagged ? 0 : a.flagged ? 1 : -1) || (a.side === b.side ? 0 : a.side === 'base' ? -1 : 1) || b.liquidityUsd - a.liquidityUsd || a.pool.localeCompare(b.pool));
  return pools.slice(0, 5);
}

export function parseTrades(body, mint, side) {
  const rows = Array.isArray(body?.data) ? body.data : null;
  if (!rows) return null;
  const trades = [];
  for (const row of rows) {
    const attrs = row?.attributes || {};
    const from = attrs.from_token_address;
    const to = attrs.to_token_address;
    if (mint && (typeof from === 'string' || typeof to === 'string') && from !== mint && to !== mint) continue;
    let kind = attrs.kind === 'buy' || attrs.kind === 'sell' ? attrs.kind : null;
    if (side === 'quote' && kind) kind = kind === 'buy' ? 'sell' : 'buy';
    const hash = typeof attrs.tx_hash === 'string' ? attrs.tx_hash : '';
    const volume = number(attrs.volume_in_usd);
    const at = Date.parse(attrs.block_timestamp || '');
    const wallet = typeof attrs.tx_from_address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(attrs.tx_from_address) ? attrs.tx_from_address : '';
    if (!kind || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(hash) || volume === null || !Number.isFinite(at)) continue;
    trades.push({ kind, volumeUsd: volume, at: new Date(at).toISOString(), href: 'https://solscan.io/tx/' + hash, ...(wallet ? { wallet } : {}) });
  }
  trades.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.href.localeCompare(b.href));
  return trades.slice(0, 100);
}

/** 1m, 15m, and 1hr keep the clock. Longer candles keep the month and day. */
export function chartAxisLabel(text, windowKey) {
  const bare = String(text || '').replace(/ UTC$/, '');
  if (windowKey === '4hr' || windowKey === '24hr' || windowKey === 'w') return bare;
  return bare.replace(/^\d\d-\d\d /, '');
}

/** Null when nothing was sold. An empty formatter drops the worth clause instead of printing "worth $". */
export function sellSummary(trades, formatWorth) {
  const list = Array.isArray(trades) ? trades : [];
  const sells = list.filter(row => row?.kind === 'sell');
  if (!sells.length) return null;
  const worth = sells.reduce((sum, row) => sum + (Number(row.volumeUsd) || 0), 0);
  const lead = list.length === 1
    ? 'The last trade was a sell'
    : sells.length + ' of the last ' + list.length + ' trades ' + (sells.length === 1 ? 'was a sell' : 'were sells');
  const worthText = typeof formatWorth === 'function' ? formatWorth(worth) : '';
  if (typeof formatWorth === 'function' && !worthText) return { lead, worth: null, text: lead + '.' };
  const shown = worthText || '';
  return { lead, worth, text: shown ? lead + ', worth ' + shown + '.' : lead + '.' };
}

/** One plain line when a named source returned no usable candles. */
export function chartUnavailableLine(source) {
  if (source !== 'GeckoTerminal' && source !== 'CoinGecko') return null;
  return 'Price chart unavailable: ' + source + ' returned no candles for this pool.';
}

/** A change that rounds to 0% is neutral: no up or down arrow. */
export function priceChangeClass(change) {
  if (typeof change !== 'number' || !Number.isFinite(change)) return null;
  const shown = Number(change.toFixed(1));
  if (shown === 0) return 'neutral';
  return shown < 0 ? 'down' : 'up';
}

export function trendingFlag(body, mint) {
  const rows = Array.isArray(body?.data) ? body.data : null;
  if (!rows) return null;
  return rows.some(row => row?.relationships?.base_token?.data?.id === 'solana_' + mint);
}

async function readJson(fetchImpl, url, headers) {
  const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(2500) });
  const text = typeof response.text === 'function' ? await response.text() : '';
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  const message = body?.status?.error_message || body?.errors?.[0]?.title || '';
  return { ok: response.ok === true, status: response.status || 0, body, message: String(message).slice(0, 120) };
}

function planPath(tier, path) {
  return (tier === 'geckoterminal' ? '' : '/onchain') + path;
}

export function depthCredit(tier) {
  return tier === 'geckoterminal'
    ? { attribution: 'Data by GeckoTerminal', sourceUrl: 'https://www.geckoterminal.com' }
    : { attribution: 'Data by CoinGecko API', sourceUrl: 'https://www.coingecko.com/en/api' };
}

export async function fetchMarketDepth(mint, pool, windowKey, credentials, fetchImpl = fetch, now = Date.now, reservePro) {
  if (!isMintAddress(mint) || (pool && !isMintAddress(pool)) || !Object.hasOwn(DEPTH_WINDOWS, windowKey)) return { kind: 'invalid' };
  const plan = coinGeckoPlan(credentials);
  const spec = DEPTH_WINDOWS[windowKey];
  const at = typeof now === 'function' ? now() : now;
  const nowSeconds = Math.floor(at / 1000);
  const blocks = {};
  const blocked = [];
  let skipPro = plan.tier === 'geckoterminal';
  let budgetLimited = false;
  let budgetRetry = 1;
  async function load(path, query) {
    if (budgetLimited) return { body: null, tier: 'coingecko', budget: true };
    let tier = skipPro ? 'geckoterminal' : 'coingecko';
    if (tier === 'coingecko' && reservePro) {
      try { await reservePro(); }
      catch (error) {
        if (isAnalystBudgetError(error)) {
          budgetLimited = true;
          budgetRetry = error.retryMinutes || 1;
          skipPro = true;
          return { body: null, tier: 'coingecko', budget: true };
        }
        tier = 'geckoterminal';
        skipPro = true;
      }
    }
    const active = tier === 'geckoterminal' ? coinGeckoPlan({}) : plan;
    const headers = { accept: 'application/json' };
    if (tier !== 'geckoterminal' && active.header && active.key) headers[active.header] = active.key;
    const url = requestUrl(active, { path: planPath(tier, path), query });
    let result = await readJson(fetchImpl, url, headers).catch(() => ({ ok: false, status: 0, body: null, message: '' }));
    if (!result.ok && tier !== 'geckoterminal' && (result.status === 401 || result.status === 403 || result.status === 429)) {
      blocked.push({ endpoint: path, status: result.status });
      skipPro = true;
      tier = 'geckoterminal';
      const fallback = requestUrl(coinGeckoPlan({}), { path, query });
      result = await readJson(fetchImpl, fallback, { accept: 'application/json' }).catch(() => ({ ok: false, status: 0, body: null, message: '' }));
    }
    return { body: result.ok ? result.body : null, tier };
  }
  function note(name, path, tier) {
    const credit = depthCredit(tier);
    blocks[name + 'Tier'] = tier;
    blocks[name + 'Attribution'] = credit.attribution;
    blocks[name + 'SourceUrl'] = credit.sourceUrl;
    blocks[name + 'Endpoint'] = planPath(tier, path);
  }
  const poolsPath = '/networks/solana/tokens/' + mint + '/pools';
  const poolsLoad = await load(poolsPath, { page: '1' });
  const pools = poolsLoad.body ? parseDepthPools(poolsLoad.body, mint) : null;
  if (pools) note('pools', poolsPath, poolsLoad.tier);
  const listed = pools || [];
  const requested = pool ? listed.find(row => row.pool === pool) : null;
  const chosenRow = listed.find(row => !row.flagged && row.pool === pool) || listed.find(row => row.side === 'base' && !row.flagged) || listed.find(row => !row.flagged) || null;
  const chosen = chosenRow?.pool || null;
  if (chosen) {
    const ohlcvPath = '/networks/solana/pools/' + chosen + '/ohlcv/' + spec.unit;
    const ohlcv = await load(ohlcvPath, { aggregate: spec.aggregate, limit: spec.limit, currency: 'usd', token: mint });
    const list = ohlcv.body?.data?.attributes?.ohlcv_list;
    if (Array.isArray(list)) {
      note('ohlcv', ohlcvPath, ohlcv.tier);
      const candles = parseOhlcv(ohlcv.body, nowSeconds);
      const cutoff = nowSeconds - spec.seconds;
      const kept = candles ? candles.filter(candle => candle.time >= cutoff) : [];
      if (kept.length) blocks.candles = kept;
      else {
        blocks.chartEmpty = true;
        blocks.chartSource = ohlcv.tier === 'geckoterminal' ? 'GeckoTerminal' : 'CoinGecko';
      }
    }
    const tradesPath = '/networks/solana/pools/' + chosen + '/trades';
    const tradesLoad = await load(tradesPath, {});
    const trades = tradesLoad.body ? parseTrades(tradesLoad.body, mint, chosenRow.side) : null;
    if (trades?.length) {
      blocks.trades = trades;
      note('trades', tradesPath, tradesLoad.tier);
    }
  }
  const trendingPath = '/networks/solana/trending_pools';
  const trendingLoad = await load(trendingPath, { page: '1', duration: '1h' });
  const trending = trendingLoad.body ? trendingFlag(trendingLoad.body, mint) : null;
  if (trending !== null) note('trending', trendingPath, trendingLoad.tier);
  if (budgetLimited && !pools && !blocks.candles && !blocks.trades && trending === null) {
    return { kind: 'limited', reason: ANALYST_BUDGET_REASON, retryMinutes: budgetRetry };
  }
  if (!pools && !blocks.candles && !blocks.trades && trending === null) {
    return { kind: 'unavailable', reason: 'Market depth is unavailable.', blocked };
  }
  const credit = depthCredit(blocks.poolsTier || blocks.ohlcvTier || blocks.trendingTier || 'geckoterminal');
  return {
    kind: 'depth', mint, window: windowKey, pool: chosen || null,
    pools: listed, trending,
    ...blocks,
    blocked,
    fetchedAt: new Date(at).toISOString(),
    attribution: credit.attribution,
    sourceUrl: credit.sourceUrl,
  };
}
