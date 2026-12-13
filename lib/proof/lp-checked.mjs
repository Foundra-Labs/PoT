/** True when this pool read can support an LP line. No Node imports; the page and the share card both use it. */
export function lpIsChecked(lp) {
  if (!lp?.status || lp.unavailable) return false;
  if (lpNftUnread(lp)) return false;
  return ['burned', 'locked', 'held', 'withdrawable', 'withdrawn'].includes(lp.status);
}

/** An LP-NFT position was not read. It is not a failed risk check and does not gate the verdict. */
export function lpNftUnread(row) {
  const blob = [row?.reason, row?.value].filter(value => typeof value === 'string').join(' ');
  return /liquidity positions are nfts|concentrated-liquidity pool \(nft positions\)/i.test(blob);
}

/** Shown on the tile and in Coverage so an NFT pool is not read as a verified lock. */
export const LP_LOCK_UNREAD = 'LP lock status not read for concentrated-liquidity pools';

export function coverageWithLp(coverage, lp) {
  const lines = Array.isArray(coverage) ? coverage.filter(line => typeof line === 'string' && line) : [];
  if (lpNftUnread(lp) && !lines.includes(LP_LOCK_UNREAD)) lines.push(LP_LOCK_UNREAD);
  return lines;
}
