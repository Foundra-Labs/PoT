const u64Max = (1n << 64n) - 1n;

function rawTokenUnits(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  const raw = BigInt(value);
  return raw <= u64Max ? raw : null;
}

function mintBalances(rows, mint) {
  if (!Array.isArray(rows)) return null;
  const balances = new Map();
  for (const row of rows) {
    if (row?.mint !== mint) continue;
    const index = row.accountIndex;
    if (!Number.isSafeInteger(index) || index < 0 || balances.has(index)) return null;
    balances.set(index, row);
  }
  return balances;
}

/** Exact net balance delta for the mint over the wallet's reported token accounts. */
function walletDelta(tx, mint, wallet) {
  const pre = mintBalances(tx?.meta?.preTokenBalances, mint);
  const post = mintBalances(tx?.meta?.postTokenBalances, mint);
  if (!pre || !post) return null;
  let change = 0n, decimals = null;
  for (const index of new Set([...pre.keys(), ...post.keys()])) {
    const before = pre.get(index), after = post.get(index);
    // Without owner information on either existing side, assignment is ambiguous.
    if ((before && !before.owner) || (after && !after.owner)) return null;
    if (before?.owner !== wallet && after?.owner !== wallet) continue;
    // A reassigned account is not a balance change attributable to a trade.
    if (before && after && before.owner !== after.owner) return null;
    for (const row of [before, after]) {
      if (!row) continue;
      const precision = row.uiTokenAmount?.decimals;
      if (!Number.isInteger(precision) || precision < 0 || precision > 18 ||
          (decimals !== null && precision !== decimals)) return null;
      decimals = precision;
    }
    const start = before ? rawTokenUnits(before.uiTokenAmount?.amount) : 0n;
    const end = after ? rawTokenUnits(after.uiTokenAmount?.amount) : 0n;
    if (start === null || end === null) return null;
    change += end - start;
  }
  return decimals === null ? null : { change, decimals };
}

/** Aggregate only direction-consistent deltas, with per-bucket coverage. */
export function summarizeLaunchTokenFlow(mint, opening, exits, lookup) {
  if (opening.length === 0) return null;
  const buckets = {
    opening:{events:0, measured:0, total:0n},
    sales:{events:0, measured:0, total:0n},
    other:{events:0, measured:0, total:0n},
  };
  let decimals = null;
  for (const [rows, group] of [[opening, 'opening'], [exits, null]]) {
    for (const event of rows) {
      const bucket = buckets[group ?? (event.side === 'sell' ? 'sales' : 'other')];
      bucket.events++;
      const delta = walletDelta(lookup.get(event.signature), mint, event.wallet);
      if (!delta || (group === 'opening' ? delta.change <= 0n : delta.change >= 0n)) continue;
      if (decimals !== null && delta.decimals !== decimals) return null;
      decimals = delta.decimals;
      bucket.measured++;
      bucket.total += delta.change < 0n ? -delta.change : delta.change;
    }
  }
  if (decimals === null) return null;
  const result = item => ({
    units:item.measured > 0 || item.events === 0 ? item.total.toString() : null,
    measured:item.measured, events:item.events,
  });
  return { decimals, opening:result(buckets.opening), sales:result(buckets.sales), other:result(buckets.other) };
}
