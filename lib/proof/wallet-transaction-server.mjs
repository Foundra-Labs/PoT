import { Buffer } from 'buffer';
import { ACCOUNT_SIZE, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PACKET_DATA_SIZE, Transaction } from '@solana/web3.js';
import { encode58 } from './core.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { buildPricingTransaction } from './pricing-payment.mjs';
import { quoteStillOpen, usdcAccountFor } from './pricing.mjs';
import { TOKEN_PROGRAMS } from './wallet.mjs';
import { buildRevokeTransaction } from './wallet-health.mjs';

export class WalletRequestError extends Error {
  constructor(message, status = 400, notSubmitted = true) {
    super(message);
    this.status = status;
    this.notSubmitted = notSubmitted;
  }
}

const unsigned = { requireAllSignatures: false, verifySignatures: false };
const confirmed = { commitment: 'confirmed' };
const pending = () => new WalletRequestError('This order may already have a payment. Check its status before paying again.', 409, false);
const changed = () => new WalletRequestError('This request no longer matches your checkout. Reopen it and review the details.', 409);

function readTransaction({ transaction, action }) {
  try {
    if (typeof transaction !== 'string' || transaction.length > Math.ceil(PACKET_DATA_SIZE / 3) * 4) throw Error();
    const bytes = Buffer.from(transaction, 'base64');
    if (bytes.length > PACKET_DATA_SIZE || bytes[0] !== 1 || bytes.toString('base64') !== transaction) throw Error();
    const tx = Transaction.from(bytes);
    if (!tx.recentBlockhash || tx.signatures.length !== 1 || !tx.feePayer ||
        (action === 'simulate' ? tx.signature !== null : !tx.signature || !tx.verifySignatures())) throw Error();
    return tx;
  } catch {
    throw new WalletRequestError('Could not verify this wallet transaction. Reopen the request.');
  }
}

// Use only the blockhash and, for submission, the wallet signature from the
// received transaction. Reconstruct everything else from the order or chain.
async function expectedTransaction(input, order, blockhash, rpc) {
  if (input.kind === 'revoke') {
    const { wallet, account, delegate } = input;
    if (![wallet, account, delegate].every(isMintAddress)) throw new WalletRequestError('Invalid token approval.');
    const { value } = await rpc('getAccountInfo', [account, { ...confirmed, encoding: 'jsonParsed' }]);
    const info = value?.data?.parsed?.info;
    if (!TOKEN_PROGRAMS.includes(value?.owner) || info?.owner !== wallet || info.delegate !== delegate ||
        !/^[1-9]\d*$/.test(info.delegatedAmount?.amount || '')) {
      throw new WalletRequestError('This token approval changed. Refresh the wallet report.', 409);
    }
    const built = buildRevokeTransaction({ owner: wallet, tokenAccount: account, programId: value.owner, recentBlockhash: blockhash });
    return Transaction.from(Buffer.from(built.transaction, 'base64'));
  }
  if (order.asset === 'USDC' && order.usdcAccount !== usdcAccountFor(order.receiving)) throw changed();
  return buildPricingTransaction(order, blockhash);
}

async function accountRent(order, rpc) {
  if (order?.asset !== 'USDC') return 0;
  const destination = await rpc('getAccountInfo', [order.usdcAccount, {
    ...confirmed, encoding: 'base64', dataSlice: { offset: 0, length: 0 },
  }]);
  if (destination?.value?.owner === TOKEN_PROGRAM_ID.toBase58()) return 0;
  if (destination?.value === undefined) throw Error('Cannot read receiving token account.');
  const rent = await rpc('getMinimumBalanceForRentExemption', [ACCOUNT_SIZE, confirmed]);
  if (!Number.isSafeInteger(rent) || rent <= 0) throw Error('Unknown account rent.');
  return rent;
}

async function simulate(transaction, expected, order, rpc) {
  const { value } = await rpc('simulateTransaction', [transaction, {
    ...confirmed, encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false,
  }]);
  if (value?.err !== null) {
    const message = value?.err === 'BlockhashNotFound' ? 'The transaction expired. Reopen the request for a fresh quote.'
      : value?.err === 'InsufficientFundsForFee' ? 'This wallet needs more SOL for the network fee.'
      : 'The Solana simulation failed. Check your balance and network fees before trying again.';
    throw new WalletRequestError(message, 422);
  }
  const feeLamports = value.fee ?? (await rpc('getFeeForMessage', [expected.serializeMessage().toString('base64'), confirmed]))?.value;
  if (!Number.isSafeInteger(feeLamports) || feeLamports < 0) throw Error('Unknown network fee.');
  const potentialRentLamports = await accountRent(order, rpc);
  return { transaction, feeLamports, ...(potentialRentLamports ? { potentialRentLamports } : {}) };
}

// Also check payments made outside the browser (e.g. a Solana Pay link).
// Only the existing finalized receipt handlers can grant credits or access.
async function checkPayment(store, order, rpc) {
  const guard = 'wallet-submit:' + (order.id || order.reference);
  if (await store.first('SELECT 1 FROM leases WHERE name=? AND expires>unixepoch()', guard)) throw pending();
  const references = [order.reference];
  if (order.previous?.reference) references.push(order.previous.reference);
  for (const reference of references) {
    const rows = await rpc('getSignaturesForAddress', [reference, { ...confirmed, limit: 8 }]);
    if (!Array.isArray(rows)) throw Error('Payment history unavailable.');
    if (rows.length >= 8 || rows.some(row => !row?.err)) throw pending();
  }
  return guard;
}

/** order is loaded by the route from the signed-in account, never from request JSON. */
export async function handleWalletTransaction(input, order, store, rpc) {
  const tx = readTransaction(input);
  const expected = await expectedTransaction(input, order, tx.recentBlockhash, rpc);
  if (tx.signature) expected.addSignature(expected.feePayer, tx.signature);
  if (expected.serialize(unsigned).toString('base64') !== input.transaction) throw changed();

  const guard = order ? await checkPayment(store, order, rpc) : null;
  if (input.kind === 'pricing' && !quoteStillOpen(order)) throw changed();
  if (input.action === 'simulate') return simulate(input.transaction, expected, order, rpc);

  // Leave this lease in place even if the RPC response is lost. Do not
  // forward a second signed transaction while the first could still land.
  const owner = crypto.randomUUID();
  if (guard && !await store.acquire(guard, owner, 180)) throw pending();
  let signature;
  try {
    signature = await rpc('sendTransaction', [input.transaction, {
      encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0,
    }]);
  } catch (error) {
    // Solana explicitly refused preflight or signature verification before
    // broadcast. Timeouts and all other failures remain indeterminate.
    if (!['RPC_-32002', 'RPC_-32003'].includes(error?.code)) throw error;
    if (guard) await store.release(guard, owner);
    throw new WalletRequestError('Solana declined this transaction before submission. Request a fresh review.', 422);
  }
  if (signature !== encode58(tx.signature)) throw Error('Submission status unknown.');
  return { signature };
}
