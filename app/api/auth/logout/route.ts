import { env } from 'cloudflare:workers';
import { revokeSession, sessionCookie } from '@/lib/proof/access';
import { readJsonBody } from '@/lib/proof/request-security.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  if (request.headers.get('origin') !== transactionOrigin(env)) {
    return Response.json({ error: 'origin' }, { status: 403, headers });
  }
  try { await readJsonBody(request, 2048); }
  catch (error) {
    const status = (error as { status?: number }).status || 400;
    return Response.json({ error: 'rejected' }, { status, headers });
  }
  try { await revokeSession(request); } catch { /* Still clear the cookie. */ }
  return Response.json({ ok: true }, { headers: { ...headers, 'Set-Cookie': sessionCookie('', 0, 'Lax') } });
}

export function GET() {
  return new Response('Not found.', { status: 405, headers: { Allow: 'POST', ...headers } });
}
