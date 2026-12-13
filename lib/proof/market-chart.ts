import { tokenImageAddress, type TokenNetwork } from './token-metadata';

export const chartWindows = {
  '1H': { unit: 'minute', aggregate: 1, bars: 60, seconds: 3600 },
  '6H': { unit: 'minute', aggregate: 5, bars: 72, seconds: 6 * 3600 },
  '24H': { unit: 'hour', aggregate: 1, bars: 24, seconds: 24 * 3600 },
} as const;
export type ChartWindow = keyof typeof chartWindows;
export type MarketChartTarget = { network: TokenNetwork; pool?: string; mint?: string; name: string; icon?: string; restrictBuying?: boolean };
export type TokenMarketLookup = {
  network: TokenNetwork; mint: string; pool: string | null; checkedAt: number;
  name?: string; symbol?: string; icon?: string; liquidityUsd: number | null; volume1hUsd: number | null;
  source?: 'DEX Screener' | 'GeckoTerminal'; sourceUrl?: string;
  reason?: 'no-active-pool' | 'source-unavailable'; partial: boolean;
};
export type ChartCandle = { time: number; open: number; high: number; low: number; close: number; volume: number };
type PoolToken = { address?: string; name?: string; symbol?: string };
export type ChartSnapshot = {
  bars: ChartCandle[]; last?: ChartCandle; pair?: string; token?: PoolToken; checkedAt: number;
};

