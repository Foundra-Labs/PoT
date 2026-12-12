import { env } from 'cloudflare:workers';
import { buildEvidencePacket, freshStored, storedFactsKey, storedLpKey } from '@/lib/proof/explain-packet.mjs';
import { explainPacket } from '@/lib/proof/grok-explain.mjs';
import { readLaunchArchive } from '@/lib/proof/launch-receipt-archive.mjs';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { validExplainQuery } from '@/lib/proof/public-alpha.mjs';
import { enforceExplainDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';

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
    await enforceRequestRate(store, request, 'explain', 3, now, 60_000, env);
    await enforceRequestRate(store, request, 'explain-day', ipDailyLimits['explain-day'], now, 86_400_000, env);
    const factsRow = freshStored(await store.getState(storedFactsKey(mint)), mint, now);
    const lpRow = freshStored(await store.getState(storedLpKey(mint)), mint, now);
    const receiptId = url.searchParams.get('receipt');
    const archived = receiptId ? await readLaunchArchive(store, receiptId) : null;
    const receipt = archived?.payload?.receipt?.mint === mint ? { ...archived.payload.receipt, id: archived.id } : null;
    const packet = buildEvidencePacket({ facts: factsRow?.facts, lp: lpRow?.lp, receipt });
    if (!packet.facts.length) {
      return Response.json({ source: 'template', sentences: [], unavailable: 'source unavailable', receiptSha: packet.receiptSha }, { headers });
    }
    const explained = await explainPacket(store, packet, env, fetch, () => enforceExplainDailyRate(store, now));
    return Response.json({
      source: explained.source,
      sentences: explained.sentences,
      receiptSha: explained.receiptSha,
      facts: packet.facts.map(fact => ({ id: fact.id, href: fact.href })),
    }, { headers });
  } catch (error) {
    const limited = (error as { status?: number; retryMinutes?: number })?.status === 429;
    const retryMinutes = (error as { retryMinutes?: number })?.retryMinutes || 1;
    return Response.json(
      limited ? { kind: 'limited', retryMinutes } : { source: 'template', sentences: [], unavailable: 'source unavailable' },
      { status: limited ? 429 : 200, headers: limited ? { ...headers, 'Retry-After': String(retryMinutes * 60) } : headers },
    );
  }
}
