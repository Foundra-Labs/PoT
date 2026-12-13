import { isMintAddress } from './mint-quick-check.mjs';

export const fundingWindowSeconds = 86_400;
export const fundingRowLimit = 16;
export const launchReceiptAccessMs = 15 * 60_000;
const system = '11111111111111111111111111111111';
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const maxLamports = (1n << 64n) - 1n;

export const launchReceiptKey = mint => 'alpha-launch-receipt:v1:' + mint;

function units(value) {
  const text = Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !/^[1-9]\d{0,19}$/.test(text)) return null;
  const n = BigInt(text);
  return n <= maxLamports ? n : null;
}

export function findLaunchBuyer(receipt, mint, wallet, now = Date.now()) {
  if (!isMintAddress(mint) || !isMintAddress(wallet) || receipt?.kind !== 'receipt' || receipt.mint !== mint ||
      !Array.isArray(receipt.buyers)) return null;
  const age = now - Date.parse(receipt.checkedAt);
  if (!Number.isFinite(age) || age < 0 || age >= launchReceiptAccessMs) return null;
  const buyer = receipt.buyers.find(row => row?.wallet === wallet);
  const buy = buyer?.buy;
  if (!signature.test(buy?.signature ?? '') || !Number.isSafeInteger(buy.slot) || buy.slot <= 0 ||
      !Number.isFinite(Date.parse(buy.time))) return null;
  return { wallet, buy };
}

/** Extract the largest directly observed inbound system transfer before the buy.
 * Nothing here establishes who controls either wallet or how the credited SOL was spent.
 */
export function buildLaunchFunding(mint, buyer, page, now = Date.now()) {
  const end = Math.floor(Date.parse(buyer?.buy?.time) / 1000);
  const from = end - fundingWindowSeconds;
  if (!isMintAddress(mint) || !isMintAddress(buyer?.wallet) || !signature.test(buyer?.buy?.signature ?? '') ||
      !Number.isSafeInteger(buyer?.buy?.slot) || buyer.buy.slot <= 0 || !Number.isSafeInteger(end) ||
      end <= fundingWindowSeconds || end > Math.floor(now / 1000) ||
      !Array.isArray(page?.data) || page.data.length > fundingRowLimit) return { kind: 'unavailable' };

  let largest = null, largestLamports = 0n;
  const seen = new Set();
  for (const tx of page.data) {
    const id = tx?.transaction?.signatures?.[0], message = tx?.transaction?.message;
    if (typeof id !== 'string' || !signature.test(id) || seen.has(id) || tx.meta?.err !== null ||
        !Number.isSafeInteger(tx.slot) || tx.slot <= 0 || tx.slot >= buyer.buy.slot ||
        !Number.isSafeInteger(tx.blockTime) || tx.blockTime < from || tx.blockTime > end ||
        !Array.isArray(message?.accountKeys) || !Array.isArray(message.instructions)) return { kind: 'unavailable' };
    seen.add(id);
    const signers = new Set(message.accountKeys.filter(row => row?.signer === true).map(row => row.pubkey));
    for (const ix of message.instructions) {
      const info = ix?.parsed?.info;
      if (ix?.programId !== system || ix.parsed?.type !== 'transfer' || info?.destination !== buyer.wallet ||
          !isMintAddress(info.source) || info.source === buyer.wallet || !signers.has(info.source)) continue;
      const amount = units(info.lamports);
      if (!amount || amount < largestLamports || (amount === largestLamports && largest && tx.slot <= largest.slot)) continue;
      largestLamports = amount;
      largest = { sender:info.source, signature:id, slot:tx.slot, lamports:amount.toString(),
        time:new Date(tx.blockTime * 1000).toISOString() };
    }
  }
  return {
    kind:'funding', mint, wallet:buyer.wallet, buy:buyer.buy, from:new Date(from * 1000).toISOString(),
    through:new Date(end * 1000).toISOString(), checkedAt:new Date(now).toISOString(), transactionsRead:seen.size,
    moreTransactions:Boolean(page.paginationToken) || seen.size === fundingRowLimit, payment:largest,
  };
}

export async function loadLaunchFunding(store, mint, buyer, reserve, scan, now = Date.now) {
  const key = 'alpha-launch-funding:v1:' + mint + ':' + buyer.wallet + ':' + buyer.buy.signature;
  const fresh = entry => entry?.result?.kind === 'funding' && now() < entry.until;
  let entry = await store.getState(key);
  if (fresh(entry)) return entry.result;
  const lock = key + ':lock', owner = crypto.randomUUID();
  if (!await store.acquire(lock, owner, 12)) return { kind:'busy' };
  try {
    entry = await store.getState(key);
    if (fresh(entry)) return entry.result;
    await reserve();
    const result = await scan();
    if (result.kind === 'funding') await store.putState(key, { result, until:now() + launchReceiptAccessMs });
    return result;
  } finally { await store.release(lock, owner); }
}
