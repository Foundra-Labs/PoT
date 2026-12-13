import { buildPricingTransaction } from './pricing-payment.mjs';
import { isSignature } from './scan-payment.mjs';
import { approveWalletTransaction } from './wallet-transaction.mjs';
import { decode58 } from './core.mjs';
import { providerAddress, setWalletPaymentApproving, walletProviders } from './wallet-session-client.mjs';

export function scanWalletChoices(scope, wallet) {
  if (!wallet) return [];
  return walletProviders(scope).filter(({ provider }) =>
    typeof provider.canSend === 'function' && provider.canSend(wallet) &&
    providerAddress(provider) === wallet);
}

// Only the exact saved amount, payee, reference, and memo enter the transaction.
export function buildScanPayment(order, blockhash) {
  if (!order || !['single', 'monthly'].includes(order.plan)) throw Error('The saved payment is invalid.');
  return buildPricingTransaction({
    asset: 'SOL', wallet: order.wallet, receiving: order.treasury, lamports: order.lamports, reference: order.reference,
  }, blockhash);
}

export function scanPaymentAttemptKey(order) { return 'pot-scan-payment-attempt-v1:' + order.wallet + ':' + order.reference; }

export const SCAN_PAYMENT_TRACE_KEY = 'pot-scan-payment-trace-v1';
export const SCAN_BLOCKHASH_REFRESH_MS = 30_000;
export const SCAN_BLOCKHASH_MAX_AGE_MS = 50_000;
const PAYMENT_GUARD_MS = 120_000;
const TRACE_STEP = /^(blockhash-ok|wallet-called|wallet-error:[A-Za-z0-9_.:-]{1,32})$/;
const flights = new WeakMap();

// A reference lookup can briefly be empty even after the wallet broadcasts.
// Keep the invoice open through that window, including across tab switches.
export function scanPaymentSettling(storage, order, now = Date.now()) {
  const key = scanPaymentAttemptKey(order);
  const sentAt = Number(storage.getItem(key + ':submittedAt'));
  return Boolean(storage.getItem(key)) && sentAt > 0 && now - sentAt < PAYMENT_GUARD_MS;
}

function flightsFor(storage) {
  let open = flights.get(storage);
  if (!open) { open = new Set(); flights.set(storage, open); }
  return open;
}

function sanitizeText(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[^A-Za-z0-9 .,:'!?_()+/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function walletErrorCode(error) {
  const raw = error?.code;
  const code = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  return /^[A-Za-z0-9_.:-]{1,32}$/.test(code) ? code : 'unknown';
}

export function freshScanBlockhash(saved, now = Date.now()) {
  if (!saved || typeof saved.blockhash !== 'string' || !Number.isFinite(saved.at)) return null;
  try { if (decode58(saved.blockhash).length !== 32) return null; } catch { return null; }
  if (now - saved.at >= SCAN_BLOCKHASH_MAX_AGE_MS) return null;
  return saved.blockhash;
}

export function recordScanPaymentStep(storage, step, message = '') {
  if (!storage || typeof storage.setItem !== 'function') return;
  const safeStep = TRACE_STEP.test(step) ? step : 'wallet-error:unknown';
  if (safeStep === 'blockhash-ok') {
    const existing = readScanPaymentTrace(storage);
    if (existing && existing.step !== 'blockhash-ok') return;
  }
  try { storage.setItem(SCAN_PAYMENT_TRACE_KEY, JSON.stringify({ step: safeStep, message: sanitizeText(message, 320) })); }
  catch { /* Diagnostic only. The pending marker still guards a second payment. */ }
}

export function readScanPaymentTrace(storage) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const value = JSON.parse(storage.getItem(SCAN_PAYMENT_TRACE_KEY) || 'null');
    if (!value || typeof value.step !== 'string' || !TRACE_STEP.test(value.step)) return null;
    return { step: value.step, message: sanitizeText(value.message, 320) };
  } catch { return null; }
}

export function scanPaymentTraceText(trace) {
  if (!trace?.step) return '';
  if (trace.message) return trace.message.includes(trace.step) ? trace.message : trace.message + ' [' + trace.step + ']';
  if (trace.step === 'wallet-called') return 'The wallet prompt was opened. Check payment status before paying again. [wallet-called]';
  if (trace.step === 'blockhash-ok') return 'A Solana blockhash was prepared. [blockhash-ok]';
  return 'Payment stopped. [' + trace.step + ']';
}

