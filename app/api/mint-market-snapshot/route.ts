import { env } from 'cloudflare:workers';
import { getStore, settings } from '@/lib/proof/runtime';
import { validMintMarketQuery } from '@/lib/proof/public-alpha.mjs';
import { createMintMarketCache, fetchMintMarket, readPoolLp, storedMarketSummary } from '@/lib/proof/mint-market-snapshot.mjs';
import { finishMintMarket } from '@/lib/proof/token-headline.mjs';
import { storedLpKey } from '@/lib/proof/explain-packet.mjs';
import { enforceMarketSnapshotDailyRate, enforceMarketAnalystDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const marketCache = createMintMarketCache();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  const pool = url.searchParams.get('pool') ?? undefined;
  if (!validMintMarketQuery(url.searchParams)) {
    return Response.json({ kind: 'invalid' }, { status: 400, headers });
  }
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'mint-market-snapshot', 6, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'mint-market-snapshot-day', ipDailyLimits['mint-market-snapshot-day'], Date.now(), 86_400_000, env);
    const result = await marketCache(pool ? mint + ':' + pool : mint, async () => {
      await enforceMarketSnapshotDailyRate(store);
      const snapshot = await fetchMintMarket(mint, fetch, Date.now, {
        pool, proKey: env.POT_COINGECKO_PRO_KEY,
        reservePro: () => enforceMarketAnalystDailyRate(store),
      });
      const { rpcUrl } = settings();
      const read = (timeoutMs: number) => (method: string, params: unknown[]) => readRpc(method, params, {
        endpoints: mainnetReadEndpoints(method, rpcUrl),
        signal: AbortSignal.timeout(timeoutMs + 300), timeoutMs, maxAttempts: 1,
      });
      if (!('pool' in snapshot) || snapshot.kind !== 'market') return finishMintMarket(snapshot, read(1500));
      const [finished, lp] = await Promise.all([
        finishMintMarket(snapshot, read(1500)),
        readPoolLp(snapshot.pool, read(1000)),
      ]);
      return { ...finished, lp };
    });
    const lp = result.kind === 'market' && result.lp && typeof result.lp === 'object'
      ? result.lp as { status?: unknown; reason?: unknown; href?: unknown; slot?: unknown; unavailable?: unknown }
      : null;
    const market = storedMarketSummary(result);
    if (lp || market) {
      try {
        await store.putState(storedLpKey(mint), {
          mint, checkedAt: result.checkedAt || new Date().toISOString(),
          ...(lp ? { lp: { status: lp.status, reason: lp.reason, href: lp.href, slot: lp.slot, unavailable: lp.unavailable } } : {}),
          ...(market ? { market } : {}),
        });
      } catch { /* Market data still returns. Claim comparison uses the live response. */ }
    }
    return Response.json(result, { status: result.kind === 'unavailable' ? 503 : 200, headers });
  } catch (error) {
    const limited = (error as { status?: number; retryMinutes?: number })?.status === 429;
    const retryMinutes = (error as { retryMinutes?: number })?.retryMinutes || 1;
    return Response.json(limited ? { kind: 'limited', retryMinutes } : { kind: 'unavailable' }, {
      status: limited ? 429 : 503,
      headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  }
}