export function marketPoolAddress(network: TokenNetwork, value: unknown) {
  if ((network === 'bsc' || network === 'robinhood') && typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  return tokenImageAddress(network, value);
}

/** Only a local workspace may be a chart return target. */
export function chartReturnHref(value: unknown) {
  if (typeof value !== 'string' || value.length > 1800 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/.test(value)) return undefined;
  try {
    const url = new URL(value, 'https://workspace.invalid');
    if (url.origin !== 'https://workspace.invalid' || url.pathname !== '/' || url.searchParams.get('view') === 'chart') return undefined;
    return url.pathname + url.search + url.hash;
  } catch { return undefined; }
}

export function chartHref(target: MarketChartTarget, returnTo?: string) {
  const pool = marketPoolAddress(target.network, target.pool);
  const mint = tokenImageAddress(target.network, target.mint);
  if ((!pool && !mint) || (target.pool && !pool) || (target.mint && !mint)) return undefined;
  const query = new URLSearchParams({ view: 'chart', network: target.network });
  if (pool) query.set('pool', pool);
  if (mint) query.set('mint', mint);
  if (target.name.trim()) query.set('name', target.name.trim().slice(0, 100));
  if (target.restrictBuying) query.set('risk', 'review');
  const back = chartReturnHref(returnTo);
  if (back) query.set('returnTo', back);
  return '/?' + query;
}

export function chartEmbedUrl(target: MarketChartTarget) {
  const pool = marketPoolAddress(target.network, target.pool);
  if (!pool) return undefined;
  const query = new URLSearchParams({
    embed: '1', info: '0', swaps: '0', light_chart: '0',
    chart_type: 'price', resolution: '1', bg_color: '101b16',
  });
  return 'https://www.geckoterminal.com/' + target.network + '/pools/' + pool + '?' + query;
}

export function chartTargetFromSearch(search: string): MarketChartTarget | null {
  const query = new URLSearchParams(search);
  const network = query.get('network');
  if (network !== 'solana' && network !== 'bsc' && network !== 'robinhood') return null;
  const pool = marketPoolAddress(network, query.get('pool'));
  const mint = tokenImageAddress(network, query.get('mint'));
  if ((!pool && !mint) || (query.has('pool') && !pool) || (query.has('mint') && !mint)) return null;
  return { network, ...(pool ? { pool } : {}), mint, name: query.get('name')?.trim().slice(0, 100) || (mint ? mint : 'Pool chart'),
    ...(query.get('risk') === 'review' ? { restrictBuying: true } : {}) };
}

/** Resolve one explicitly opened token. Nothing is prefetched for result rows. */
export async function loadTokenMarket(target: MarketChartTarget, signal: AbortSignal): Promise<TokenMarketLookup> {
  const mint = tokenImageAddress(target.network, target.mint);
  if (!mint) throw new Error('Choose a valid token contract.');
  const query = new URLSearchParams({ network: target.network, mint });
  const response = await fetch('/api/token-market?' + query, { cache: 'no-store', credentials: 'same-origin',
    headers: { accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  const data = await response.json() as TokenMarketLookup & { error?: string };
  if (!response.ok) throw new Error(data.error || 'Token market lookup is unavailable.');
  if (data.network !== target.network || tokenImageAddress(target.network, data.mint) !== mint ||
    !Number.isFinite(data.checkedAt) || data.checkedAt <= 0 || data.checkedAt > Date.now() + 30000 || Date.now() - data.checkedAt > 120000 ||
    (data.pool === null ? !['no-active-pool', 'source-unavailable'].includes(data.reason || '') :
      !marketPoolAddress(target.network, data.pool) || typeof data.liquidityUsd !== 'number' || !Number.isFinite(data.liquidityUsd) || data.liquidityUsd <= 0 ||
      typeof data.volume1hUsd !== 'number' || !Number.isFinite(data.volume1hUsd) || data.volume1hUsd <= 0)) {
    throw new Error('The market response could not be verified for this exact token.');
  }
  return data;
}

export function parsePoolChart(value: unknown, target: MarketChartTarget, range: ChartWindow, now = Date.now()): ChartSnapshot {
  const data = value as { data?: { attributes?: { ohlcv_list?: unknown } }; meta?: { base?: PoolToken; quote?: PoolToken } } | null;
  const source = data?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(source)) throw new Error('Pool prices unavailable.');

  const base = data?.meta?.base;
  const quote = data?.meta?.quote;
  const mint = tokenImageAddress(target.network, target.mint);
  const sameMint = (token?: PoolToken) => tokenImageAddress(target.network, token?.address) === mint;
  const token = mint ? (sameMint(base) ? base : sameMint(quote) ? quote : undefined) : base;
  if (mint && !token) throw new Error('The chart source did not identify the requested token or returned a different token.');

  const rows = new Map<number, ChartCandle>();
  for (const row of source) {
    if (!Array.isArray(row) || row.length !== 6 || !row.every(item => typeof item === 'number' && Number.isFinite(item))) continue;
    const [time, open, high, low, close, volume] = row;
    if (!Number.isInteger(time) || time <= 0 || time > now / 1000 + 10 || low <= 0 ||
        high < Math.max(open, close) || low > Math.min(open, close) || volume < 0) continue;
    rows.set(time, { time, open, high, low, close, volume });
  }

  const ordered = [...rows.values()].sort((a, b) => a.time - b.time);
  const cutoff = now / 1000 - chartWindows[range].seconds;
  const pair = [base?.symbol, quote?.symbol].flatMap(symbol =>
    typeof symbol === 'string' && symbol.trim() ? [symbol.trim().slice(0, 24)] : []).join(' / ');
  return { bars: ordered.filter(bar => bar.time >= cutoff), last: ordered.at(-1), pair: pair || undefined, token, checkedAt: now };
}

export async function loadPoolChart(target: MarketChartTarget, range: ChartWindow, signal: AbortSignal) {
  const pool = marketPoolAddress(target.network, target.pool);
  const mint = tokenImageAddress(target.network, target.mint);
  if (!pool || (target.mint && !mint)) throw new Error('Choose an indexed trading pair.');
  const query = new URLSearchParams({ network: target.network, pool, range });
  if (mint) query.set('mint', mint);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 12_000);
  try {
    const response = await fetch('/api/chart?' + query, {
      credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal,
    });
    const data = await response.json() as ChartSnapshot & { error?: string };
    if (!response.ok) throw new Error(data.error || 'Pool prices unavailable.');
    if (!Array.isArray(data.bars) || typeof data.checkedAt !== 'number') throw new Error('Pool prices unavailable.');
    return data;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}
