import { env } from 'cloudflare:workers';
import { sameOrigin } from '@/lib/proof/access';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { validVerdictSaveQuery } from '@/lib/proof/public-alpha.mjs';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { saveVerdictSnapshot } from '@/lib/proof/verdict-receipt.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  try { sameOrigin(request); }
  catch { return new Response('Save the receipt from this site.', { status: 403, headers }); }

  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  const snapshot = url.searchParams.get('snapshot') ?? '';
  if (!isMintAddress(mint) || !validVerdictSaveQuery(url.searchParams)) {
    return new Response('Mint and snapshot required.', { status: 400, headers });
  }
  try {
    const store = getStore();
    const now = Date.now();
    await enforceRequestRate(store, request, 'save-verdict', 6, now, 60_000, env);
    await enforceRequestRate(store, request, 'save-verdict-day', 30, now, 86_400_000, env);
    if (!await saveVerdictSnapshot(store, mint, snapshot)) {
      return new Response('The latest receipt changed. Go back and reload it before saving.', { status: 409, headers });
    }
    return new Response(null, { status: 303, headers: { ...headers, Location: '/receipt/' + mint + '?snapshot=' + snapshot } });
  } catch (error) {
    const failure = error as { status?: number; retryMinutes?: number };
    if (failure.status === 429) {
      return new Response('Receipt save limit reached. Try again later.', {
        status: 429, headers: { ...headers, 'Retry-After': String((failure.retryMinutes || 1) * 60) },
      });
    }
    return new Response('Receipt storage is unavailable.', { status: 503, headers });
  }
}
