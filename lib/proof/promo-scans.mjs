import { clientRateIdentity, rateSalt } from './request-security.mjs';
import { sha256 } from './store.mjs';

export const PROMO_GLOBAL = 2000;
export const PROMO_PER_DAY_DEFAULT = 3;
export const PROMO_PRICING_HREF = '/pricing';

export function promoEnabled(env) {
  return env?.POT_PROMO_FREE_SCANS === '1';
}

export function promoPerDay(env) {
  const raw = Number(env?.POT_PROMO_FREE_SCANS_PER_DAY);
  return Number.isInteger(raw) && raw > 0 && raw <= 1000 ? raw : PROMO_PER_DAY_DEFAULT;
}

/** Free checks that are used up link to /pricing, including on the public demo. */
export function promoPayments(_env) {
  return true;
}

export function promoDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function promoMessage() {
  return 'Health checks are used up for today. Buy credits or a Pro pass.';
}

export function promoRemainingText(remaining) {
  return remaining === 1 ? '1 health check left today' : remaining + ' health checks left today';
}

const IP_HASH = /^[0-9a-f]{64}$/;

/** Same salted hash the rate limiter stores. The salt is never written or logged. */
export async function promoVisitorId(ip, env) {
  const identity = clientRateIdentity(typeof ip === 'string' && ip ? ip : 'unknown');
  return sha256(rateSalt(env) + '\n' + identity);
}

/** A deploy that used raw addresses drops those keys. The day's total and wallet counts stay. */
export function promoWithoutRawIps(saved) {
  if (!saved?.ips || typeof saved.ips !== 'object') return saved;
  const keys = Object.keys(saved.ips);
  if (keys.every(key => IP_HASH.test(key))) return saved;
  const ips = {};
  for (const key of keys) if (IP_HASH.test(key)) ips[key] = saved.ips[key];
  return { ...saved, ips };
}

export async function promoDecision(saved, input) {
  const id = await promoVisitorId(input.ip, input.env);
  const base = promoWithoutRawIps(saved);
  const decision = takePromoSlot(base, { ...input, ip: id });
  return { ...decision, write: decision.allow || base !== saved };
}

export async function promoView(saved, input) {
  const id = await promoVisitorId(input.ip, input.env);
  const base = promoWithoutRawIps(saved);
  const view = readPromo(base, { ...input, ip: id });
  return { ...view, write: base !== saved };
}

function bucket(saved, day) {
  return saved?.day === day ? {
    day,
    total: Number(saved.total) || 0,
    ips: { ...(saved.ips || {}) },
    wallets: { ...(saved.wallets || {}) },
  } : { day, total: 0, ips: {}, wallets: {} };
}

function used(current, { ip, wallet, perDay }) {
  const ipUsed = ip ? (current.ips[ip] || 0) : 0;
  const walletUsed = wallet ? (current.wallets[wallet] || 0) : 0;
  const visitorUsed = wallet ? Math.max(ipUsed, walletUsed) : ipUsed;
  const remaining = Math.max(0, Math.min(perDay - visitorUsed, PROMO_GLOBAL - current.total));
  const allow = current.total < PROMO_GLOBAL && visitorUsed < perDay;
  return { allow, remaining, ipUsed, walletUsed };
}

export function readPromo(saved, input) {
  const current = bucket(saved, input.day);
  const view = used(current, input);
  return { allow: view.allow, remaining: view.remaining, state: current, message: view.allow ? '' : promoMessage(), href: view.allow ? null : PROMO_PRICING_HREF };
}

export function takePromoSlot(saved, input) {
  const view = readPromo(saved, input);
  if (!view.allow) return { allow: false, remaining: 0, message: view.message, href: view.href, state: view.state };
  const next = { day: view.state.day, total: view.state.total + 1, ips: { ...view.state.ips }, wallets: { ...view.state.wallets } };
  if (input.ip) next.ips[input.ip] = (next.ips[input.ip] || 0) + 1;
  if (input.wallet) next.wallets[input.wallet] = (next.wallets[input.wallet] || 0) + 1;
  const after = used(next, input);
  return { allow: true, remaining: after.remaining, message: '', href: null, state: next };
}
