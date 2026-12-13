// Server catalog for Pro passes and health-check credits. The client never chooses an amount.
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { receivingWallet, scanCheckoutConfig } from './chain-plan.mjs';
import { decode58, encode58 } from './core.mjs';
import { canonicalJson } from './store.mjs';
import { computeBudgetKind, matchesScanInvoice } from './scan-payment.mjs';
import { paymentAccountKeys } from './transaction-accounts.mjs';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const COINGECKO_PRICE_CREDIT = 'Data by CoinGecko API';
export const COINGECKO_PRICE_HREF = 'https://www.coingecko.com/en/api';
export const FREE_LINE = 'Your first 3 health checks each day are on us. The Scanner is part of Pro.';
export const PRICING_HERO = 'Check a token before you buy it. Pay only when you need more.';
export const FINAL_SALE = 'All sales are final.';
export const ONE_TIME = 'One-time payment. Pro does not renew by itself.';
export const QUOTE_MS = 10 * 60 * 1000;
export const SOL_PRICE_MAX_AGE_MS = 15 * 60 * 1000;
const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export const PRICING_PLANS = Object.freeze({
  'pro-30': Object.freeze({ id: 'pro-30', kind: 'pass', days: 30, usd: 9, name: 'Pro', length: '30 days' }),
  'pro-365': Object.freeze({ id: 'pro-365', kind: 'pass', days: 365, usd: 79, name: 'Pro', length: '365 days' }),
  'credits-20': Object.freeze({ id: 'credits-20', kind: 'credits', credits: 20, usd: 5, name: '20 credits' }),
  'credits-60': Object.freeze({ id: 'credits-60', kind: 'credits', credits: 60, usd: 12, name: '60 credits' }),
  'credits-200': Object.freeze({ id: 'credits-200', kind: 'credits', credits: 200, usd: 30, name: '200 credits' }),
});

export const ANNUAL_LIST_USD = 12 * 9;
export const ANNUAL_SAVE_USD = ANNUAL_LIST_USD - PRICING_PLANS['pro-365'].usd;

export function pricingPlan(id) {
  return Object.prototype.hasOwnProperty.call(PRICING_PLANS, id) ? PRICING_PLANS[id] : null;
}

/** Hidden unless the flag is exactly true and a live key is present. The key is never logged. */
export function xMoneyLive(env) {
  const key = env?.POT_XMONEY_API_KEY;
  return env?.POT_XMONEY_ENABLED === 'true' && typeof key === 'string' && key.trim().length >= 16;
}

export function pricingRails(env) {
  const wallet = receivingWallet(env);
  const config = scanCheckoutConfig({ treasury: wallet });
  if (config.status !== 'ready') return { rails: [], receiving: '' };
  const rails = ['SOL', 'USDC'];
  if (xMoneyLive(env)) rails.push('X_MONEY');
  return { rails, receiving: config.payment.address };
}

export function usdcAccountFor(owner) {
  return getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), new PublicKey(owner)).toBase58();
}

function priceMicro(price) {
  const text = typeof price === 'number' ? price.toString() : typeof price === 'string' ? price.trim() : '';
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const digits = (frac + '0000000').slice(0, 7);
  let micro = BigInt(whole) * 1_000_000n + BigInt(digits.slice(0, 6) || '0');
  if (digits[6] >= '5') micro += 1n;
  return micro > 0n ? micro : null;
}

/** Lamports that cover the USD price at the locked SOL/USD rate. The division is integer and rounds up. */
export function lamportsForUsd(usd, priceUsd) {
  if (!Number.isInteger(usd) || usd < 1) return null;
  const micro = priceMicro(priceUsd);
  if (micro === null) return null;
  const lamports = (BigInt(usd) * 1_000_000_000n * 1_000_000n + micro - 1n) / micro;
  const asNumber = Number(lamports);
  return Number.isSafeInteger(asNumber) && asNumber > 0 ? asNumber : null;
}

export function shortAddress(value) {
  const text = typeof value === 'string' ? value : '';
  return text.length > 8 ? text.slice(0, 4) + '...' + text.slice(-4) : text;
}