function claimScanPayment(storage, key) {
  const open = flightsFor(storage);
  if (open.has(key)) return null;
  const name = key + ':guard';
  let held = null;
  try { held = storage.getItem(name); } catch { return null; }
  if (typeof held === 'string') {
    const at = Number(held.split('.')[0]);
    if (Number.isFinite(at) && Date.now() - at < PAYMENT_GUARD_MS) return null;
  }
  const token = Date.now() + '.' + crypto.randomUUID();
  try {
    storage.setItem(name, token);
    if (storage.getItem(name) !== token) return null;
  } catch { return null; }
  open.add(key);
  return token;
}

function releaseScanPayment(storage, key, token) {
  flightsFor(storage).delete(key);
  try { if (storage.getItem(key + ':guard') === token) storage.removeItem(key + ':guard'); }
  catch { /* The pending marker remains the durable double-spend guard. */ }
}

function rejectWallet(storage, key, traces, previousSignature, error) {
  const code = walletErrorCode(error);
  const cancelled = code === '4001';
  const uncertain = !cancelled && error?.uncertain !== false;
  const signature = uncertain && isSignature(error?.signature) ? error.signature : undefined;
  try {
    if (uncertain) {
      if (signature) storage.setItem(key, signature);
      storage.setItem(key + ':submittedAt', String(Date.now()));
    } else {
      if (previousSignature) storage.setItem(key, previousSignature);
      else storage.removeItem(key);
      storage.removeItem(key + ':submittedAt');
    }
  } catch { /* The pending marker still prevents resending. */ }
  // Wallet errors may contain provider URLs or request details. Persist only bounded status codes.
  const text = cancelled ? 'Payment cancelled in your wallet. No payment was approved.'
    : uncertain ? 'Payment could not be confirmed. Check the saved payment and your wallet activity before trying again.'
    : 'No payment was sent. Check the selected wallet and reopen checkout.';
  recordScanPaymentStep(traces, 'wallet-error:' + code, text);
  return Object.assign(Error(text + ' [wallet-error:' + code + ']'), { code: cancelled ? 4001 : code, uncertain, signature });
}

function sessionTraces(explicit) {
  if (explicit) return explicit;
  try { return globalThis.sessionStorage || null; } catch { return null; }
}

/** @param {{order:any,blockhash:string,simulated:string,submit:(signed:string)=>Promise<string>,provider:any,storage:any,traceStorage?:any,stillCurrent:()=>boolean,previousSignature?:string}} input */
export async function approveScanPayment({ order, blockhash, simulated, submit, provider, storage, traceStorage, stillCurrent, previousSignature = undefined }) {
  const key = scanPaymentAttemptKey(order);
  const traces = sessionTraces(traceStorage);
  let claimed = null;
  let armed = false;
  try {
    if (!stillCurrent() || providerAddress(provider) !== order.wallet) throw Error('The signed-in wallet changed. Reopen checkout.');
    const transaction = buildScanPayment(order, blockhash);
    const prior = storage.getItem(key);
    if (previousSignature !== undefined) {
      if (prior !== previousSignature || !isSignature(previousSignature)) {
        throw Error('The saved payment attempt changed. Check payment status again.');
      }
    } else if (prior) {
      throw Error('This payment may already have been submitted. Check payment status before doing anything else.');
    }
    claimed = claimScanPayment(storage, key);
    if (!claimed) throw Error('This payment may already have been submitted. Check payment status before doing anything else.');
    if (previousSignature !== undefined) storage.setItem(key + ':superseded:' + previousSignature, previousSignature);
    // Persist before opening the wallet; an app switch or a dropped provider response might hide a successful submission.
    storage.setItem(key + ':submittedAt', String(Date.now()));
    storage.setItem(key, 'pending');
    armed = true;
    setWalletPaymentApproving(true);
    recordScanPaymentStep(traces, 'wallet-called');
    const rememberSignature = value => {
      storage.setItem(key, value);
      storage.setItem(key + ':submittedAt', String(Date.now()));
    };
    // Keep the explicit review button's user activation for mobile wallet apps.
    let signature;
    try {
      const result = await approveWalletTransaction({
        transaction, simulated, provider, stillCurrent, submit, onSubmitting: rememberSignature,
      });
      signature = result.signature;
    } catch (error) { throw rejectWallet(storage, key, traces, previousSignature, error); }
    // A send-only provider may have already broadcast even if storage is now unavailable.
    try { rememberSignature(signature); } catch { /* The pending marker still prevents a resend. */ }
    try { traces?.removeItem?.(SCAN_PAYMENT_TRACE_KEY); } catch { /* Diagnostic only. */ }
    return signature;
  } finally {
    if (armed) setWalletPaymentApproving(false);
    if (claimed) releaseScanPayment(storage, key, claimed);
  }
}
