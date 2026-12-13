import { chartTargetFromSearch, chartWindows, type ChartWindow } from '@/lib/proof/market-chart';
import { fetchPoolChart } from '@/lib/proof/market-chart-live';
import { ProviderRateLimitError } from '@/lib/proof/gecko-transport.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const search = new URL(request.url).search;
  const target = chartTargetFromSearch(search);
  const range = new URLSearchParams(search).get('range') ?? '1H';
  if (!target?.pool || !Object.hasOwn(chartWindows, range)) {
    return Response.json({ error: 'Choose a valid network, token and trading pair.' }, { status: 400, headers });
  }
  try {
    return Response.json(await fetchPoolChart(target, range as ChartWindow), { headers });
  } catch (error) {
    if (error instanceof ProviderRateLimitError) return Response.json({ error: error.message }, {
      status: 429, headers: { ...headers, 'Retry-After': String(error.retryAfterSeconds) },
    });
    console.warn('Pool chart lookup failed', target.network, target.pool,
      error instanceof Error ? error.message : 'Unexpected price response');
    return Response.json({ error: 'The price feed is temporarily unavailable. Refresh or open the provider chart below.' },
      { status: 503, headers });
  }
}
