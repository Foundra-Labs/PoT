// Signed-in header for the public pages. The cookie is read on the request; nothing here is cached.
import { env } from 'cloudflare:workers';
import { session } from './access.ts';
import { existingAccountForWallet, existingAccountForX } from './accounts.ts';
import { getStore } from './runtime.ts';
import { workspaceEntitlement } from './scanner-entitlements.ts';
import { transactionOrigin } from './site-origins.mjs';
import { xAvatarUrl } from './x-auth.mjs';
import { xReplyCredits, xReplyOptedIn } from './x-reply-bot.mjs';

export async function loadPublicViewerFromRequest(request) {
  const signed = await session(request);
  if (!signed) return null;
  let handle = '';
  let avatar = '';
  let xUserId = '';
  let wallet = '';
  if (signed.kind === 'x') {
    handle = typeof signed.xHandle === 'string' ? signed.xHandle : '';
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
    avatar = xAvatarUrl(signed.xAvatar);
    xUserId = signed.xUserId;
    try {
      const account = await existingAccountForX(xUserId);
      wallet = account?.primaryWallet || account?.wallets?.[0] || '';
    } catch { wallet = ''; }
  } else if (signed.address) {
    wallet = signed.address;
    try {
      const account = await existingAccountForWallet(signed.address);
      if (account?.xUserId && /^[A-Za-z0-9_]{1,15}$/.test(account.xHandle || '')) {
        xUserId = account.xUserId;
        handle = account.xHandle;
      }
    } catch { /* A wallet session can stand without an X link. */ }
  } else return null;
  let tier = 'Free';
  try {
    const access = await workspaceEntitlement(request, signed);
    if (access?.basis === 'pass' || access?.basis === 'admin') tier = 'Pro';
  } catch { tier = 'Free'; }
  let optedIn = false;
  let credits = 0;
  if (xUserId) {
    const store = getStore();
    optedIn = await xReplyOptedIn(store, xUserId);
    credits = await xReplyCredits(store, xUserId);
  }
  const x = xUserId ? { handle, avatar, optedIn, credits } : null;
  return { handle, avatar, pro: tier === 'Pro', tier, wallet, xUserId, optedIn, credits, x };
}

export async function loadPublicViewer() {
  const { cookies } = await import('next/headers');
  const jar = await cookies();
  const token = jar.get('pot_session')?.value || '';
  if (!token) return null;
  const request = new Request(transactionOrigin(env) + '/', { headers: { cookie: 'pot_session=' + token } });
  return loadPublicViewerFromRequest(request);
}
