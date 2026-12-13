import { chartWindows, parsePoolChart, type ChartSnapshot, type ChartWindow, type MarketChartTarget } from './market-chart';
import { fetchPublicMarket, ProviderRateLimitError, retainMarketTask, retryAfterSeconds } from './gecko-transport.mjs';

export function createPoolChartLoader(get: typeof fetch = fetchPublicMarket, clock: () => number = Date.now) {
 const completed = new Map<string, { expires: number; snapshot: ChartSnapshot }>();
 const pending = new Map<string, Promise<ChartSnapshot>>();
 return async (target: MarketChartTarget, range: ChartWindow): Promise<ChartSnapshot> => {
  const key = [target.network, target.pool, target.mint ?? '', range].join(':');
  const saved = completed.get(key);
  if (saved && saved.expires > clock()) return saved.snapshot;
  const running = pending.get(key);
  if (running) return running;
  const task = (async () => {
  const { unit, aggregate, bars } = chartWindows[range];
  const query = new URLSearchParams({
    aggregate: String(aggregate), limit: String(bars + 1), currency: 'usd',
    token: target.mint ?? 'base', include_empty_intervals: 'false',
  });
  const response = await get('https://api.geckoterminal.com/api/v2/networks/' + target.network +
    '/pools/' + target.pool + '/ohlcv/' + unit + '?' + query, {
    headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000), redirect: 'manual',
  });
  if (response.status === 429) throw new ProviderRateLimitError(retryAfterSeconds(response.headers.get('Retry-After'), clock()));
  if (!response.ok) throw new Error('The price feed returned HTTP ' + response.status + '.');
  const snapshot = parsePoolChart(await response.json(), target, range, clock());
  completed.delete(key);
  // The public provider caches these endpoints for one minute. Preserve the original checkedAt.
  completed.set(key, { expires: clock() + 60_000, snapshot });
  if (completed.size > 100) completed.delete(completed.keys().next().value!);
  return snapshot;
  })().finally(() => pending.delete(key));
  pending.set(key, task);
  retainMarketTask(task);
  return task;
 };
}
export const fetchPoolChart = createPoolChartLoader();
