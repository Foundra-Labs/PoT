import { env } from 'cloudflare:workers';
import { revokeSession, sameOrigin, sessionCookie } from '@/lib/proof/access';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { htmlNotFound } from '@/lib/proof/x-auth.mjs';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try { sameOrigin(request); }
  catch { return htmlNotFound(); }
  try { await revokeSession(request); } catch { /* Still clear the cookie. */ }
  const headers = new Headers({
    Location: transactionOrigin(env) + '/',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  headers.append('Set-Cookie', sessionCookie('', 0, 'Lax'));
  return new Response(null, { status: 303, headers });
}

export function GET() {
  return htmlNotFound();
}
