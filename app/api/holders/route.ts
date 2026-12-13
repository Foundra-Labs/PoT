import { env } from 'cloudflare:workers';
import { getStore, settings } from '@/lib/proof/runtime';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { loadHolderMap } from '@/lib/proof/holder-map.mjs';
import { enforceMarketAnalystDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';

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
    await enforceRequestRate(store, request, 'holders', 30, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'holders-day', ipDailyLimits['holders-day'], Date.now(), 86_400_000, env);
    const { rpcUrl } = settings();
    const result = await loadHolderMap(mint, {
      store,
      credentials: { pro: env.POT_COINGECKO_PRO_KEY, demo: env.POT_COINGECKO_DEMO_KEY },
      fetchImpl: fetch,
      reservePro: () => enforceMarketAnalystDailyRate(store),
      read: (method: string, params: unknown[]) => readRpc(method, params, {
        endpoints: mainnetReadEndpoints(method, rpcUrl),
        signal: AbortSignal.timeout(3200), timeoutMs: 3000, maxAttempts: 1,
      }),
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
    return Response.json(limited ? { kind: 'limited', retryMinutes } : { kind: 'unavailable', reason: 'CoinGecko top holders are unavailable.' }, {
      status: limited ? 429 : 503,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  }
}
