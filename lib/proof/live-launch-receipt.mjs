import { isMintAddress } from './mint-quick-check.mjs';
import { readActivity } from './terminal.mjs';
import { summarizeLaunchTokenFlow } from './launch-token-flow.mjs';

export const launchRowLimit = 24;
export const NATIVE_SOL_MINT = 'So11111111111111111111111111111111111111112';

/** Wrapped SOL has no mint-creation transaction. */
export function nativeMintReceipt(mint) {
  if (mint !== NATIVE_SOL_MINT) return null;
  return { status: 'native', reason: 'no launch record for native SOL' };
}
const openingSlots = 25;
const programIds = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);
const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const hasOrder = x => Number.isSafeInteger(x.index) && x.index >= 0;
const later = (a, b) => a.slot > b.slot || (a.slot === b.slot && hasOrder(a) && hasOrder(b) && a.index > b.index);

function initializedMint(tx, mint) {
  const outer = tx.transaction.message.instructions;
  const inner = tx.meta.innerInstructions;
  const instructions = [...(Array.isArray(outer) ? outer : []),
    ...(Array.isArray(inner) ? inner.flatMap(group => Array.isArray(group?.instructions) ? group.instructions : []) : [])];
  return instructions.some(ix => programIds.has(ix?.programId) &&
    (ix.parsed?.type === 'initializeMint' || ix.parsed?.type === 'initializeMint2') &&
    ix.parsed?.info?.mint === mint);
}

const evidence = row => ({ signature: row.signature, slot: row.slot, index: row.index, time: row.time });

/** Unique buying wallets in slots 0–11. Null means the indexed sample did not cover them. */
export function launchSlotBars(buys, startSlot) {
  if (!Number.isSafeInteger(startSlot)) return null;
  const slots = Array.from({ length: 12 }, () => new Set());
  for (const row of buys || []) {
    if (!Number.isSafeInteger(row?.slot) || typeof row.wallet !== 'string') continue;
    const offset = row.slot - startSlot;
    if (offset < 0 || offset > 11) continue;
    slots[offset].add(row.wallet);
  }
  return slots.map(group => group.size);
}

function feePayer(tx) {
  const first = tx?.transaction?.message?.accountKeys?.[0];
  const pubkey = typeof first === 'string' ? first : first?.pubkey;
  return isMintAddress(pubkey) ? pubkey : null;
}

