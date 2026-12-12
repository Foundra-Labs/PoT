import { decode58 } from './core.mjs';

export const retryExpiryBlocks = 200;

export function validRetrySignature(value) {
  return typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value)
    && decode58(value).length === 64;
}

// Used only after the owner has a signed receipt ID; a missing wallet reply
// cannot use this path. A signed recent-blockhash transaction cannot be
// refreshed without a different signature. The finalized-height margin
// exceeds Solana's recent-blockhash processing window.
export function classifyRetry(observed, sample) {
  const { height, status, references } = sample ?? {};
  if (!Number.isSafeInteger(height) || height <= 0 || !Array.isArray(references)
      || !Array.isArray(status?.value) || status.value.length !== 1) return 'unavailable';
  if (references.length || status.value[0] !== null) return 'check-payment';
  if (observed === null) return 'record';
  if (!Number.isSafeInteger(observed) || observed <= 0 || height < observed) return 'unavailable';
  return height - observed >= retryExpiryBlocks ? 'ready' : 'waiting';
}

export async function readRetrySnapshot(rpc, reference, signature, observedSlot = 0) {
  const opts = {timeoutMs:3500,signal:AbortSignal.timeout(6000)};
  const [height, status, references] = await Promise.all([
    rpc('getBlockHeight',[{commitment:'finalized',minContextSlot:observedSlot}],opts),
    rpc('getSignatureStatuses',[[signature],{searchTransactionHistory:true}],opts),
    rpc('getSignaturesForAddress',[reference,{commitment:'confirmed',limit:1,minContextSlot:observedSlot}],opts),
  ]);
  if (!Number.isSafeInteger(status?.context?.slot) || status.context.slot < observedSlot || status.context.slot <= 0) {
    throw Error('Solana payment history is not current enough.');
  }
  return {height,status,references,slot:status.context.slot};
}
