import { readJsonBody } from '../../../lib/proof/request-security.mjs';
import { env } from 'cloudflare:workers';
import { sameOrigin, session } from '@/lib/proof/access';
import { chainBillingState, paidScanCredits } from '../../../lib/proof/chain-billing.mjs';
import { accountFromSession, saveAccountName, walletActor } from '@/lib/proof/accounts';
import { isOperatorWallet } from '@/lib/proof/account-security.mjs';
import { getStore } from '@/lib/proof/runtime';
import { xCredentials } from '../../../lib/proof/x-auth.mjs';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.get('summary') === '1') {
      const signed = await session(request);
      const summary = { signedIn: Boolean(signed), address: signed?.kind === 'x' ? null : (signed?.address || null),
        admin: Boolean(signed && signed.kind !== 'x' && isOperatorWallet(signed.address, env)) };
      if (params.get('credits') !== '1') return Response.json(summary, { headers });
      let paidCredits: number | null = null;
      if (signed) {
        try {
          const store = getStore(), account = await accountFromSession(signed);
          if (!account) return Response.json({ ...summary, paidCredits }, { headers });
          const { state } = await chainBillingState(store, account.id, new Date().toISOString().slice(0, 10));
          paidCredits = await paidScanCredits(store, account.id, state.spent);
        } catch { /* An unavailable balance must not look like zero or hide admin navigation. */ }
      }
      const entitlement=params.get('work')==='1'?(await import('@/lib/proof/scanner-entitlements')).workspaceEntitlement(request,signed):null;
      const access=entitlement?await entitlement:null;
      return Response.json({ ...summary, paidCredits, ...(access?{tools:access.tools,charts:access.charts,basis:access.basis}:{}) }, { headers });
    }
    const xSignIn = Boolean(xCredentials(env));
    const actor = await walletActor(request);
    if (!actor) return Response.json({ signedIn: false, premiumRequiresWallet: true, adminConfigured: Boolean(env.POT_DEV_WALLET), xSignIn }, { headers });
    const passKey = 'scan-month:' + actor.account.id + ':';
    const pass = await getStore().first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?', passKey, passKey.slice(0, -1) + ';');
    const expires = Number(pass?.expires || 0), validExpiry = Number.isSafeInteger(expires) && expires > 0 && expires <= 8640000000000000;
    return Response.json({ signedIn: true, address: 'x' in actor && actor.x ? null : actor.address, account: actor.account, admin: actor.admin, xSignIn,
      adminConfigured: Boolean(env.POT_DEV_WALLET), premium: { requiresWallet: true, eligible: false, tier: 'Community' },
      scanAccess: { monthlyActive: validExpiry && expires > Date.now(), expiresAt: validExpiry ? new Date(expires).toISOString() : null } }, { headers });
  } catch { return Response.json({ error: 'Your account is temporarily unavailable.' }, { status: 503, headers }); }
}
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const actor = await walletActor(request);
    if (!actor) return Response.json({ error: 'Sign in with your wallet to manage your account.' }, { status: 401, headers });
    const input = await readJsonBody(request, 1024);
    return Response.json({ account: await saveAccountName(actor, input.displayName) }, { headers });
  } catch (error: any) { return Response.json({ error: error.message || 'Account update failed.' }, { status: error.status || 400, headers }); }
}