/** A bounded, finalized address-index sample, not a supply reconstruction. */
export function buildLiveLaunchReceipt(mint, page, now = Date.now(), decode = readActivity) {
  if (!isMintAddress(mint) || !Array.isArray(page?.data) || page.data.length > launchRowLimit) return { kind: 'unavailable' };
  const records = [], seen = new Set();
  let last = 0, lastIndex = -1;
  for (const tx of page.data) {
    const signature = tx?.transaction?.signatures?.[0];
    if (!signaturePattern.test(signature || '') || !tx.transaction?.message || tx.meta?.err !== null ||
        !Number.isSafeInteger(tx.slot) || tx.slot < last || !Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0 ||
        tx.blockTime > Math.floor(now / 1000)) return { kind: 'unavailable' };
    if (tx.slot === last && Number.isSafeInteger(tx.transactionIndex) && tx.transactionIndex < lastIndex) {
      return { kind: 'unavailable' };
    }
    last = tx.slot;
    lastIndex = Number.isSafeInteger(tx.transactionIndex) ? tx.transactionIndex : -1;
    if (seen.has(signature)) return { kind: 'unavailable' };
    seen.add(signature);
    records.push({ signature, tx, window: 'early' });
  }
  const births = records.filter(({tx}) => initializedMint(tx, mint));
  if (births.length !== 1) {
    const touches = records.filter(({tx}) => [tx.meta.preTokenBalances, tx.meta.postTokenBalances]
      .some(rows => Array.isArray(rows) && rows.some(row => row?.mint === mint)));
    return {
      kind:'no-anchor', transactionsRead:records.length, exactMintTouches:touches.length,
      references:touches.slice(0, 3).map(({signature,tx}) => ({signature,slot:tx.slot})),
    };
  }
  const [birth] = births;
  const start = birth.tx.slot;
  const createdAt = new Date(birth.tx.blockTime * 1000).toISOString();

  const bySignature = new Map(records.map(record => [record.signature, record.tx]));
  const events = decode(records, { mint }).events.filter(event => {
    const tx = bySignature.get(event.signature);
    const orderedAfterBirth = event.signature === birth.signature || later(event, {
      slot: start, index: birth.tx.transactionIndex,
    });
    return orderedAfterBirth && event.mint === mint && isMintAddress(event.wallet) && tx?.slot === event.slot &&
      event.slot >= start && Number.isFinite(event.amount) && event.amount > 0 && event.status === 'observed';
  });
  const perWallet = new Map(), exits = [];
  for (const event of events) {
    const buyer = perWallet.get(event.wallet);
    if (event.side === 'buy' && event.slot < start + openingSlots) {
      if (!buyer) perWallet.set(event.wallet, { wallet:event.wallet, buy:evidence(event), laterSale:null, laterDecrease:null });
    } else if (buyer && later(event, buyer.buy)) {
      if (event.side === 'sell' || event.side === 'send') exits.push(event);
      if (event.side === 'sell' && !buyer.laterSale) buyer.laterSale = evidence(event);
      if (event.side === 'send' && !buyer.laterDecrease) buyer.laterDecrease = evidence(event);
    }
  }
  const buyers = [...perWallet.values()];
  const buys = events.filter(row => row.side === 'buy' && row.slot < start + openingSlots);
  const moreTransactions = Boolean(page.paginationToken) || records.length === launchRowLimit;
  const creator = feePayer(birth.tx);
  const birthOrder = { slot: start, index: birth.tx.transactionIndex };
  const earlyWallets = new Map();
  if (creator) {
    for (const event of buys) {
      if (event.slot > start + 3 || event.wallet === creator || earlyWallets.has(event.wallet) || !later(event, birthOrder)) continue;
      earlyWallets.set(event.wallet, { wallet: event.wallet, signature: event.signature, slot: event.slot });
    }
  }
  return {
    kind:'receipt', mint, checkedAt:new Date(now).toISOString(), createdAt,
    creator,
    earlyBundle: creator ? { creator, slots: 3, buys: [...earlyWallets.values()] } : null,
    launch:{ signature:birth.signature, slot:start },
    openingSlots, throughSlot:last, transactionsRead:records.length,
    moreTransactions,
    slotBuys: moreTransactions ? null : launchSlotBars(buys, start),
    count:buyers.length, openingBuys:buys.length,
    tokenFlow:summarizeLaunchTokenFlow(mint, buys, exits, bySignature),
    laterSales:buyers.filter(row => row.laterSale).length,
    laterDecreases:buyers.filter(row => row.laterDecrease && !row.laterSale).length,
    buyers:buyers.slice(0, 8),
  };
}

export function createLaunchReceiptCache(now = Date.now) {
  const saved = new Map(), pending = new Map();
  return async (mint, load) => {
    const entry = saved.get(mint);
    if (entry && entry.until > now()) return entry.result;
    if (entry) saved.delete(mint);
    if (pending.has(mint)) return pending.get(mint);
    if (pending.size >= 8) return { kind:'unavailable' };
    const work = Promise.resolve().then(load).then(result => {
      if (result.kind === 'receipt' || result.kind === 'older' || result.kind === 'no-anchor') {
        saved.set(mint, { result, until:now() + 15 * 60_000 });
        if (saved.size > 96) saved.delete(saved.keys().next().value);
      }
      return result;
    }).finally(()=>pending.delete(mint));
    pending.set(mint,work);
    return work;
  };
}
