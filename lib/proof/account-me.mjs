// Read-only account summary. This module never creates a profile, a session, or a credit row.
import { accountFromSession } from './accounts.ts';
import { session } from './access.ts';
import { isOperatorWallet } from './account-security.mjs';
import { chainBillingState, paidScanCredits } from './chain-billing.mjs';
import { pricingPlan, pricingReceipts, shortAddress } from './pricing.mjs';
import { promoDay, promoEnabled, promoPayments, promoPerDay, promoView } from './promo-scans.mjs';
import { getStore } from './runtime.ts';
import { xAvatarUrl } from './x-auth.mjs';
import { xBotEnabled, xReplyCredits, xReplyOptedIn } from './x-reply-bot.mjs';

const DAY = 86_400_000;

function solAmount(lamports) {
  const value = BigInt(lamports);
  const base = BigInt('1000000000');
  const whole = value / base;
  const frac = (value % base).toString().padStart(9, '0').slice(0, 4);
  return whole.toString() + '.' + frac + ' SOL';
}

function usdcAmount(raw) {
  const micro = BigInt(raw);
  const base = BigInt('1000000');
  const whole = micro / base;
  const frac = (micro % base).toString().padStart(6, '0').replace(/0+$/, '');
  return (frac ? whole.toString() + '.' + frac : whole.toString()) + ' USDC';
}

function receiptAmount(row) {
  if (row?.asset === 'SOL' && Number.isSafeInteger(row.amount) && row.amount >= 0) return solAmount(row.amount);
  if (row?.asset === 'USDC' && /^\d+$/.test(String(row.amount || ''))) return usdcAmount(row.amount);
  return '';
}

function receiptLabel(plan) {
  const spec = pricingPlan(plan);
  if (!spec) return '';
  return spec.kind === 'pass' ? 'Pro · ' + spec.length : spec.name;
}

async function passEnd(store, accountId) {
  const prefix = 'scan-month:' + accountId + ':';
  const rows = await store.all('SELECT value_json FROM system_state WHERE key>=? AND key<?', prefix, prefix.slice(0, -1) + ';');
  let end = 0;
  for (const row of rows) {
    let value = null;
    try { value = JSON.parse(row.value_json); } catch { value = null; }
    const stamp = Number(value);
    if (Number.isFinite(stamp) && stamp > end) end = stamp;
  }
  return end;
}

async function planFor(store, accountId, now) {
  const end = await passEnd(store, accountId);
  const receipts = await pricingReceipts(store, accountId);
  const active = receipts.filter(row => row?.passEnds && Date.parse(row.passEnds) > now && Date.parse(row.at));
  const activeEnd = end > now;
  let totalDays = 0;
  if (activeEnd) {
    const starts = active.map(row => Date.parse(row.at)).filter(Number.isFinite);
    const earliest = starts.length ? Math.min(...starts) : end - 30 * DAY;
    totalDays = Math.max(30, Math.ceil((end - earliest) / DAY));
  }
  return {
    tier: activeEnd ? 'Pro' : 'Free',
    passEndsAt: end > 0 ? new Date(end).toISOString() : null,
    daysLeft: activeEnd ? Math.ceil((end - now) / DAY) : 0,
    totalDays: activeEnd ? totalDays : 0,
    stackedPasses: activeEnd ? active.length : 0,
  };
}

async function creditBalance(store, accountId, now) {
  try {
    const { state } = await chainBillingState(store, accountId, new Date(now).toISOString().slice(0, 10));
    return { balance: await paidScanCredits(store, accountId, state.spent) };
  } catch { return null; }
}

