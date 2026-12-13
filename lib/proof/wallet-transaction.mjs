import { Buffer } from 'buffer';
import { Transaction } from '@solana/web3.js';
import { encode58 } from './core.mjs';
import { isSignature } from './scan-payment.mjs';
import { providerAddress } from './wallet-session-client.mjs';

const simulationFailed = 'Unable to simulate this transaction. Nothing was sent. Refresh the request and try again.';
const submissionUnknown = 'Submission could not be confirmed. Check your wallet activity before trying again.';
class SubmissionRejected extends Error {}

function unsignedBytes(transaction) {
  const bytes = transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
  if (transaction.signatures.length !== 1 || transaction.signature !== null) {
    throw Error('Expected one unsigned wallet transaction.');
  }
  return Buffer.from(bytes);
}

async function post(action, transaction, { kind, id, reference, wallet, account, delegate }) {
  const fallback = action === 'simulate' ? simulationFailed : submissionUnknown;
  let response, data;
  try {
    response = await fetch('/api/wallet-transaction', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'manual',
      signal: AbortSignal.timeout(20_000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, kind, id, reference, wallet, account, delegate, transaction }),
    });
    data = await response.json();
  } catch { throw Error(fallback); }
  if (!response.ok || data?.error) {
    const reason = typeof data?.error === 'string' ? data.error.trim().slice(0, 240) : '';
    if (action === 'simulate' && kind !== 'revoke' && response.status === 409 && data?.notSubmitted !== true) {
      throw approvalError(reason || 'This order may already be paid. Check its status before paying again.', true, 'check-payment');
    }
    if (action === 'submit' && response.status >= 400 && response.status < 500 && data?.notSubmitted === true) {
      throw new SubmissionRejected(reason || 'The request expired or changed. Nothing was sent.');
    }
    throw Error(reason || fallback);
  }
  return data;
}

export async function simulateWalletTransaction(transaction, intent) {
  const unsigned = unsignedBytes(transaction).toString('base64');
  const data = await post('simulate', unsigned, intent);
  const rent = data?.potentialRentLamports ?? 0;
  if (data?.transaction !== unsigned || !Number.isSafeInteger(data.feeLamports) || data.feeLamports < 0 ||
      !Number.isSafeInteger(rent) || rent < 0) throw Error(simulationFailed);
  return { transaction: unsigned, feeLamports: data.feeLamports, potentialRentLamports: rent };
}

export async function submitWalletTransaction(base64, intent) {
  const data = await post('submit', base64, intent);
  if (!isSignature(data?.signature)) throw Error(submissionUnknown);
  return data.signature;
}

function approvalError(message, uncertain = false, code = 'unknown', signature = undefined) {
  return Object.assign(Error(message), { uncertain, code, signature });
}

function walletError(error, mayHaveSent) {
  const raw = error?.code;
  if (raw === 4001 || raw === '4001') return approvalError('Cancelled in your wallet.', false, 4001);
  const code = Number.isSafeInteger(raw) || (typeof raw === 'string' && /^[A-Za-z0-9_.:-]{1,32}$/.test(raw)) ? raw : 'unknown';
  return approvalError(mayHaveSent ? submissionUnknown : 'Your wallet did not sign the transaction. Nothing was sent.', mayHaveSent, code);
}

function requireCurrent(provider, payer, stillCurrent) {
  try {
    if (payer && providerAddress(provider) === payer && stillCurrent() === true) return;
  } catch { /* A missing account or inaccessible request cannot authorize a send. */ }
  throw approvalError('The wallet or request changed. Reopen the request to review it again.');
}

/**
 * The review dialog already simulated the exact unsigned transaction. Invoke the
 * provider on the approval tap, before any await, so mobile wallets can open.
 * A successful result is a submission signature. The caller still checks finality.
 * @param {{provider:any, transaction:Transaction, simulated:string, stillCurrent:()=>boolean,
 *   submit:(signed:string)=>Promise<string>, onSubmitting?:(signature:string)=>void}} input
 * @returns {Promise<{signature:string}>}
 */
export async function approveWalletTransaction({ provider, transaction, simulated, stillCurrent, submit, onSubmitting }) {
  let bytes;
  try { bytes = unsignedBytes(transaction); }
  catch { throw approvalError(simulationFailed); }
  if (bytes.toString('base64') !== simulated) throw approvalError('This transaction changed since review. Nothing was sent.');
  const payer = transaction.feePayer?.toBase58();
  requireCurrent(provider, payer, stillCurrent);
  const canSign = typeof provider.signTransaction === 'function' && (!provider.canSign || provider.canSign(payer));
  if (!canSign) {
    if (typeof provider.signAndSendTransaction !== 'function' || (provider.canSend && !provider.canSend(payer))) {
      throw approvalError('This wallet cannot send the transaction. Connect a compatible Solana wallet.');
    }
    // A wallet that only signs and sends controls broadcast. Never retry this
    // path after a failed signing request or an ambiguous wallet response.
    let sent;
    try { sent = await provider.signAndSendTransaction(transaction); }
    catch (error) { throw walletError(error, true); }
    const signature = sent?.signature ?? sent;
    if (!isSignature(signature) || signature === '1'.repeat(64)) throw approvalError(submissionUnknown, true);
    return { signature };
  }

  // The provider may mutate its input in place. Keep the simulation snapshot
  // independent and verify the returned message and signature before sending.
  let result;
  try { result = await provider.signTransaction(transaction); }
  catch (error) { throw walletError(error, false); }
  requireCurrent(provider, payer, stillCurrent);
  let signature, signed;
  try {
    const returned = Transaction.from(result.serialize());
    if (!returned.signature || !returned.serializeMessage().equals(Transaction.from(bytes).serializeMessage())) {
      throw Error('Mismatched transaction.');
    }
    // serialize() checks every required signature against the exact message.
    signed = returned.serialize().toString('base64');
    signature = encode58(returned.signature);
  } catch { throw approvalError('The signed transaction did not match the request. Nothing was sent.'); }

  // Preserve the signature before broadcast so loss of the HTTP response does
  // not cause a second payment. Never send a different transaction on retry.
  try { onSubmitting?.(signature); }
  catch { throw approvalError('The transaction could not be saved. Nothing was sent.'); }
  try {
    if (await submit(signed) !== signature) throw Error(submissionUnknown);
  } catch (error) {
    if (error instanceof SubmissionRejected) throw approvalError(error.message, false, 'not-submitted');
    throw approvalError(submissionUnknown, true, 'submission-unknown', signature);
  }
  return { signature };
}
