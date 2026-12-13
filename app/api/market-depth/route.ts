import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { DEPTH_WINDOWS, fetchMarketDepth } from '@/lib/proof/market-depth.mjs';
import { enforceMarketAnalystDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  const windowKey = url.searchParams.get('window') ?? '24h';
  const pool = url.searchParams.get('pool') ?? '';
  const keys = [...url.searchParams.keys()];
  const poolOk = !keys.includes('pool') || isMintAddress(pool);
  if (!isMintAddress(mint) || !Object.hasOwn(DEPTH_WINDOWS, windowKey) || !poolOk || keys.some(key => !['mint', 'window', 'pool'].includes(key))) {
    return Response.json({ kind: 'invalid' }, { status: 400, headers });
  }
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'market-depth', 8, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'market-depth-day', ipDailyLimits['market-depth-day'], Date.now(), 86_400_000, env);
    const cacheKey = 'market-depth:v1:' + mint + ':' + windowKey + ':' + (pool || '');
    const saved = await store.getState(cacheKey).catch(() => null);
    const savedAt = Date.parse(saved?.fetchedAt || '');
    if (saved?.kind === 'depth' && saved.mint === mint && saved.window === windowKey && Number.isFinite(savedAt) && Date.now() - savedAt < 300_000) {
      return Response.json(saved, { headers });
    }
    const result = await fetchMarketDepth(mint, pool || undefined, windowKey as '1h' | '24h' | '7d' | '30d', {
      pro: env.POT_COINGECKO_PRO_KEY, demo: env.POT_COINGECKO_DEMO_KEY,
    }, fetch, Date.now, () => enforceMarketAnalystDailyRate(store));
    if (result.kind === 'limited' && saved?.kind === 'depth' && saved.mint === mint && saved.window === windowKey) {
      return Response.json({ ...saved, stale: true }, { headers });
    }
    if (result.kind === 'depth') await store.putState(cacheKey, result).catch(() => {});
    const limited = result.kind === 'limited';
    const retryMinutes = result.retryMinutes || 1;
    return Response.json(result, {
      status: limited ? 429 : result.kind === 'unavailable' ? 503 : 200,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  } catch (error) {
    const limited = (error as { status?: number }).status === 429;
    const retryMinutes = (error as { retryMinutes?: number }).retryMinutes || 1;
    return Response.json(limited ? { kind: 'limited', retryMinutes } : { kind: 'unavailable', reason: 'Market depth is unavailable.' }, {
      status: limited ? 429 : 503,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  }
}
