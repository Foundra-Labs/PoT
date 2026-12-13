import { decode58 } from './core.mjs';

export const maxQualifyingPot = 20_000_000;
export const scanTiers = [
  {name:'Community', usd:0, days:0, daily:0, width:1},
  {name:'Holder', usd:5, days:7, daily:6, width:2},
  {name:'Researcher', usd:50, days:14, daily:17, width:2},
  {name:'Premium', usd:500, days:30, daily:33, width:3},
];

export function holderQuoteRequirement(usd,priceUsd) {
  if(!Number.isFinite(priceUsd)||priceUsd<=0)return {state:'unavailable',tokens:null};
  if(priceUsd<usd/maxQualifyingPot)return {state:'cap',tokens:null};
  return {state:'available',tokens:Math.min(maxQualifyingPot,Math.ceil(usd/priceUsd))};
}
export function holdingTier(accounts, now, priceUsd) {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return scanTiers[0];
  for (const tier of scanTiers.slice(1).reverse()) {
    const units = accounts.reduce((sum, account) => {
      const eligible = Number.isFinite(account.units) && account.units > 0 &&
        Number.isFinite(account.last) && account.last > 0 && now-account.last >= tier.days*86400000;
      return eligible ? sum + account.units : sum;
    }, 0);
    if (Math.min(units,maxQualifyingPot)*priceUsd >= tier.usd) return tier;
  }
  return scanTiers[0];
}
export function quoteScan(tier, state, paid, width, day) {
  const used = state.day===day ? state.used : 0;
  const included = width<=tier.width ? Math.min(width,Math.max(0,tier.daily-used)) : 0;
  const free = state.freeUsed ? 0 : Math.min(width-included,1);
  const cost = width-included-free;
  return {included,free,cost,allowed:cost<=paid};
}

export const defaultCreditLamports = 5_000_000;
export const monthlyDays = 30;
export const monthlyDailyScans = 30;
const monthlyScanTier = Object.freeze({name:'Monthly Premium',usd:0,days:0,daily:monthlyDailyScans,width:3});
export const monthlyCreditPrice = 30;
/** New binding wins. The previous name is read only while that secret is still empty. */
export function receivingWallet(source) {
  const next = source?.POT_RECEIVING_WALLET;
  if (typeof next === 'string' && next.trim()) return next;
  return typeof source?.POT_TREASURY === 'string' ? source.POT_TREASURY : '';
}
/** One shared, read-only check for the checkout and its administrative readiness view. */
export function scanCheckoutConfig({ treasury, priceLamports } = {}) {
  if (typeof treasury !== 'string' || !treasury.trim()) return { status: 'missing-receiving-wallet', payment: null };
  try {
    if (treasury !== treasury.trim() || decode58(treasury).length !== 32) return { status: 'invalid-receiving-wallet', payment: null };
  } catch { return { status: 'invalid-receiving-wallet', payment: null }; }
  const price = Number(priceLamports ?? defaultCreditLamports);
  if (!Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(price * monthlyCreditPrice)) {
    return { status: 'invalid-price', payment: null };
  }
  return { status: 'ready', payment: { address: treasury, price, creditPackPrice: price * 3, monthlyPrice: price * monthlyCreditPrice } };
}
export function monthlyExpiry(previous, now) {
  return Math.max(previous || 0, now) + monthlyDays * 86400000;
}
export function effectiveScanTier(holder, expires, now) {
  // The paid pass is its own product, not a substitute for the stronger
  // qualifying holder tier. An account uses one daily allowance, not both.
  return expires > now && holder.daily < monthlyScanTier.daily ? monthlyScanTier : holder;
}
