const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isKind = value => value === 'wallet' || value === 'token';

/** @param {{ kind: 'wallet'|'token', address: string }} target */
export function lookupHref(target) {
  return isKind(target.kind) && ADDRESS.test(target.address) ? '/?case=' + target.kind + '&address=' + target.address : null;
}

/** @param {{ kind: 'wallet'|'token', address: string }} target */
export function reviewLookupHref(target) {
  const href = lookupHref(target);
  return href ? href + '&review=1' : null;
}

/** @param {string} search */
export function shouldReviewLookup(search) {
  return new URLSearchParams(search).get('review') === '1';
}

/** @returns {{ kind: 'wallet'|'token', address: string } | null} */
export function lookupFromSearch(search) {
  const params = new URLSearchParams(search);
  const kind = params.get('case'), address = params.get('address');
  if ((kind !== 'wallet' && kind !== 'token') || !address || !ADDRESS.test(address)) return null;
  return { kind, address };
}

export function relatedLookup(report, kind, address) {
  if (!isKind(kind) || !ADDRESS.test(address)) return false;
  if (kind === report.kind && address === report.address) return true;
  const events = [...(report.events || []), ...(report.positions || [])];
  if (events.some(row => (kind === 'token' ? row.mint : row.wallet) === address)) return true;
  const exits = [...(report.exitTransfers || []), ...(report.exitTrail?.routes || [])];
  if (kind === 'token') return exits.some(row => row.mint === address) || (report.flow?.flows || []).some(row => row.asset === address) || (report.flow?.transfers || []).some(row => row.asset === address);
  return (report.tokenTransfers || []).some(row => row.source === address || row.recipient === address)
    || (report.flow?.flows || []).some(row => row.wallet === address)
    || exits.some(row => row.recipient === address)
    || (report.flow?.transfers || []).some(row => row.source === address || row.destination === address)
    || (report.launches || []).some(row => row.creator === address || row.payer === address || row.signers?.includes(address))
    || (report.funding?.groups || []).some(row => row.source === address || row.wallets?.includes(address))
    || (report.tips || []).some(row => row.payer === address || row.recipient === address)
    || Boolean(report.receipt?.wallets?.includes(address));
}
