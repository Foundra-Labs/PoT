/** True when this pool read can support an LP line. No Node imports; the page and the share card both use it. */
export function lpIsChecked(lp) {
  if (!lp?.status || lp.unavailable) return false;
  if (lpNftUnread(lp)) return false;
  return true;
}

/** An LP-NFT position was not read. It is not a failed risk check and does not gate the verdict. */
export function lpNftUnread(row) {
  const blob = [row?.reason, row?.value].filter(value => typeof value === 'string').join(' ');
  return /liquidity positions are nfts/i.test(blob);
}
