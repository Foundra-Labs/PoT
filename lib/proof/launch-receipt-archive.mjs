import { isMintAddress } from './mint-quick-check.mjs';
import { canonicalJson, sha256 } from './store.mjs';

export const archiveSchema = 'proof-of-touch-launch-receipt/1';
export const launchArchiveId = /^[0-9a-f]{64}$/;
export const archiveByteLimit = 24_000;
const key = id => 'alpha-public-launch:v1:' + id;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

function validReceipt(receipt) {
  return receipt?.kind === 'receipt' && isMintAddress(receipt.mint) &&
    typeof receipt.checkedAt === 'string' && Number.isFinite(Date.parse(receipt.checkedAt)) &&
    Number.isSafeInteger(receipt.launch?.slot) && receipt.launch.slot > 0 &&
    typeof receipt.launch.signature === 'string' && signature.test(receipt.launch.signature) &&
    Number.isSafeInteger(receipt.transactionsRead) && receipt.transactionsRead >= 1 && receipt.transactionsRead <= 24 &&
    Array.isArray(receipt.buyers) && receipt.buyers.length <= 8;
}

export async function archiveLaunchReceipt(store, receipt) {
  if (!validReceipt(receipt)) return null;
  const payload = { schema: archiveSchema, network:'solana-mainnet', source:'Helius finalized address history', receipt };
  const canonical = canonicalJson(payload);
  if (new TextEncoder().encode(canonical).length > archiveByteLimit) return null;
  const id = await sha256(canonical);
  // One payload has one key. Repeated captures of other observations get new keys.
  await store.putState(key(id), payload);
  return id;
}

export async function verifyLaunchArchive(id, payload) {
  if (typeof id !== 'string' || !launchArchiveId.test(id) || payload?.schema !== archiveSchema ||
      payload.network !== 'solana-mainnet' || payload.source !== 'Helius finalized address history' ||
      !validReceipt(payload.receipt)) return false;
  const canonical = canonicalJson(payload);
  return new TextEncoder().encode(canonical).length <= archiveByteLimit && id === await sha256(canonical);
}

export async function readLaunchArchive(store, id) {
  if (typeof id !== 'string' || !launchArchiveId.test(id)) return null;
  const payload = await store.getState(key(id));
  return await verifyLaunchArchive(id,payload) ? { id, payload } : null;
}
