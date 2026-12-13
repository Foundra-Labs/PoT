import { session } from '@/lib/proof/access';
import { existingAccountForWallet } from '@/lib/proof/accounts';
import { getStore } from '@/lib/proof/runtime';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { shareOrigin } from '@/lib/proof/site-origins.mjs';
import { htmlNotFound } from '@/lib/proof/x-auth.mjs';
import { grantXReplyCredit, X_REPLY_FREE_CREDITS, X_REPLY_PRO_CREDITS } from '@/lib/proof/x-reply-bot.mjs';

export const dynamic = 'force-dynamic';

function denied(status: number) {
  return new Response('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Not found</title></head><body><p>Not found</p></body></html>', {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function POST(request: Request) {
  if (request.headers.get('origin') !== shareOrigin()) return denied(403);
  const signed = await session(request);
  let xUserId = '';
  if (signed?.kind === 'x' && typeof signed.xUserId === 'string') xUserId = signed.xUserId;
  else if (signed?.address) {
    const account = await existingAccountForWallet(signed.address).catch(() => null);
    if (typeof account?.xUserId === 'string') xUserId = account.xUserId;
  }
  if (!/^\d{1,20}$/.test(xUserId)) return htmlNotFound();
  let on = false;
  try { on = (await request.formData()).get('on') === '1'; } catch { return htmlNotFound(); }
  const store = getStore();
  await store.putState('x-reply-optin:' + xUserId, on);
  if (on) {
    const access = await workspaceEntitlement(request, signed);
    const allowance = access?.basis === 'pass' || access?.basis === 'admin' ? X_REPLY_PRO_CREDITS : X_REPLY_FREE_CREDITS;
    await grantXReplyCredit(store, xUserId, allowance);
  }
  return new Response(null, {
    status: 303,
    headers: { Location: shareOrigin() + '/', 'Cache-Control': 'no-store' },
  });
}
