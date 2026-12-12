import type { BoardId, HomeRow } from './home-boards';

export const boardSorts = {
  buying: { source: 'Source rank', buyers: 'Distinct buyers', buys: 'Buys', sells: 'Sells', net: 'Net buys', trades: 'Total trades' },
  movers: { source: 'Source rank', change: 'Price change', volume: 'Volume', liquidity: 'Liquidity', marketCap: 'Market cap', buyShare: 'Buy share', turnover: 'Volume / liquidity', trades: 'Total trades', buyers: 'Buyers', sellers: 'Sellers' },
  kols: { source: 'Source rank', name: 'Trader name', address: 'Wallet address' },
  launches: { source: 'Source rank', time: 'Launch time', marketCap: 'Market cap', name: 'Token name', event: 'Event type' },
} as const;

export function boardValue(row: HomeRow, metric: string): number | string | undefined {
  if (metric === 'net' || metric === 'trades') {
    if (!Number.isFinite(row.buys) || !Number.isFinite(row.sells)) return;
    return metric === 'net' ? row.buys! - row.sells! : row.buys! + row.sells!;
  }
  if (metric === 'name') return row.name || row.symbol || undefined;
  const value = row[metric as keyof HomeRow];
  return typeof value === 'string' && value.trim() || (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
}

export function orderBoard(rows: HomeRow[], board: BoardId, metric: string, ascending: boolean) {
  const ranked = rows.map((row, i) => ({ row, rank: i + 1 }));
  if (!Object.hasOwn(boardSorts[board], metric)) return ranked;
  return ranked.sort((a,b) => {
    if (metric === 'source') return (a.rank - b.rank) * (ascending ? 1 : -1);
    const x = boardValue(a.row, metric), y = boardValue(b.row, metric);
    if (x === undefined || y === undefined) return x === y ? a.rank - b.rank : x === undefined ? 1 : -1;
    const compare = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { sensitivity: 'base' });
    return compare * (ascending ? 1 : -1) || a.rank - b.rank;
  });
}

