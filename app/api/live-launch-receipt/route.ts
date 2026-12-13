import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';
import { createLaunchReceiptCache, nativeMintReceipt } from '@/lib/proof/live-launch-receipt.mjs';
import { getPublicLaunchReceipt } from '@/lib/proof/public-launch-read.mjs';
import { enforceLaunchReceiptDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const lookup = createLaunchReceiptCache();
const reply = (kind: string, status: number, retryMinutes?: number) => Response.json(
  kind === 'limited' ? { kind, retryMinutes: retryMinutes || 1 } : { kind },
  { status, headers: status === 429 ? { ...headers, 'Retry-After': String((retryMinutes || 1) * 60) } : headers },
);

export async function GET(request: Request) {
  if (!isPublicAlpha(env)) return reply('unavailable', 404);
  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  if (Array.from(url.searchParams).length !== 1 || !isMintAddress(mint)) return reply('invalid', 400);
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'live-launch-receipt', 20, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'live-launch-receipt-day', ipDailyLimits['live-launch-receipt-day'], Date.now(), 86_400_000, env);
    const native = nativeMintReceipt(mint);
    if (native) return Response.json(native, { status: 200, headers });
    const result = await lookup(mint, () => getPublicLaunchReceipt(store,mint,env.POT_RPC_URL,
      () => enforceLaunchReceiptDailyRate(store)));
    return Response.json(result,{status:result.kind==='unavailable' ? 503 : result.kind==='busy' ? 429 : 200,headers});
  } catch (error) {
    const limited = (error as {status?:number})?.status === 429;
    return reply(limited ? 'limited' : 'unavailable', limited ? 429 : 503, (error as {retryMinutes?:number})?.retryMinutes);
  }
}
