import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { loadTokenInfo } from '@/lib/proof/token-info.mjs';
import { enforceMarketAnalystDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  if ([...url.searchParams.keys()].length !== 1 || !isMintAddress(mint)) {
    return Response.json({ kind: 'invalid' }, { status: 400, headers });
  }
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'token-info', 12, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'token-info-day', ipDailyLimits['token-info-day'], Date.now(), 86_400_000, env);
    const result = await loadTokenInfo(mint, {
      store,
      credentials: { pro: env.POT_COINGECKO_PRO_KEY, demo: env.POT_COINGECKO_DEMO_KEY },
      fetchImpl: fetch,
      reservePro: () => enforceMarketAnalystDailyRate(store),
    });
    const limited = result.kind === 'limited';
    const retryMinutes = result.retryMinutes || 1;
    return Response.json(result, {
      status: limited ? 429 : result.kind === 'unavailable' ? 503 : 200,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  } catch (error) {
    const limited = (error as { status?: number }).status === 429;
    const retryMinutes = (error as { retryMinutes?: number }).retryMinutes || 1;
    return Response.json(limited ? { kind: 'limited', retryMinutes } : { kind: 'unavailable', reason: 'CoinGecko token info is unavailable.' }, {
      status: limited ? 429 : 503,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  }
}
