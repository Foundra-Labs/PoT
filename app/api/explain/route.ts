import { env } from 'cloudflare:workers';
import { fillExplainPacket, quietExplainBody } from '@/lib/proof/explain-fill.mjs';
import { explainPacket } from '@/lib/proof/grok-explain.mjs';
import { readLaunchArchive } from '@/lib/proof/launch-receipt-archive.mjs';
import { isMintAddress, quickMintCheck } from '@/lib/proof/mint-quick-check.mjs';
import { fetchMintMarket, readPoolLp } from '@/lib/proof/mint-market-snapshot.mjs';
import { validExplainQuery } from '@/lib/proof/public-alpha.mjs';
import { enforceExplainDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { getStore, settings } from '@/lib/proof/runtime';
import { mainnetReadEndpoints, readRpc } from '@/lib/proof/rpc-transport.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  if (!isMintAddress(mint) || !validExplainQuery(url.searchParams)) {
    return Response.json({ source: 'template', sentences: [], unavailable: 'source unavailable' }, { status: 400, headers });
  }
  try {
    const store = getStore();
    const now = Date.now();
    await enforceRequestRate(store, request, 'explain', 20, now, 60_000, env);
    await enforceRequestRate(store, request, 'explain-day', ipDailyLimits['explain-day'], now, 86_400_000, env);
    const { rpcUrl } = settings();
    const readChain = (method: string, params: unknown[]) => readRpc(method, params, {
      endpoints: mainnetReadEndpoints(method, rpcUrl),
      signal: AbortSignal.timeout(4000), timeoutMs: 3000, maxAttempts: 1,
    });
    const receiptId = url.searchParams.get('receipt');
    const archived = receiptId ? await readLaunchArchive(store, receiptId) : null;
    const receipt = archived?.payload?.receipt?.mint === mint ? { ...archived.payload.receipt, id: archived.id } : null;
    const packet = await fillExplainPacket(store, mint, now, {
      facts: async () => {
        const checked = await quickMintCheck(mint, readChain, Date.now, { includeHolders: false });
        return checked.kind === 'checked' ? checked.facts : [];
      },
      lp: async () => {
        const snapshot = await fetchMintMarket(mint, fetch, Date.now, { proKey: env.POT_COINGECKO_PRO_KEY });
        if (!snapshot || snapshot.kind !== 'market' || typeof snapshot.pool !== 'string') return null;
        return readPoolLp(snapshot.pool, readChain, mint);
      },
    }, receipt);
    if (!packet.facts.length) {
      const quiet = quietExplainBody(packet, null, null);
      return Response.json(quiet.body, { status: quiet.status, headers });
    }
    const explained = await explainPacket(store, packet, env, fetch, () => enforceExplainDailyRate(store, now));
    const body = quietExplainBody(packet, explained, null);
    return Response.json(body.body, { status: body.status, headers });
  } catch (error) {
    const quiet = quietExplainBody(null, null, error as { status?: number; retryMinutes?: number });
    return Response.json(quiet.body, {
      status: quiet.status,
      headers: quiet.status === 429 ? { ...headers, 'Retry-After': String((quiet.body as { retryMinutes?: number }).retryMinutes || 1) } : headers,
    });
  }
}
