import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { existingAccountForWallet } from '@/lib/proof/accounts';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { sha256 } from '@/lib/proof/store.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import {
  X_MAX_AGE, authorizeUrl, callbackUrl, notConfigured, pkceS256, randomVerifier,
  sealOauthCookie, xCredentials,
} from '@/lib/proof/x-auth.mjs';

export const dynamic = 'force-dynamic';

async function accountIdFor(request: Request) {
  const signed = await session(request);
  if (!signed) return null;
  if (signed.kind === 'x') return typeof signed.accountId === 'string' ? signed.accountId : null;
  if (!signed.address) return null;
  const account = await existingAccountForWallet(signed.address);
  return account?.id || null;
}

function prefetchRequest(request: Request) {
  const purpose = `${request.headers.get('purpose') || ''} ${request.headers.get('sec-purpose') || ''}`.toLowerCase();
  return purpose.includes('prefetch') || request.headers.has('next-router-prefetch') || request.headers.get('x-middleware-prefetch') === '1';
}

export async function GET(request: Request) {
  const credentials = xCredentials(env);
  if (!credentials) return notConfigured();
  if (prefetchRequest(request)) return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  try {
    const store = getStore();
    await enforceRequestRate(store, request, 'x-auth', 30, Date.now(), 60_000, env);
    const state = randomVerifier();
    const verifier = randomVerifier();
    const challenge = await pkceS256(verifier);
    if (!challenge) return new Response('Sign-in is unavailable.', { status: 503, headers: { 'Cache-Control': 'no-store' } });
    const expires = Date.now() + X_MAX_AGE * 1000;
    const accountId = await accountIdFor(request);
    await store.putState('x-oauth:' + await sha256(state), {
      verifier, expires, ...(accountId ? { accountId } : {}),
    });
    const origin = transactionOrigin(env);
    const headers = new Headers({
      Location: authorizeUrl({ clientId: credentials.id, redirectUri: callbackUrl(origin), state, challenge }),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    headers.append('Set-Cookie', await sealOauthCookie(credentials.secret, origin, state, expires));
    return new Response(null, { status: 302, headers });
  } catch (error) {
    const status = (error as { status?: number }).status === 429 ? 429 : 503;
    const message = status === 429 ? 'Too many sign-in attempts. Wait a minute and try again.' : 'Sign-in is unavailable.';
    return new Response(message, { status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=UTF-8' } });
  }
}

export async function POST() {
  if (!xCredentials(env)) return notConfigured();
  return new Response('Not found.', { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
}
