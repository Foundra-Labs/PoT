import { env } from 'cloudflare:workers';
import { session } from '@/lib/proof/access';
import { accountFromSession, readLinkToken, tokenWalletHasPurchases, WALLET_HAS_PURCHASES } from '@/lib/proof/accounts';
import { enforceAuthRate, readJsonBody } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { capWalletChallenge, issueWalletChallenge } from '@/lib/proof/siws.mjs';
import { sha256 } from '@/lib/proof/store.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import { walletAddress } from '@/lib/proof/wallet.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
const blocked = new Set(['action', 'explore', 'signature', 'signedMessage']);

function fail(error: { status?: number; code?: string }) {
  return Response.json({ error: error.code || 'rejected' }, { status: error.status || 400, headers });
}

export async function POST(request: Request) {
  const origin = transactionOrigin(env);
  if (request.headers.get('origin') !== origin) return fail({ status: 403, code: 'origin' });
  try {
    const body = await readJsonBody(request, 2048);
    if (Object.keys(body).some(key => blocked.has(key))) return fail({ code: 'rejected' });
    const address = walletAddress(body.address);
    const link = typeof body.link === 'string' ? body.link : '';
    const purpose = link ? 'link' : body.purpose === undefined ? 'signin' : body.purpose;
    if (purpose !== 'signin' && purpose !== 'link') return fail({ code: 'purpose' });
    const store = getStore();
    await enforceAuthRate(store, request, 'challenge', Date.now(), env);
    await capWalletChallenge(store, env, address);
    let accountId = '';
    let handle = '';
    let linkHash = '';
    if (link) {
      const found = await readLinkToken(store, link);
      if ('error' in found) return fail({ code: found.error });
      const signed = await session(request);
      if (signed?.accountId && signed.accountId !== found.accountId) return fail({ code: 'account' });
      const profile = await store.getState('account:profile:' + found.accountId) as { xHandle?: string } | null;
      handle = typeof profile?.xHandle === 'string' ? profile.xHandle : '';
      if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return fail({ code: 'profile' });
      if (await tokenWalletHasPurchases(store, found.accountId, address)) {
        return Response.json({ error: 'wallet-has-purchases', message: WALLET_HAS_PURCHASES }, { status: 400, headers });
      }
      accountId = found.accountId;
      linkHash = await sha256(link);
    } else if (purpose === 'link') {
      const account = await accountFromSession(await session(request));
      if (!account?.id) return fail({ status: 401, code: 'purpose' });
      if (await tokenWalletHasPurchases(store, account.id, address)) {
        return Response.json({ error: 'wallet-has-purchases', message: WALLET_HAS_PURCHASES }, { status: 400, headers });
      }
      accountId = account.id;
      handle = account.xHandle || '';
    }
    const issued = await issueWalletChallenge(store, { address, purpose, accountId, handle, linkHash, origin });
    return Response.json({ nonce: issued.nonce, message: issued.message, input: issued.input }, { headers });
  } catch (error) {
    const caught = error as { status?: number; code?: string };
    if (caught.status === 429 && !caught.code) return fail({ status: 429, code: 'rate' });
    return fail(caught);
  }
}

export function GET() {
  return new Response('Not found.', { status: 405, headers: { Allow: 'POST', ...headers } });
}