export async function readSolPriceUsd(fetchImpl, env, now = Date.now()) {
  const headers = { accept: 'application/json' };
  const query = 'ids=solana&vs_currencies=usd&include_last_updated_at=true';
  let url = 'https://api.coingecko.com/api/v3/simple/price?' + query;
  if (typeof env?.POT_COINGECKO_PRO_KEY === 'string' && env.POT_COINGECKO_PRO_KEY.trim()) {
    url = 'https://pro-api.coingecko.com/api/v3/simple/price?' + query;
    headers['x-cg-pro-api-key'] = env.POT_COINGECKO_PRO_KEY.trim();
  } else if (typeof env?.POT_COINGECKO_DEMO_KEY === 'string' && env.POT_COINGECKO_DEMO_KEY.trim()) {
    headers['x-cg-demo-api-key'] = env.POT_COINGECKO_DEMO_KEY.trim();
  }
  let response;
  try {
    // Workers reject redirect:'error' before the request is sent. manual keeps the key on this host.
    response = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(6000) });
  } catch {
    console.error('pricing:sol-price', 0);
    return null;
  }
  const status = Number(response?.status) || 0;
  if (status < 200 || status >= 300) {
    console.error('pricing:sol-price', status);
    await response?.body?.cancel?.().catch(() => {});
    return null;
  }
  let body;
  try { body = await response.json(); } catch { return null; }
  const price = body?.solana?.usd;
  // CoinGecko last_updated_at is unix seconds. The age below is milliseconds.
  const updated = body?.solana?.last_updated_at;
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(updated)) return null;
  const age = now - updated * 1000;
  if (age > SOL_PRICE_MAX_AGE_MS || age < -5 * 60 * 1000) return null;
  return price;
}

export function buildPricingOrder({ accountId, plan, rail, priceUsd, receiving, payer, now = Date.now() }) {
  const spec = pricingPlan(plan);
  if (!spec || !/^[0-9a-f-]{36}$/i.test(accountId || '') || (rail !== 'SOL' && rail !== 'USDC')) return null;
  const config = scanCheckoutConfig({ treasury: receiving });
  const wallet = typeof payer === 'string' && payer ? payer : '';
  if (config.status !== 'ready' || wallet === receiving || (rail === 'SOL' && !wallet)) return null;
  const reference = encode58(crypto.getRandomValues(new Uint8Array(32)));
  const order = {
    id: crypto.randomUUID(), accountId, plan, usd: spec.usd, rail, asset: rail,
    reference, receiving, wallet: wallet || null, quotedAt: now, expires: now + QUOTE_MS, status: 'waiting',
  };
  if (rail === 'SOL') {
    const lamports = lamportsForUsd(spec.usd, priceUsd);
    if (!lamports) return null;
    order.lamports = lamports;
    order.solPriceUsd = priceUsd;
  } else {
    order.usdcAmount = (BigInt(spec.usd) * 1_000_000n).toString();
    order.usdcAccount = usdcAccountFor(receiving);
  }
  return order;
}

export function requotePricingOrder(order, priceUsd, now = Date.now()) {
  if (!order || order.status === 'finalized' || order.asset !== 'SOL' || !(Number(order.expires) <= now)) return null;
  const lamports = lamportsForUsd(order.usd, priceUsd);
  if (!lamports) return null;
  const previous = { lamports: order.lamports, reference: order.reference, expires: order.expires };
  return {
    ...order,
    previous,
    lamports,
    solPriceUsd: priceUsd,
    reference: encode58(crypto.getRandomValues(new Uint8Array(32))),
    quotedAt: now,
    expires: now + QUOTE_MS,
    status: 'waiting',
  };
}

/** Current SOL quote, then the one quote it replaced. Each is checked against its own expiry. */
export function solQuotes(order) {
  const quotes = [];
  if (Number.isSafeInteger(order?.lamports) && order.lamports > 0 && typeof order.reference === 'string' && Number.isFinite(order.expires)) {
    quotes.push({ lamports: order.lamports, reference: order.reference, expires: order.expires });
  }
  const previous = order?.previous;
  if (Number.isSafeInteger(previous?.lamports) && previous.lamports > 0 && typeof previous.reference === 'string' && Number.isFinite(previous.expires)) {
    quotes.push({ lamports: previous.lamports, reference: previous.reference, expires: previous.expires });
  }
  return quotes;
}

