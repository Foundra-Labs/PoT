import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { enforceTrendingExampleDailyRate, enforceProofSpotlightHourlyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';
import { loadTrendingExample, readTrendingExample } from '@/lib/proof/trending-example.mjs';

import { launchReceiptKey } from '@/lib/proof/launch-funding.mjs';
import { attachVerifiedExample, getPublicLaunchReceipt } from '@/lib/proof/public-launch-read.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
let active: ReturnType<typeof loadTrendingExample> | null = null;

export async function GET(request: Request) {
  if (!isPublicAlpha(env) || new URL(request.url).search) {
    return Response.json({ kind: 'unavailable' }, { status: 404, headers });
  }
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'trending-example', 12, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'trending-example-day', ipDailyLimits['trending-example-day'], Date.now(), 86_400_000, env);
    if (!active) {
      const store = getStore();
      active = loadTrendingExample(store, () => enforceTrendingExampleDailyRate(store),
        async () => {
          const snapshot = await readTrendingExample({ proKey: env.POT_COINGECKO_PRO_KEY });
          return attachVerifiedExample(snapshot, (mint: string) => store.getState(launchReceiptKey(mint)),
            (mint: string) => getPublicLaunchReceipt(store,mint,env.POT_RPC_URL,
              () => enforceProofSpotlightHourlyRate(store),2800));
        }).finally(() => { active = null; });
    }
    const result = await active;
    return Response.json(result, { status: result.kind === 'unavailable' || result.kind === 'busy' ? 503 : 200, headers });
  } catch (error) {
    const limited = (error as { status?: number; retryMinutes?: number })?.status === 429;
    const retryMinutes = (error as { retryMinutes?: number })?.retryMinutes || 1;
    return Response.json(limited ? { kind: 'limited', retryMinutes } : { kind: 'unavailable' }, {
      status: limited ? 429 : 503, headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers,
    });
  }
}
