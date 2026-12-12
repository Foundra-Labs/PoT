import {readActivity} from './terminal.mjs';
import {extractWalletActivity} from './wallet.mjs';

const parsed = {encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1};

export async function movementPage(read, wallet, mode, cursor) {
  if (mode !== 'address') {
    try {
      const page = await read('getTransactionsForAddress', [wallet, {
        ...parsed, transactionDetails: 'full', sortOrder: 'desc', limit: 25,
        filters: {status: 'succeeded', tokenAccounts: 'balanceChanged'},
        ...(cursor ? {paginationToken: cursor} : {}),
      }]);
      if (!Array.isArray(page?.data)) throw Error('Invalid index response');
      const records = page.data.map(tx => {
        const signature = tx?.transaction?.signatures?.[0];
        if (!signature || !tx.transaction.message || !tx.meta || tx.meta.err) throw Error('Incomplete index response');
        return {signature, tx};
      });
      const next = page.paginationToken || null;
      if (next && (typeof next !== 'string' || next === cursor)) throw Error('Invalid history cursor');
      return summarize(wallet, records, 'indexed', next, records.length);
    } catch (error) {
      if (mode === 'indexed' || cursor) throw error;
    }
  }
  const limit = 8;
  const list = await read('getSignaturesForAddress', [wallet, {commitment: 'finalized', limit, ...(cursor ? {before: cursor} : {})}]);
  if (!Array.isArray(list) || list.some(item => !item?.signature)) throw Error('Invalid signature list');
  const records = await Promise.all(list.filter(item => !item.err).map(async ({signature}) => {
    const tx = await read('getTransaction', [signature, parsed]);
    if (!tx?.meta || !tx.transaction?.message || tx.transaction.signatures?.[0] !== signature) throw Error('Incomplete transaction');
    return {signature, tx};
  }));
  const next = list.length === limit ? list.at(-1).signature : null;
  if (next && next === cursor) throw Error('History cursor did not advance');
  return summarize(wallet, records, 'address', next, list.length);
}

function summarize(wallet, records, mode, next, checked) {
  const {transfers} = extractWalletActivity(wallet, records);
  const {events} = readActivity(records, {wallet});
  return {transfers, events, mode, next, checked};
}

const wrappedSol = 'So11111111111111111111111111111111111111112';
export function movementGroups(wallet, sources) {
  const groups = new Map();
  function group(row) {
    if (!groups.has(row.signature)) groups.set(row.signature, {
      signature: row.signature, slot: row.slot, time: row.time, trades: new Map(), legs: new Map(), balances: new Map(),
    });
    return groups.get(row.signature);
  }
  for (const source of sources) {
    const occurrences = new Map();
    for (const row of source.transfers || []) {
      if (!row.signature || row.source === row.destination || (row.source !== wallet && row.destination !== wallet)) continue;
      const asset = row.asset === wrappedSol ? 'SOL' : row.asset;
      const key = [row.signature, row.source, row.destination, asset, row.amount].join('/');
      const occurrence = (occurrences.get(key) || 0) + 1;
      occurrences.set(key, occurrence);
      group(row).legs.set(key + '/' + occurrence, {...row, asset, side: row.source === wallet ? 'send' : 'receive', peer: row.source === wallet ? row.destination : row.source});
    }
    for (const row of source.events || []) {
      if (!row.signature || row.wallet !== wallet || !row.mint) continue;
      const entry = group(row);
      const target = row.side === 'buy' || row.side === 'sell' ? entry.trades : entry.balances;
      target.set(row.mint, {...row, asset: row.mint, peer: null});
    }
  }
  return Array.from(groups.values(), entry => {
    const transfers = Array.from(entry.legs.values()), trades = Array.from(entry.trades.values());
    const known = new Set([...transfers, ...trades].map(row => row.asset));
    const balances = Array.from(entry.balances.values()).filter(row => !known.has(row.asset));
    const tradeAssets = new Set(trades.flatMap(t => [t.asset, ...(t.quote ? [t.quote.asset === 'USDC' ? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' : t.quote.asset] : [])]));
    const settlement = transfers.filter(t => tradeAssets.has(t.asset));
    const rows = [...trades, ...transfers.filter(t => !tradeAssets.has(t.asset)), ...balances];
    return {signature: entry.signature, slot: entry.slot, time: entry.time, rows, settlement};
  }).filter(tx => tx.rows.length).sort((a,b) => (b.slot || 0) - (a.slot || 0) || (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0) || a.signature.localeCompare(b.signature));
}

export function tokenMovements(groups) {
  const assets = new Map();
  for (const tx of groups) {
    const seen = new Set();
    for (const row of tx.rows) {
      if (!row.asset || !['buy','sell','send','receive'].includes(row.side)) continue;
      const totals = assets.get(row.asset) || {mint:row.asset, buy:0, sell:0, send:0, receive:0, receipts:0, latest:0};
      totals[row.side] += row.amount;
      totals.receipts += seen.has(row.asset) ? 0 : 1;
      totals.latest = Math.max(totals.latest, tx.slot || 0);
      assets.set(row.asset, totals);
      seen.add(row.asset);
    }
  }
  return Array.from(assets.values()).sort((a,b) => b.receipts - a.receipts || b.latest - a.latest || a.mint.localeCompare(b.mint));
}
