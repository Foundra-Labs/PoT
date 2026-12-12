import { env } from 'cloudflare:workers';
import { accountMe } from '@/lib/proof/account-me.mjs';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export async function GET(request: Request) {
  const me = await accountMe(request, env);
  if (!me.signedIn) return Response.json({ signedIn: false }, { status: 401, headers });
  return Response.json(me, { headers });
}
