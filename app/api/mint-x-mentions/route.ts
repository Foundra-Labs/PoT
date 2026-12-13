import { env } from 'cloudflare:workers';
import { sameOrigin } from '@/lib/proof/access';
import { getStore } from '@/lib/proof/runtime';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { readMintXMentions, createMintXMentionCache, publicMentionResult } from '@/lib/proof/mint-x-mentions.mjs';
import { enforceMintXDailyRate, enforceRequestRate, ipDailyLimits } from '@/lib/proof/request-security.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const cache = createMintXMentionCache();

export async function GET(request: Request) {
  return mentions(request, false);
}

export async function POST(request: Request) {
  try { sameOrigin(request); }
  catch { return Response.json({ kind: 'forbidden' }, { status: 403, headers }); }
  return mentions(request, true);
}

async function mentions(request: Request, search: boolean) {
  const url = new URL(request.url);
  const mint = url.searchParams.get('mint') ?? '';
  if (Array.from(url.searchParams).length !== 1 || !isMintAddress(mint)) {
    return Response.json({ kind: 'invalid' }, { status: 400, headers });
  }
  const token = env.POT_X_BEARER_TOKEN;
  if (!token) return Response.json({ kind: 'unavailable', line: 'X source unavailable' }, { status: 200, headers });
  if (!search) return Response.json(await cache(mint) ?? { kind: 'unrequested' }, { headers });
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'mint-x-mentions', 3, Date.now(), 60_000, env);
    await enforceRequestRate(store, request, 'mint-x-mentions-day', ipDailyLimits['mint-x-mentions-day'], Date.now(), 86_400_000, env);
    const result = await cache(mint, () => readMintXMentions(mint, {
      token, reserve: () => enforceMintXDailyRate(store),
    }));
    const reply = publicMentionResult(result, null);
    return Response.json(reply.body, { status: reply.status, headers });
  } catch (error) {
    const reply = publicMentionResult(null, error);
    return Response.json(reply.body, { status: reply.status, headers: reply.status === 429 ? { ...headers, 'Retry-After': String((reply.body.retryMinutes || 1) * 60) } : headers });
  }
}
