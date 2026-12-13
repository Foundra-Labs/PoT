import { archiveLaunchReceipt, launchArchiveId } from './launch-receipt-archive.mjs';
import { readPublicCreatorFunding } from './creator-funding.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { launchReceiptAccessMs, launchReceiptKey } from './launch-funding.mjs';
import { buildLiveLaunchReceipt, launchRowLimit } from './live-launch-receipt.mjs';
import { readRpc } from './rpc-transport.mjs';
import { readTokenAccounts } from './token-account-read.mjs';

export function verifiedOpening(receipt, mint, now = Date.now(), maxAge = launchReceiptAccessMs) {
  const age = now - Date.parse(receipt?.checkedAt ?? '');
  if (receipt?.kind !== 'receipt' || receipt.mint !== mint || !Number.isFinite(age) || age < 0 || age >= maxAge ||
      !launchArchiveId.test(receipt.id ?? '') || !Number.isSafeInteger(receipt.count) || receipt.count <= 0 ||
      !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(receipt.buyers?.[0]?.buy?.signature ?? '')) return null;
  return { id:receipt.id, buyers:receipt.count, checkedAt:receipt.checkedAt };
}

export function creatorBalance(page) {
  const rows = page?.value;
  if (!Array.isArray(rows) || !Number.isSafeInteger(page?.context?.slot) || page.context.slot <= 0) return null;
  let total = 0n;
  let decimals = null;
  for (const row of rows) {
    const token = row?.account?.data?.parsed?.info?.tokenAmount;
    if (typeof token?.amount !== 'string' || !/^\d{1,20}$/.test(token.amount)) return null;
    if (!Number.isSafeInteger(token.decimals) || token.decimals < 0 || token.decimals > 18) return null;
    if (decimals === null) decimals = token.decimals;
    if (decimals !== token.decimals) return null;
    total += BigInt(token.amount);
  }
  return { amount: total.toString(), decimals: decimals ?? 0, slot: page.context.slot };
}

async function attachCreatorHolding(receipt, mint, endpoint) {
  if (!isMintAddress(receipt?.creator)) return receipt;
  try {
    const page = await readTokenAccounts(readRpc, 'getTokenAccountsByOwner', [receipt.creator, { mint }, { encoding: 'jsonParsed', commitment: 'finalized' }], {
      endpoints: [endpoint], signal: AbortSignal.timeout(2200), timeoutMs: 2000, maxAttempts: 1,
    });
    const balance = creatorBalance(page);
    receipt.creatorHolding = balance
      ? { wallet: receipt.creator, ...balance, href: 'https://solscan.io/account/' + receipt.creator }
      : { wallet: receipt.creator, unavailable: 'source unavailable' };
  } catch {
    receipt.creatorHolding = { wallet: receipt.creator, unavailable: 'source unavailable' };
  }
  return receipt;
}

async function withFunding(receipt, mint, endpoint, store) {
  if (receipt?.kind !== 'receipt') return receipt;
  const copy = { ...receipt };
  delete copy.creatorFunding;
  await attachCreatorFunding(copy, mint, endpoint, store);
  return copy;
}

async function attachCreatorFunding(receipt, mint, endpoint, store) {
  if (!isMintAddress(receipt?.creator) || typeof receipt.createdAt !== 'string') return receipt;
  try {
    const funding = await readPublicCreatorFunding({
      store,
      rpc: (method, params) => readRpc(method, params, {
        endpoints: [endpoint], signal: AbortSignal.timeout(1400), timeoutMs: 1200, maxAttempts: 1,
      }),
      tx: { launch: { mint, creator: receipt.creator }, payer: receipt.creator, time: receipt.createdAt },
    });
    if (funding?.status === 'ok' || funding?.status === 'unavailable') receipt.creatorFunding = funding;
  } catch {
    receipt.creatorFunding = { status: 'unavailable', reason: 'source unavailable' };
  }
  return receipt;
}

/** Shared source path for a visitor's lookup and the limited verified-example sampler. */
export async function getPublicLaunchReceipt(store, mint, endpoint, reserve, timeoutMs = 6000) {
  if (!endpoint) return { kind:'unavailable' };
  const key = launchReceiptKey(mint);
  const read = async () => {
    const saved = await store.getState(key);
    const age = Date.now() - Date.parse(saved?.checkedAt ?? '');
    return saved?.kind === 'receipt' && saved.mint === mint && saved.id && age >= 0 && age < launchReceiptAccessMs ? saved : null;
  };
  const prior = await read();
  if (prior) return withFunding(prior, mint, endpoint, store);
  const lease = key + ':lock', owner = crypto.randomUUID();
  if (!await store.acquire(lease, owner, 12)) return { kind:'busy' };
  let stored = null;
  try {
    const existing = await read();
    if (existing) stored = existing;
    else {
      await reserve();
      const data = await readRpc('getTransactionsForAddress', [mint, {
        transactionDetails:'full', encoding:'jsonParsed', maxSupportedTransactionVersion:1,
        sortOrder:'asc', commitment:'finalized', limit:launchRowLimit, filters:{status:'succeeded'},
      }],{ endpoints:[endpoint], signal:AbortSignal.timeout(timeoutMs + 500),timeoutMs,maxAttempts:1 });
      const receipt = buildLiveLaunchReceipt(mint,data);
      if (receipt.kind !== 'receipt') return receipt;
      await attachCreatorHolding(receipt, mint, endpoint);
      const archived = { ...receipt };
      delete archived.creatorFunding;
      try {
        const id = await archiveLaunchReceipt(store, archived);
        stored = id ? { ...archived, id } : archived;
        if (id) await store.putState(key, stored);
      } catch { stored = archived; }
    }
  } finally { await store.release(lease, owner); }
  return withFunding(stored, mint, endpoint, store);
}

/** Prefer a known verified receipt for a still-current pool. Probe at most two eligible mints per refresh. */
export async function attachVerifiedExample(snapshot, lookup, probe, now = Date.now) {
  if (snapshot.kind !== 'featured') return snapshot;
  const ordered = snapshot.picks;
  let selected = null;
  for (const pick of ordered) {
    const saved = await Promise.resolve().then(() => lookup(pick.mint)).catch(() => null);
    const proof = verifiedOpening(saved, pick.mint, now(), 3_600_000);
    if (proof) { selected = { ...pick, proof }; break; }
  }
  // Provider discovery and launch verification are separate. Failing to decode
  // an opening buy never removes the market cards or promotes an unverified one.
  if (!selected) {
    const candidates = ordered.filter(pick => pick.recentlyCreated).slice(0, 2);
    const settled = await Promise.allSettled(candidates.map(pick => Promise.resolve().then(() => probe(pick.mint))));
    for (let i = 0; i < settled.length; i++) {
      const result = settled[i];
      const pick = candidates[i];
      const proof = result.status === 'fulfilled' ? verifiedOpening(result.value, pick.mint, now()) : null;
      if (proof) { selected = { ...pick, proof }; break; }
    }
  }
  return selected ? { ...snapshot, picks:[selected,...ordered.filter(pick => pick.mint !== selected.mint)] } : snapshot;
}
