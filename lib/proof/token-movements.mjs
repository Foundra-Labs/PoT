import { recipientSales } from './exit-trails.mjs';

// An observed swap belongs to this exact recipient and mint. An inferred swap
// or ordinary send must never bump a transfer into the observed-sell list.
const key = (wallet, mint) => wallet + ':' + mint;
export function highlightTokenMovements(transfers, events) {
  const sells = new Map();
  for (const event of events) {
    if (event.side !== 'sell' || event.status !== 'observed' || !event.wallet || !event.mint) continue;
    const id = key(event.wallet, event.mint), list = sells.get(id) || [];
    if (!sells.has(id)) sells.set(id, list);
    list.push(event);
  }
  return transfers.map(transfer => {
    const matches = recipientSales(transfer, sells.get(key(transfer.recipient, transfer.mint)) || [], Infinity);
    return { transfer, sale: matches[0] || null, salesCount: matches.length };
  });
}

export function orderTokenMovements(rows, sort = 'evidence') {
  return [...rows].sort((a, b) =>
    (sort === 'evidence' ? Number(Boolean(b.sale)) - Number(Boolean(a.sale)) : 0) ||
    (sort === 'amount' ? b.transfer.amount - a.transfer.amount : 0) ||
    b.transfer.slot - a.transfer.slot || (b.transfer.index ?? -1) - (a.transfer.index ?? -1) ||
    a.transfer.id.localeCompare(b.transfer.id));
}

export function movementDelay(delay) {
  if (delay === 0) return 'same recorded second';
  if (delay < 60) return delay + 's later';
  if (delay < 3600) return Math.floor(delay / 60) + 'm later';
  const minutes = Math.floor(delay % 3600 / 60);
  return Math.floor(delay / 3600) + 'h' + (minutes ? ' ' + minutes + 'm' : '') + ' later';
}
