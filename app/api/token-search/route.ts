import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { fetchTokenSearch, searchIsCacheable, validSearchQuery } from '@/lib/proof/token-search.mjs';
import { enforceMarketAnalystDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = url.searchParams.get('q') ?? '';
  if ([...url.searchParams.keys()].length !== 1 || !validSearchQuery(query)) {
    return Response.json({ kind: 'invalid' }, { status: 400, headers });
  }
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'token-search', 10, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'token-search-day', ipDailyLimits['token-search-day'], Date.now(), 86_400_000, env);
    const cacheKey = 'token-search:v1:' + query.toLowerCase();
    const saved = await store.getState(cacheKey).catch(() => null);
    const savedAt = Date.parse(saved?.fetchedAt || '');
    if (saved?.kind === 'matches' && saved.query?.toLowerCase() === query.toLowerCase() && Number.isFinite(savedAt) && Date.now() - savedAt < 300_000) {
      return Response.json(saved, { headers });
    }
    const result = await fetchTokenSearch(query, { pro: env.POT_COINGECKO_PRO_KEY, demo: env.POT_COINGECKO_DEMO_KEY }, fetch, Date.now, () => enforceMarketAnalystDailyRate(store));
    if (searchIsCacheable(result)) await store.putState(cacheKey, result).catch(() => {});
    return Response.json(result, { status: result.kind === 'unavailable' ? 503 : 200, headers });
  } catch (error) {
    const limited = (error as { status?: number }).status === 429;
    const retryMinutes = (error as { retryMinutes?: number }).retryMinutes || 1;
    return Response.json(limited ? { kind: 'limited', retryMinutes } : { kind: 'unavailable', reason: 'Search source unavailable.' }, {
      status: limited ? 429 : 503,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  }
}