export function matchingSolQuote(order, tx, signature) {
  return solQuotes(order).find(quote => quoteCoversPayment(quote, tx?.blockTime) && matchesScanInvoice(tx, signature, {
    wallet: order.wallet, treasury: order.receiving, reference: quote.reference, lamports: quote.lamports,
  })) || null;
}

const USDC_LATE_MS = 24 * 60 * 60 * 1000;

/** SOL must land before the quote ends. USDC is dollar-priced, so a matching payment can land for 24 hours after. */
export function quoteCoversPayment(order, blockTime) {
  if (!order || !Number.isFinite(order.expires) || typeof blockTime !== 'number' || !Number.isFinite(blockTime)) return false;
  const paidAt = blockTime * 1000;
  const limit = order.asset === 'USDC' ? order.expires + USDC_LATE_MS : order.expires;
  return paidAt <= limit;
}

function tokenAmount(rows, index, mint, missing) {
  const found = (rows || []).filter(item => item?.accountIndex === index);
  if (!found.length) return missing;
  const amount = found[0]?.uiTokenAmount?.amount;
  const decimals = found[0]?.uiTokenAmount?.decimals;
  if (found.length !== 1 || found[0]?.mint !== mint || typeof amount !== 'string' || !/^\d+$/.test(amount) || decimals !== 6) return null;
  return BigInt(amount);
}

function referenceAccount(value) {
  if (typeof value !== 'string') return false;
  try { return decode58(value).length === 32; } catch { return false; }
}

/** Finalized USDC payment: exact mint, receiving token account, amount, memo, and reference. A linked wallet must sign. */
export function matchesUsdcInvoice(tx, signature, order, { finalized = false } = {}) {
  if (!finalized || !order || order.asset !== 'USDC' || typeof order.usdcAmount !== 'string') return false;
  const msg = tx?.transaction?.message;
  const keys = paymentAccountKeys(tx);
  if (!msg || !keys || tx.meta?.err || tx.transaction?.signatures?.[0] !== signature) return false;
  const index = keys.findIndex(key => key?.pubkey === order.usdcAccount);
  const signerOk = order.wallet == null
    ? keys.some(key => key?.signer === true)
    : keys.some(key => key?.signer === true && key.pubkey === order.wallet);
  if (index < 0 || !signerOk) return false;
  if (!referenceAccount(order.reference) || !keys.some(key => key?.pubkey === order.reference)) return false;
  const before = tokenAmount(tx.meta.preTokenBalances, index, USDC_MINT, 0n);
  const after = tokenAmount(tx.meta.postTokenBalances, index, USDC_MINT, null);
  if (before === null || after === null || after - before !== BigInt(order.usdcAmount)) return false;
  const memos = (msg.instructions || []).filter(ix => ix?.programId === MEMO);
  if (memos.length !== 1 || memos[0].parsed !== 'POT-ORDER:' + order.reference) return false;
  let creates = 0;
  let transfers = 0;
  let limits = 0;
  let prices = 0;
  for (const ix of msg.instructions) {
    if (ix?.programId === MEMO) continue;
    const budget = computeBudgetKind(ix);
    if (budget === 'limit') { limits += 1; continue; }
    if (budget === 'price') { prices += 1; continue; }
    if (budget === 'other') return false;
    if (idempotentAtaCreate(ix, order)) { creates += 1; continue; }
    if (usdcTransfer(ix, order)) { transfers += 1; continue; }
    return false;
  }
  return creates <= 1 && transfers === 1 && limits <= 1 && prices <= 1;
}

const ataProgram = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58();
const tokenProgram = TOKEN_PROGRAM_ID.toBase58();
const token2022Program = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

/** A wallet may still build this quote. The instant it expires, the client must not sign it. */
export function quoteStillOpen(order, now = Date.now()) {
  return Boolean(order) && order.status !== 'finalized' && Number.isFinite(order.expires) && order.expires > now;
}

