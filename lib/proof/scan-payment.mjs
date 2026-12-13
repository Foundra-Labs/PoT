import { decode58 } from './core.mjs';
import { paymentAccountKeys } from './transaction-accounts.mjs';

function isEncoded(value, min, max, bytes) {
  if (typeof value !== 'string' || value.length < min || value.length > max ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  try { return decode58(value).length === bytes; } catch { return false; }
}

const isReference = value => isEncoded(value, 32, 44, 32);
export const isSignature = value => isEncoded(value, 64, 88, 64);

// Receipt hints apply only to the current wallet and its saved invoices.
export function scanPaymentStatusRequest(access, readAttempt, submitted) {
  const wallet = access?.wallet;
  const receiptHints = [];
  if (typeof wallet === 'string' && Array.isArray(access.orders)) {
    const seen = new Set();
    for (const order of access.orders.slice(0, 2)) {
      if (order?.wallet !== wallet || !isReference(order.reference) || seen.has(order.reference)) continue;
      seen.add(order.reference);
      const signature = submitted?.reference === order.reference ? submitted.signature : readAttempt(order);
      if (isSignature(signature)) receiptHints.push({reference: order.reference, signature});
    }
  }
  return { action: 'payment-status', ...(receiptHints.length ? { receiptHints } : {}) };
}

// Untrusted hints may guide a read, but never replace invoice matching or authorize a retry.
export function scanPaymentReceiptHints(input) {
  const hints = new Map();
  if (!Array.isArray(input) || input.length > 2) return hints;
  const duplicates = new Set();
  for (const item of input) {
    if (!isReference(item?.reference) || !isSignature(item?.signature)) continue;
    if (hints.has(item.reference)) duplicates.add(item.reference);
    hints.set(item.reference, item.signature);
  }
  for (const reference of duplicates) hints.delete(reference);
  return hints;
}

const systemProgram = '11111111111111111111111111111111';
const memoProgram = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const computeBudgetProgram = 'ComputeBudget111111111111111111111111111111';

/** SetComputeUnitLimit and SetComputeUnitPrice only. Any other ComputeBudget instruction is "other". */
export function computeBudgetKind(ix) {
  const program = typeof ix?.programId === 'string' ? ix.programId : ix?.programId?.toBase58?.() || '';
  if (program !== computeBudgetProgram) return '';
  const type = typeof ix.parsed === 'string' ? ix.parsed : ix.parsed?.type;
  if (type === 'setComputeUnitLimit') return 'limit';
  if (type === 'setComputeUnitPrice') return 'price';
  if (type) return 'other';
  const first = budgetDiscriminator(ix.data);
  if (first === 2) return 'limit';
  if (first === 3) return 'price';
  return 'other';
}

/** jsonParsed leaves ComputeBudget data as base58. Byte 0 is the discriminator. */
function budgetDiscriminator(data) {
  if (typeof data === 'string') {
    try {
      const bytes = decode58(data);
      return bytes.length ? bytes[0] : undefined;
    } catch { return undefined; }
  }
  return data?.length ? data[0] : undefined;
}

// Invoked only with a finalized RPC result. Match the stored invoice, never client terms.
// Ambiguous account lists, including unresolved lookup tables, never count as paid.
export function matchesScanInvoice(tx, signature, order) {
  const msg = tx?.transaction?.message;
  const keys = paymentAccountKeys(tx);
  if (!msg || !keys || tx.transaction.signatures?.[0] !== signature || !Array.isArray(msg.instructions) ||
      !Number.isSafeInteger(order?.lamports) || order.lamports <= 0) return false;
  const recipient = keys.findIndex(k => k?.pubkey === order.treasury);
  if (recipient < 0 || keys[recipient].writable === false || order.wallet === order.treasury ||
      !keys.some(k => k?.signer === true && k.pubkey === order.wallet) ||
      !keys.some(k => k?.pubkey === order.reference) ||
      !(tx.meta.postBalances[recipient] - tx.meta.preBalances[recipient] >= order.lamports)) return false;
  let limits = 0;
  let prices = 0;
  let systemTransfers = 0;
  for (const ix of msg.instructions) {
    if (ix?.programId === memoProgram) continue;
    if (ix?.programId === systemProgram && ix.parsed?.type === 'transfer') { systemTransfers += 1; continue; }
    const budget = computeBudgetKind(ix);
    if (budget === 'limit') { limits += 1; continue; }
    if (budget === 'price') { prices += 1; continue; }
    return false;
  }
  if (systemTransfers !== 1 || limits > 1 || prices > 1) return false;
  const memos = msg.instructions.filter(ix => ix?.programId === memoProgram);
  const transfers = msg.instructions.filter(ix => ix?.programId === systemProgram && ix.parsed?.type === 'transfer' &&
    ix.parsed.info?.source === order.wallet && ix.parsed.info?.destination === order.treasury);
  return memos.length === 1 && memos[0].parsed === 'POT-ORDER:'+order.reference &&
    transfers.length === 1 && transfers[0].parsed.info.lamports === order.lamports;
}