async function freeChecks(request, env, now) {
  if (!promoEnabled(env)) return null;
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (!ip) return null;
  let saved = null;
  try { saved = await getStore().getState('promo-health:v1'); } catch { return null; }
  try {
    const view = await promoView(saved, {
      day: promoDay(now), ip, wallet: '', perDay: promoPerDay(env), payments: promoPayments(env), env,
    });
    const limit = promoPerDay(env);
    const left = Number.isSafeInteger(view.remaining) && view.remaining >= 0 ? Math.min(view.remaining, limit) : null;
    if (left === null) return null;
    const day = promoDay(now);
    return { limit, left, resetsAt: new Date(Date.parse(day + 'T00:00:00.000Z') + DAY).toISOString() };
  } catch { return null; }
}

function identities(account, signed) {
  const wallets = (Array.isArray(account.wallets) ? account.wallets : []).filter(address => typeof address === 'string' && address);
  const x = account.xUserId && account.xHandle
    ? { handle: account.xHandle, avatar: signed.kind === 'x' ? xAvatarUrl(signed.xAvatar) : '' }
    : null;
  return {
    x,
    wallets: wallets.map(address => ({
      address,
      primary: address === account.primaryWallet,
      signedIn: signed.kind !== 'x' && signed.address === address,
    })),
    canUnlink: {
      x: wallets.length > 0,
      wallets: Boolean(account.xUserId) || wallets.length > 1,
    },
  };
}

function publicReceipts(rows, now) {
  return rows.flatMap(row => {
    const label = receiptLabel(row?.plan);
    const amount = receiptAmount(row);
    const at = typeof row?.at === 'string' ? row.at : '';
    const href = typeof row?.href === 'string' && row.href.startsWith('https://solscan.io/tx/') ? row.href : '';
    const signature = typeof row?.signature === 'string' ? row.signature : '';
    if (!label || !at || !href || !signature) return [];
    return [{
      plan: row.plan,
      label,
      usd: Number.isSafeInteger(row.usd) ? row.usd : 0,
      asset: row.asset === 'USDC' ? 'USDC' : 'SOL',
      amount,
      at,
      passEnds: row.passEnds && Date.parse(row.passEnds) ? row.passEnds : null,
      ended: Boolean(row.passEnds && Date.parse(row.passEnds) <= now),
      signature,
      href,
    }];
  });
}

/** The public membership read. A missing session is signed out. A broken account is signed out, not a new row. */
export async function accountMe(request, env, now = Date.now()) {
  const signed = await session(request).catch(() => null);
  if (!signed) return { signedIn: false };
  const account = await accountFromSession(signed).catch(() => null);
  if (!account?.id) return { signedIn: false };
  const store = getStore();
  const plan = await planFor(store, account.id, now);
  const credits = await creditBalance(store, account.id, now);
  const checks = await freeChecks(request, env, now);
  const receipts = publicReceipts(await pricingReceipts(store, account.id), now);
  const linked = identities(account, signed);
  const body = {
    signedIn: true,
    ...(signed.kind !== 'x' && isOperatorWallet(signed.address, env) ? { admin: true } : {}),
    account: {
      id: account.id,
      displayName: typeof account.displayName === 'string' ? account.displayName : '',
      createdAt: typeof account.createdAt === 'string' ? account.createdAt : '',
    },
    identities: linked,
    plan,
    credits,
    freeChecks: checks,
    receipts,
  };
  if (xBotEnabled(env) && linked.x) {
    body.bot = {
      optedIn: await xReplyOptedIn(store, account.xUserId),
      replies: await xReplyCredits(store, account.xUserId),
    };
  }
  return body;
}

export function accountHeading(me) {
  const name = me?.account?.displayName?.trim();
  if (name) return name;
  if (me?.identities?.x?.handle) return '@' + me.identities.x.handle;
  const wallet = me?.identities?.wallets?.[0]?.address;
  return wallet ? shortAddress(wallet) : '';
}

export function signedInWith(me) {
  const parts = [];
  if (me?.identities?.x) parts.push('X');
  const wallets = me?.identities?.wallets?.length || 0;
  if (wallets === 1) parts.push('a wallet');
  else if (wallets > 1) parts.push(wallets + ' wallets');
  return parts.length ? 'Signed in with ' + parts.join(' and ') : '';
}
