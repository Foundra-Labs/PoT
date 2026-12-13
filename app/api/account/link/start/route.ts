import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { issueLinkToken } from '@/lib/proof/accounts';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  if (request.headers.get('origin') !== transactionOrigin(env)) {
    return Response.json({ error: 'origin' }, { status: 403, headers });
  }
  const signed = await session(request);
  if (!signed || (signed.kind !== 'x' && signed.kind !== 'wallet') || typeof signed.accountId !== 'string') {
    return Response.json({ error: 'signin' }, { status: 401, headers });
  }
  try { await enforceRequestRate(getStore(), request, 'link-start', 12, Date.now(), 60_000, env); }
  catch (error) { return Response.json({ error: 'rate' }, { status: (error as { status?: number }).status === 429 ? 429 : 503, headers }); }
  const issued = await issueLinkToken(getStore(), signed.accountId);
  return Response.json({ token: issued.token, expires: issued.expires }, { headers });
}

export function GET() {
  return new Response('Not found.', { status: 405, headers: { Allow: 'POST', ...headers } });
}
