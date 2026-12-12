import { env } from 'cloudflare:workers';
import { getStore } from '@/lib/proof/runtime';
import { proofMarkDataUrl } from '@/lib/proof/brand-image.mjs';
import { enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';
import { buildVerdictReceipt, loadStoredReceipt, readVerdictSnapshot, validShareCardQuery, verdictArchiveId, verdictSnapshotId } from '@/lib/proof/verdict-receipt.mjs';
import { renderVerdictCard } from '@/lib/proof/verdict-og.mjs';

export const dynamic = 'force-dynamic';

const rendered = new Map<string, Promise<Uint8Array>>();
const noStore = { 'Cache-Control': 'no-store' };
let pendingRenders = 0;

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  if (!validShareCardQuery(query)) return new Response('Mint required.', { status: 400, headers: noStore });
  const mint = query.get('mint')!;
  const version = query.get('v') ?? '';
  const dated = verdictArchiveId.test(version);
  const edge = (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default;
  const url = new URL('/api/share-card?mint=' + mint + (dated ? '&v=' + version : ''), request.url);
  try {
    const cached = await edge?.match(url).catch(() => undefined);
    if (cached) return cached;
    const store = getStore();
    const now = Date.now();
    await enforceRequestRate(store, request, 'share-card', 6, now, 60_000, env);
    await enforceRequestRate(store, request, 'share-card-day', ipDailyLimits['share-card-day'], now, 86_400_000, env);
    const model = dated ? await readVerdictSnapshot(store, mint, version) : await loadStoredReceipt(store, mint);
    if (!model) return new Response('Receipt not found.', { status: 404, headers: noStore });

    // Every mint without saved evidence shares one neutral preview.
    const id = dated ? version : await verdictSnapshotId(model);
    const key = id ?? 'unavailable';
    let card = rendered.get(key);
    if (!card) {
      if (pendingRenders >= 4) return new Response('Preview busy.', { status: 503, headers: { ...noStore, 'Retry-After': '2' } });
      const picture = id ? model : buildVerdictReceipt({ unavailable: true });
      pendingRenders += 1;
      card = renderVerdictCard(picture, proofMarkDataUrl).catch(error => {
        rendered.delete(key);
        throw error;
      }).finally(() => { pendingRenders -= 1; });
      rendered.set(key, card);
      const oldest = rendered.keys().next().value;
      if (rendered.size > 32 && oldest) rendered.delete(oldest);
    }
    const pixels = new Uint8Array(await card);
    const response = new Response(pixels, {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': dated ? 'public, max-age=31536000, immutable' : id ? 'public, max-age=60, s-maxage=60' : 'public, max-age=15',
        'X-Content-Type-Options': 'nosniff',
      },
    });
    await edge?.put(url, response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const failure = error as { status?: number; retryMinutes?: number };
    if (failure.status === 429) {
      return new Response('Too many requests.', {
        status: 429, headers: { ...noStore, 'Retry-After': String((failure.retryMinutes || 1) * 60) },
      });
    }
    return new Response('Source unavailable.', { status: 503, headers: noStore });
  }
}