function accountText(value) {
  if (typeof value === 'string') return value;
  if (typeof value?.pubkey === 'string') return value.pubkey;
  if (typeof value?.pubkey?.toBase58 === 'function') return value.pubkey.toBase58();
  if (typeof value?.toBase58 === 'function') return value.toBase58();
  return '';
}

function idempotentAtaCreate(ix, order) {
  if (accountText(ix?.programId) !== ataProgram) return false;
  const data = ix.data;
  const bytes = data?.length === 1 ? data : null;
  const marked = (bytes && bytes[0] === 1) || ix.parsed === 'createIdempotent' || ix.parsed?.type === 'createIdempotent';
  if (!marked) return false;
  const keys = (ix.keys || []).map(accountText);
  const ata = keys[1] || ix.parsed?.info?.account || '';
  const owner = keys[2] || ix.parsed?.info?.owner || ix.parsed?.info?.wallet || '';
  const mint = keys[3] || ix.parsed?.info?.mint || '';
  return ata === order.usdcAccount && owner === order.receiving && mint === USDC_MINT;
}

/** The account that authorized the USDC debit. A missing authority falls back to the fee payer. */
export function invoicePayer(tx, order) {
  const keys = paymentAccountKeys(tx) || [];
  const feePayer = keys.find(key => key?.signer === true)?.pubkey || '';
  for (const ix of tx?.transaction?.message?.instructions || []) {
    if (!usdcTransfer(ix, order)) continue;
    const authority = ix?.parsed?.info?.authority;
    if (typeof authority === 'string' && authority) return authority;
  }
  return feePayer || (typeof order?.wallet === 'string' ? order.wallet : '');
}

function usdcTransfer(ix, order) {
  const program = accountText(ix?.programId);
  if (program !== tokenProgram && program !== token2022Program) return false;
  const info = ix.parsed?.info;
  if (!info || program !== tokenProgram) return false;
  const type = ix.parsed?.type;
  if (type !== 'transfer' && type !== 'transferChecked') return false;
  const destination = info.destination || info.account || '';
  const amount = info.tokenAmount?.amount ?? info.amount;
  return destination === order.usdcAccount && String(amount) === order.usdcAmount;
}

export function pricingMemo(reference) {
  return 'POT-ORDER:' + reference;
}

function solText(lamports) {
  const value = BigInt(lamports);
  const whole = value / 1_000_000_000n;
  const frac = (value % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? whole.toString() + '.' + frac : whole.toString();
}

function payQuery(pairs) {
  return pairs.map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value)).join('&');
}

/** Solana Pay transfer request. Spaces are %20. The wallet pays it; this server never signs. */
export function pricingPayUrl(order) {
  if (!order?.reference || !order.receiving) return '';
  const pairs = [
    ['reference', order.reference],
    ['label', 'Proof of Touch'],
    ['message', 'One-time payment. All sales are final.'],
    ['memo', pricingMemo(order.reference)],
  ];
  if (order.asset === 'SOL') {
    if (!Number.isSafeInteger(order.lamports) || order.lamports <= 0) return '';
    pairs.unshift(['amount', solText(order.lamports)]);
  } else if (order.asset === 'USDC') {
    pairs.unshift(['spl-token', USDC_MINT]);
    pairs.unshift(['amount', String(order.usd)]);
  } else return '';
  return 'solana:' + order.receiving + '?' + payQuery(pairs);
}

/** An expired quote has no payment link. */
export function pricingPayLink(order, now = Date.now()) {
  return quoteStillOpen(order, now) ? pricingPayUrl(order) : '';
}

export function pricingStatus(kind) {
  if (kind === 'confirming') return { status: 'confirming', step: 'Wait for Solana to finalize the transaction, then check again.' };
  if (kind === 'finalized') return { status: 'finalized', step: 'Open the receipt on this account.' };
  if (kind === 'failed') return { status: 'failed', step: 'Start a new payment. This one did not match the order.' };
  return { status: 'waiting', step: 'Approve the payment in your wallet.' };
}

export function solscanTx(signature) {
  return 'https://solscan.io/tx/' + signature;
}

function orderKey(id) { return 'pricing-order:' + id; }
function displayKey(accountId, id) { return 'pricing-receipt:' + accountId + ':' + id; }

