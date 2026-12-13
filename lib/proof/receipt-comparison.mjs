import { isMintAddress } from './mint-quick-check.mjs';
import { PRODUCTION_ORIGIN } from './site-origins.mjs';
import { readVerdictSnapshot, verdictArchiveId } from './verdict-receipt.mjs';

const checkNames = {
  lp: 'Liquidity ownership',
  top10: 'Top 10 token accounts',
  mint: 'Mint authority',
  freeze: 'Freeze authority',
  creator: 'Creator holding',
  token2022: 'Token-2022',
  early: 'Early-block buyers',
  holders: 'Holder count',
};

const measuredLabels = new Set(['Clean', 'Concern', 'Watch', 'Info']);

export function snapshotFromReceipt(mint, input) {
  if (typeof input !== 'string' || input.length > 512) return null;
  const text = input.trim();
  if (verdictArchiveId.test(text)) return text;
  if (!text.startsWith('/receipt/') && !text.startsWith('https://')) return null;
  try {
    const url = new URL(text, PRODUCTION_ORIGIN);
    if (url.pathname !== '/receipt/' + mint || url.username || url.password || url.hash) return null;
    const keys = [...url.searchParams.keys()];
    const id = url.searchParams.get('snapshot');
    return keys.length === 1 && keys[0] === 'snapshot' && id && verdictArchiveId.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function validReceiptComparisonQuery(mint, params) {
  if (!isMintAddress(mint) || !verdictArchiveId.test(params.get('before') ?? '')) return false;
  const keys = [...params.keys()];
  return keys.length === 1 && keys[0] === 'before' ||
    keys.length === 2 && keys.includes('before') && keys.includes('after') && (params.get('after')?.length ?? 0) <= 512;
}

function checksById(model) {
  const checks = Array.isArray(model.checks) ? model.checks : [];
  const mintProof = checks.find(row => row?.id === 'token2022' && !row.thirdParty &&
    row.href === 'https://solscan.io/account/' + model.mint && row.source === 'getAccountInfo' &&
    /^finalized slot \d+$/.test(row.asOf ?? ''));
  return new Map(checks.filter(row => row?.id && row.title).map(row => {
    const id = row.thirdParty && row.id === 'third-party' ? row.id + ':' + row.title : row.id;
    // Older receipts carried the shared mint-account citation only on the Token-2022 row.
    const sameMintRead = mintProof && (id === 'mint' || id === 'freeze') &&
      row.label === 'Clean' && /authority: Revoked$/.test(row.title) && !row.href && !row.source;
    return [id, sameMintRead ? { ...row, href: mintProof.href, source: mintProof.source, asOf: mintProof.asOf } : row];
  }));
}

function isMeasured(row) {
  return row && row.measured !== false && !row.thirdParty && measuredLabels.has(row.label);
}

function scopeDiffers(before, after) {
  return (before.source ?? null) !== (after.source ?? null) ||
    // LP, creator and launch-window checks may refer to different accounts or anchors.
    (['lp', 'creator', 'early'].includes(before.id) && (before.href ?? null) !== (after.href ?? null));
}

export function compareReceiptModels(first, second) {
  const receipts = [first, second].sort((a, b) => Date.parse(a.model.observedAt) - Date.parse(b.model.observedAt));
  const [before, after] = receipts.map(entry => checksById(entry.model));
  const changes = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(id);
    const current = after.get(id);
    const scopeChanged = previous && current && scopeDiffers(previous, current);
    if (previous && current && !scopeChanged && previous.label === current.label &&
      previous.title === current.title && Boolean(isMeasured(previous)) === Boolean(isMeasured(current))) continue;
    const kind = !isMeasured(previous) || !isMeasured(current) ? 'Coverage changed'
      : scopeChanged ? 'Evidence scope changed' : 'Finding changed';
    const check = previous || current;
    changes.push({
      id,
      name: Object.hasOwn(checkNames, check.id) ? checkNames[check.id] : 'Third-party observation',
      kind,
      before: previous || null,
      after: current || null,
    });
  }
  return { receipts, changes };
}

export async function readReceiptComparison(store, mint, firstId, secondId) {
  if (!isMintAddress(mint) || !verdictArchiveId.test(firstId) || !verdictArchiveId.test(secondId) || firstId === secondId) return null;
  const [first, second] = await Promise.all([
    readVerdictSnapshot(store, mint, firstId),
    readVerdictSnapshot(store, mint, secondId),
  ]);
  return first && second ? compareReceiptModels({ id: firstId, model: first }, { id: secondId, model: second }) : null;
}
