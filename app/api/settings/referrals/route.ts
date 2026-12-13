import { readJsonBody } from '../../../../lib/proof/request-security.mjs';
import { env } from 'cloudflare:workers';
import { walletAdmin } from '@/lib/proof/accounts';
import { sameOrigin } from '@/lib/proof/access';
import { getStore } from '@/lib/proof/runtime';
import { parseReferralCode, readReferralSettings, referralStateKey } from '@/lib/proof/trade-links';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const owner = walletAdmin;
const forbidden = () => Response.json({ error: 'Sign in with the configured dev wallet to manage trading referrals.' }, { status: 403, headers });

export async function GET(request: Request) {
  try { if (!await owner(request)) return forbidden(); return Response.json({...readReferralSettings(await getStore().getState(referralStateKey), env.POT_GMGN_REFERRAL_CODE || ''),partnerEnabled:env.POT_GMGN_COMMERCIAL_PARTNER==='1'}, { headers }); }
  catch { return Response.json({ error: 'Trading referral settings are temporarily unavailable.' }, { status: 503, headers }); }
}

export async function POST(request: Request) {
  try { if (!await owner(request)) return forbidden(); }
  catch { return Response.json({ error: 'Trading referral settings are temporarily unavailable.' }, { status: 503, headers }); }
  try { sameOrigin(request); }
  catch { return Response.json({ error: 'Request origin does not match this app.' }, { status: 403, headers }); }
  let gmgnCode: string;
  try {
    const input = await readJsonBody(request, 2048);
    gmgnCode = parseReferralCode(input.gmgnCode);
  } catch { return Response.json({ error: 'Paste your public GMGN referral code or referral link. Leave it empty to turn referrals off.' }, { status: 400, headers }); }
  const settings = { gmgnCode, savedAt: new Date().toISOString() };
  try {
    await getStore().putState(referralStateKey, settings);
    return Response.json({...settings,partnerEnabled:env.POT_GMGN_COMMERCIAL_PARTNER==='1'}, { headers });
  } catch { return Response.json({ error: 'Your referral code could not be saved. Try again.' }, { status: 503, headers }); }
}
