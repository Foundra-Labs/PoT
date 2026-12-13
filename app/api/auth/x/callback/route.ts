import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { existingAccountForWallet, linkXAccount, retargetSession } from '@/lib/proof/accounts';
import { enforceRequestRate } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { sha256 } from '@/lib/proof/store.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { issueXSession } from '@/lib/proof/x-sign-in-finish.mjs';
import {
  callbackUrl, clearOauthCookie, confirmCookie, confirmPage, consumeOauthState, couldntLinkPage, exchangeCode,
  loginRedirect, notConfigured, randomVerifier, readOauthCookie, readXUser,
  safeEqual, xCredentials, X_CONFIRM_TTL,
} from '@/lib/proof/x-auth.mjs';

export const dynamic = 'force-dynamic';

async function liveAccountId(request: Request) {
  const signed = await session(request);
  if (!signed) return null;
  if (signed.kind === 'x') return typeof signed.accountId === 'string' ? signed.accountId : null;
  if (!signed.address) return null;
  const account = await existingAccountForWallet(signed.address);
  return account?.id || null;
}

export async function GET(request: Request) {
  const credentials = xCredentials(env);
  if (!credentials) return notConfigured();
  const origin = transactionOrigin(env);
  const fail = (reason: 'denied' | 'state' | 'token' | 'profile' | 'store' | 'conflict' | 'different' | 'purchases') => {
    console.error('x-signin:' + reason);
    return loginRedirect({ error: reason, origin });
  };
  try {
    await enforceRequestRate(getStore(), request, 'x-auth', 30, Date.now(), 60_000, env);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 429) return new Response('Too many sign-in attempts. Wait a minute and try again.', { status: 429, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=UTF-8' } });
    return new Response('Sign-in is unavailable.', { status: 503, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=UTF-8' } });
  }
  const url = new URL(request.url);
  const queryState = url.searchParams.get('state') || '';
  if (!queryState) return fail('state');
  const store = getStore();
  const sealed = await readOauthCookie(request, credentials.secret, origin);
  // A bad, expired, or mismatched cookie is the same as no cookie: confirm, don't fail.
  const cookieTrusted = !('error' in sealed) && !sealed.expired && safeEqual(sealed.state, queryState);
  if (!cookieTrusted) {
    const signed = await session(request);
    if (signed && signed.kind !== 'x' && signed.address) return couldntLinkPage();
  }
  const attempt = await consumeOauthState(store, queryState);
  if ('error' in attempt) return fail('state');
  if (url.searchParams.get('error') === 'access_denied') return fail('denied');
  const code = url.searchParams.get('code') || '';
  if (url.searchParams.get('error') || code.length < 8 || code.length > 512 || /[\s\u0000-\u001f]/.test(code)) return fail('state');

  let accessToken: string | null = null;
  try {
    accessToken = await exchangeCode({
      id: credentials.id, secret: credentials.secret, code, redirectUri: callbackUrl(origin), verifier: attempt.verifier,
    });
    if (!accessToken) return fail('token');
    const user = await readXUser(accessToken);
    accessToken = null;
    if (!user) return fail('profile');
    if (!cookieTrusted) {
      const pendingId = randomVerifier();
      const record = {
        xUserId: user.id, xHandle: user.username, expires: Date.now() + X_CONFIRM_TTL,
        ...(user.avatar ? { avatar: user.avatar } : {}),
      };
      await store.putState('x-pending:' + await sha256(pendingId), record);
      const page = confirmPage(user.username, user.avatar || '');
      page.headers.append('Set-Cookie', confirmCookie(pendingId));
      page.headers.append('Set-Cookie', clearOauthCookie());
      return page;
    }
    const live = await liveAccountId(request);
    if (live && attempt.accountId && live !== attempt.accountId) return fail('state');
    const target = live || attempt.accountId;
    if (target) {
      const linked = await linkXAccount(target, user.id, user.username);
      if (linked.id !== target) await retargetSession(target, linked.id, request);
      return loginRedirect({ linked: true, origin });
    }
    return await issueXSession(request, store, user, origin);
  } catch (error) {
    accessToken = null;
    const codeName = (error as { xError?: string }).xError;
    if (codeName === 'profile' || codeName === 'conflict' || codeName === 'different' || codeName === 'purchases') return fail(codeName);
    return fail('store');
  }
}

export async function POST() {
  if (!xCredentials(env)) return notConfigured();
  return new Response('Not found.', { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
}
