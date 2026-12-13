import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { isPublicAlpha, validLaunchFundingQuery } from '@/lib/proof/public-alpha.mjs';
import { enforceLaunchFundingDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { buildLaunchFunding, findLaunchBuyer, fundingRowLimit, fundingWindowSeconds, launchReceiptKey, loadLaunchFunding } from '@/lib/proof/launch-funding.mjs';
import { readRpc } from '@/lib/proof/rpc-transport.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const reply = (kind: string, status: number, retryMinutes?: number) => Response.json(
  kind === 'limited' ? { kind, retryMinutes: retryMinutes || 1 } : { kind },
  { status, headers: status === 429 ? { ...headers, 'Retry-After': String((retryMinutes || 1) * 60) } : headers },
);

export async function GET(request: Request) {
  if (!isPublicAlpha(env)) return reply('unavailable', 404);
  const query = new URL(request.url).searchParams;
  if (!validLaunchFundingQuery(query)) return reply('invalid', 400);
  const mint = query.get('mint')!, wallet = query.get('buyer')!;
  const endpoint = env.POT_RPC_URL;
  if (!endpoint) return reply('unavailable', 503);
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'launch-funding', 3, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'launch-funding-day', ipDailyLimits['launch-funding-day'], Date.now(), 86_400_000, env);
    const buyer = findLaunchBuyer(await store.getState(launchReceiptKey(mint)), mint, wallet);
    if (!buyer) return reply('open-launch', 409);
    const result = await loadLaunchFunding(store, mint, buyer, () => enforceLaunchFundingDailyRate(store), async () => {
      const through = Math.floor(Date.parse(buyer.buy.time) / 1000);
      const records = await readRpc('getTransactionsForAddress', [buyer.wallet, {
        transactionDetails:'full', encoding:'jsonParsed', maxSupportedTransactionVersion:1,
        sortOrder:'desc', commitment:'finalized', limit:fundingRowLimit,
        filters:{status:'succeeded',slot:{lt:buyer.buy.slot},blockTime:{gte:through-fundingWindowSeconds,lte:through}},
      }], { endpoints:[endpoint], signal:AbortSignal.timeout(6500), timeoutMs:6000, maxAttempts:1 });
      return buildLaunchFunding(mint, buyer, records);
    });
    return Response.json(result, { status:result.kind === 'funding' ? 200 : result.kind === 'busy' ? 429 : 503, headers });
  } catch (error) {
    const limited = (error as { status?: number })?.status === 429;
    return reply(limited ? 'limited' : 'unavailable', limited ? 429 : 503, (error as { retryMinutes?: number })?.retryMinutes);
  }
}
