import { isMintAddress } from './mint-quick-check.mjs';
import { computeBudgetKind } from './scan-payment.mjs';
import { TOKEN_PROGRAMS } from './wallet.mjs';

/** Read the exact finalized receipt, then refresh only its token account. */
export async function readRevokeStatus(rpc, { owner, account, signature }) {
  let tx;
  try {
    tx = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
  } catch (error) {
    return { status: error?.code === 'NOT_AVAILABLE' ? 'pending' : 'unavailable' };
  }
  if (!tx) return { status: 'pending' };
  if (!Number.isSafeInteger(tx.slot) || tx.slot < 1 || !tx.meta || !Object.hasOwn(tx.meta, 'err')) return { status: 'unavailable' };
  const { transaction } = tx;
  if (transaction?.signatures?.[0] !== signature) return { status: 'mismatch' };
  if (tx.meta.err !== null) return { status: 'failed' };

  const keys = transaction.message?.accountKeys;
  const instructions = transaction.message?.instructions;
  if (!Array.isArray(keys) || !Array.isArray(instructions)) return { status: 'unavailable' };
  const payer = keys[0];
  const revoke = instructions.at(-1);
  const options = instructions.slice(0, -1).map(computeBudgetKind);
  if (payer?.pubkey !== owner || payer.signer !== true ||
      !keys.some(key => key?.pubkey === account && key.signer === false && key.writable === true) ||
      !TOKEN_PROGRAMS.includes(revoke?.programId) || revoke.parsed?.type !== 'revoke' ||
      revoke.parsed.info?.source !== account || revoke.parsed.info?.owner !== owner ||
      options.some(kind => kind !== 'limit' && kind !== 'price') || new Set(options).size !== options.length) {
    return { status: 'mismatch' };
  }

  const finalized = { status: 'finalized', slot: tx.slot, approval: 'unavailable' };
  let read;
  try {
    read = await rpc('getAccountInfo', [account, { encoding: 'jsonParsed', commitment: 'finalized', minContextSlot: tx.slot }]);
  } catch { return finalized; }
  const slot = read?.context?.slot;
  if (!Number.isSafeInteger(slot) || slot < tx.slot || !Object.hasOwn(read, 'value')) return finalized;
  const observed = { ...finalized, observedAt: new Date().toISOString() };
  if (read.value === null) return { ...observed, approval: 'closed' };
  const parsed = read.value?.data?.parsed;
  const info = parsed?.info;
  if (read.value?.owner !== revoke.programId || parsed?.type !== 'account' || !isMintAddress(info?.owner)) return finalized;
  if (info.owner !== owner) return { ...observed, approval: 'owner-changed' };
  const { delegate, delegatedAmount } = info;
  if (delegate == null && (delegatedAmount == null || delegatedAmount.amount === '0')) return { ...observed, approval: 'cleared' };
  if (isMintAddress(delegate) && delegatedAmount?.amount === '0') return { ...observed, approval: 'cleared' };
  if (isMintAddress(delegate) && typeof delegatedAmount?.amount === 'string' && /^[1-9]\d*$/.test(delegatedAmount.amount)) {
    return { ...observed, approval: 'active', delegate };
  }
  return finalized;
}
