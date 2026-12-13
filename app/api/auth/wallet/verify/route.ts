import { env } from 'cloudflare:workers';
import { revokeSession, session, sessionCookie } from '@/lib/proof/access';
import { accountForWallet, consumeLinkToken, linkAccountWallet, retargetSession } from '@/lib/proof/accounts';
import { enforceAuthRate, readJsonBody } from '@/lib/proof/request-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { consumeWalletChallenge, newSessionToken } from '@/lib/proof/siws.mjs';
import { sha256 } from '@/lib/proof/store.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
const blocked = new Set(['action', 'explore', 'message']);

function fail(error: { status?: number; code?: string }) {
  return Response.json({ error: error.code || 'rejected' }, { status: error.status || 400, headers });
}

export async function POST(request: Request) {
  const origin = transactionOrigin(env);
  if (request.headers.get('origin') !== origin) return fail({ status: 403, code: 'origin' });
  try {
    const body = await readJsonBody(request, 2048);
    if (Object.keys(body).some(key => blocked.has(key))) return fail({ code: 'rejected' });
    const store = getStore();
    await enforceAuthRate(store, request, 'verify', Date.now(), env);
    const proof = await consumeWalletChallenge(store, {
      address: body.address, nonce: body.nonce, signature: body.signature,
      signedMessage: body.signedMessage, purpose: body.purpose, origin,
    });
    const link = typeof body.link === 'string' ? body.link : '';
    const current = await session(request);
    let accountId = '';
    let keepSession = false;
    if (link) {
      if (proof.purpose !== 'link' || proof.linkHash !== await sha256(link)) return fail({ code: 'token' });
      accountId = await consumeLinkToken(store, link, typeof proof.accountId === 'string' ? proof.accountId : '');
      const linked = await linkAccountWallet(accountId, proof.address);
      if (linked.id !== accountId) await retargetSession(accountId, linked.id, request);
      accountId = linked.id;
      keepSession = current?.kind === 'x' && (current.accountId === accountId || current.accountId === proof.accountId);
    } else if (proof.purpose === 'link') {
      if (!current?.accountId || proof.accountId !== current.accountId) return fail({ code: 'token' });
      const linked = await linkAccountWallet(current.accountId, proof.address);
      if (linked.id !== current.accountId) await retargetSession(current.accountId, linked.id, request);
      accountId = linked.id;
      keepSession = true;
    } else if (proof.purpose === 'signin' && current?.accountId) {
      return Response.json({
        error: 'link_required',
        message: 'Confirm linking this wallet to the signed-in account before it can be added.',
      }, { status: 409, headers });
    } else if (proof.purpose !== 'signin') return fail({ code: 'purpose' });
    else accountId = (await accountForWallet(proof.address)).id;
    if (keepSession) {
      return Response.json({ ok: true, address: proof.address, linked: true }, { headers });
    }
    const token = newSessionToken();
    const verifiedAt = Date.now();
    const signIn = {
      kind: 'wallet', address: proof.address, accountId, origin, verifiedAt, expires: verifiedAt + 86_400_000,
    };
    await revokeSession(request);
    await store.db.batch([
      store.db.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)')
        .bind('session:' + await sha256(token), JSON.stringify(signIn), new Date(verifiedAt).toISOString()),
    ]);
    return Response.json({ ok: true, address: proof.address }, {
      headers: { ...headers, 'Set-Cookie': sessionCookie(token, 86400, 'Lax') },
    });
  } catch (error) {
    const caught = error as { status?: number; code?: string };
    if (caught.status === 429 && !caught.code) return fail({ status: 429, code: 'rate' });
    return fail(caught);
  }
}

export function GET() {
  return new Response('Not found.', { status: 405, headers: { Allow: 'POST', ...headers } });
}
