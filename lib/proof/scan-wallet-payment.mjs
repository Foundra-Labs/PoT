import { Buffer } from 'buffer';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { decode58 } from './core.mjs';
import { providerAddress, setWalletPaymentApproving, walletProviders } from './wallet-session-client.mjs';

export function scanWalletChoices(scope, wallet) {
  if (!wallet) return [];
  return walletProviders(scope).filter(({ provider }) =>
    typeof provider.signAndSendTransaction === 'function' &&
    typeof provider.canSend === 'function' && provider.canSend(wallet) &&
    providerAddress(provider) === wallet);
}

// Only the exact saved amount, payee, reference, and memo enter the transaction.
export function buildScanPayment(order, blockhash) {
  if (!order || !['single', 'monthly'].includes(order.plan) || order.wallet === order.treasury ||
      !Number.isSafeInteger(order.lamports) || order.lamports <= 0 || typeof blockhash !== 'string' ||
      decode58(blockhash).length !== 32) throw Error('The saved payment is invalid.');
  const wallet = new PublicKey(order.wallet), treasury = new PublicKey(order.treasury), reference = new PublicKey(order.reference);
  const transfer = SystemProgram.transfer({ fromPubkey: wallet, toPubkey: treasury, lamports: order.lamports });
  transfer.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
  const memo = new TransactionInstruction({ programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    keys: [], data: Buffer.from('POT-ORDER:' + order.reference, 'utf8') });
  return new Transaction({ feePayer: wallet, recentBlockhash: blockhash }).add(memo, transfer);
}

export function scanPaymentAttemptKey(order) { return 'pot-scan-payment-attempt-v1:' + order.wallet + ':' + order.reference; }

export const SCAN_PAYMENT_TRACE_KEY = 'pot-scan-payment-trace-v1';
export const SCAN_BLOCKHASH_REFRESH_MS = 30_000;
export const SCAN_BLOCKHASH_MAX_AGE_MS = 50_000;
const PAYMENT_GUARD_MS = 120_000;
const TRACE_STEP = /^(blockhash-ok|wallet-called|wallet-error:[A-Za-z0-9_.:-]{1,32})$/;
const flights = new WeakMap();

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

export function sanitizeWalletError(error) {
  const raw = error?.code;
  const codeText = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  const code = /^[A-Za-z0-9_.:-]{1,32}$/.test(codeText) ? codeText : 'unknown';
  return { code, message: sanitizeText(error?.message, 120) };
}

export function walletFailureMessage(error, cancelled) {
  const { code, message } = sanitizeWalletError(error);
  const base = cancelled
    ? 'Payment cancelled in your wallet. No payment was approved.'
    : 'Payment could not be confirmed. Check the saved payment and your wallet activity before trying again.';
  return base + ' (' + (message ? code + ': ' + message : code) + ') [wallet-error:' + code + ']';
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
  const cancelled = error?.code === 4001;
  if (cancelled) {
    if (previousSignature) storage.setItem(key, previousSignature);
    else storage.removeItem(key);
  }
  const text = walletFailureMessage(error, cancelled);
  recordScanPaymentStep(traces, 'wallet-error:' + sanitizeWalletError(error).code, text);
  return Error(text);
}

function sessionTraces(explicit) {
  if (explicit) return explicit;
  try { return globalThis.sessionStorage || null; } catch { return null; }
}

/** @param {{order:any,blockhash:string,provider:any,storage:any,traceStorage?:any,stillCurrent:()=>boolean,previousSignature?:string}} input */
export async function approveScanPayment({ order, blockhash, provider, storage, traceStorage, stillCurrent, previousSignature = undefined }) {
  const key = scanPaymentAttemptKey(order);
  const traces = sessionTraces(traceStorage);
  let claimed = null;
  let armed = false;
  try {
    if (!stillCurrent() || providerAddress(provider) !== order.wallet) throw Error('The signed-in wallet changed. Reopen checkout.');
    const transaction = buildScanPayment(order, blockhash);
    const prior = storage.getItem(key);
    if (previousSignature !== undefined) {
      if (prior !== previousSignature || typeof previousSignature !== 'string' || decode58(previousSignature).length !== 64) {
        throw Error('The saved payment attempt changed. Check payment status again.');
      }
    } else if (prior) {
      throw Error('This payment may already have been submitted. Check payment status before doing anything else.');
    }
    claimed = claimScanPayment(storage, key);
    if (!claimed) throw Error('This payment may already have been submitted. Check payment status before doing anything else.');
    if (previousSignature !== undefined) storage.setItem(key + ':superseded:' + previousSignature, previousSignature);
    // Persist before opening the wallet; an app switch or a dropped provider response might hide a successful submission.
    storage.setItem(key, 'pending');
    armed = true;
    setWalletPaymentApproving(true);
    recordScanPaymentStep(traces, 'wallet-called');
    // The provider call itself is synchronous. Awaiting anything before it loses the tap on mobile wallets.
    let walletResult;
    try { walletResult = provider.signAndSendTransaction(transaction); }
    catch (error) { throw rejectWallet(storage, key, traces, previousSignature, error); }
    let resolved;
    try { resolved = await walletResult; }
    catch (error) { throw rejectWallet(storage, key, traces, previousSignature, error); }
    const signature = resolved?.signature ?? resolved;
    let signatureBytes = null;
    try { if (typeof signature === 'string') signatureBytes = decode58(signature); } catch { signatureBytes = null; }
    if (!signatureBytes || signatureBytes.length !== 64) {
      const text = 'Payment could not be confirmed. Check the saved payment and your wallet activity before trying again. [wallet-error:unknown]';
      recordScanPaymentStep(traces, 'wallet-error:unknown', text);
      throw Error(text);
    }
    try { storage.setItem(key, signature); } catch { /* The pending marker still prevents a resend. */ }
    try { traces?.removeItem?.(SCAN_PAYMENT_TRACE_KEY); } catch { /* Diagnostic only. */ }
    return signature;
  } finally {
    if (armed) setWalletPaymentApproving(false);
    if (claimed) releaseScanPayment(storage, key, claimed);
  }
}