export async function savePricingOrder(store, order) {
  await store.putState(orderKey(order.id), order);
  return order;
}

export async function loadPricingOrder(store, id) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const order = await store.getState(orderKey(id));
  return order?.id === id ? order : null;
}

export async function loadPricingReceipt(store, accountId, id) {
  if (!/^[0-9a-f-]{36}$/i.test(accountId || '') || typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const receipt = await store.getState(displayKey(accountId, id));
  return receipt?.signature ? receipt : null;
}

/** Grant the stored order once. The signature row, the entitlement and the invoice removal are one batch. */
export async function grantPricingOrder(store, order, signature, owner, now = Date.now(), paidBy = '', paidAmount) {
  const spec = pricingPlan(order?.plan);
  if (!spec || typeof signature !== 'string' || !signature) return null;
  const payer = typeof paidBy === 'string' && paidBy ? paidBy : (typeof order?.wallet === 'string' ? order.wallet : '');
  const lease = 'chain-scan:' + order.accountId;
  const entitlement = (spec.kind === 'pass' ? 'scan-month:' : 'scan-credit:') + order.accountId + ':' + order.id;
  let value = spec.kind === 'credits' ? spec.credits : 0;
  if (spec.kind === 'pass') {
    const prefix = 'scan-month:' + order.accountId + ':';
    const row = await store.first('SELECT MAX(CAST(value_json AS INTEGER)) expires FROM system_state WHERE key>=? AND key<?', prefix, prefix.slice(0, -1) + ';');
    value = Math.max(Number(row?.expires) || 0, now) + spec.days * 86_400_000;
  }
  const display = {
    plan: order.plan, usd: order.usd, asset: order.asset,
    amount: paidAmount ?? (order.asset === 'SOL' ? order.lamports : order.usdcAmount),
    payer, signature, at: new Date(now).toISOString(),
    passEnds: spec.kind === 'pass' ? new Date(value).toISOString() : null,
    href: solscanTx(signature),
  };
  const stamp = new Date(now).toISOString();
  const sigKey = 'pricing-sig:' + signature;
  const invoice = orderKey(order.id);
  const shown = displayKey(order.accountId, order.id);
  const leaseGate = 'EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())';
  const invoiceGate = `EXISTS (SELECT 1 FROM system_state WHERE key=? AND json_extract(value_json,'$.reference')=?)`;
  const ownedSig = `json_extract((SELECT value_json FROM system_state WHERE key=?),'$.order')=?`;
  await store.db.batch([
    store.db.prepare(`INSERT INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM system_state WHERE key=?)
      AND ${leaseGate} AND ${invoiceGate}`)
      .bind(sigKey, canonicalJson({ order: order.id }), stamp, sigKey, lease, owner, invoice, order.reference),
    store.db.prepare(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE ${leaseGate} AND ${invoiceGate} AND ${ownedSig}`)
      .bind(entitlement, String(value), stamp, lease, owner, invoice, order.reference, sigKey, order.id),
    store.db.prepare(`INSERT OR IGNORE INTO system_state(key,value_json,updated_at)
      SELECT ?,?,? WHERE ${leaseGate} AND ${ownedSig}`)
      .bind(shown, canonicalJson(display), stamp, lease, owner, sigKey, order.id),
    store.db.prepare(`DELETE FROM system_state WHERE key=? AND json_extract(value_json,'$.reference')=?
      AND ${leaseGate} AND EXISTS (SELECT 1 FROM system_state WHERE key=?)`)
      .bind(invoice, order.reference, lease, owner, entitlement),
  ]);
  const saved = await store.getState(shown);
  return saved?.signature === signature ? saved : null;
}

export async function pricingReceipts(store, accountId) {
  if (!/^[0-9a-f-]{36}$/i.test(accountId || '')) return [];
  const prefix = 'pricing-receipt:' + accountId + ':';
  const rows = await store.all('SELECT value_json FROM system_state WHERE key>=? AND key<? ORDER BY updated_at DESC LIMIT 20', prefix, prefix.slice(0, -1) + ';');
  return rows.map(row => JSON.parse(row.value_json));
}
