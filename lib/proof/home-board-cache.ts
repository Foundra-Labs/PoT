import type { BoardId, HomeBoard } from './home-boards';
import { moverWindow, overviewTargetFromSearch } from './token-overview.mjs';

export type FeedId = BoardId | 'openings' | 'transfers' | 'deep';
export const publicBoards = new Map<string, HomeBoard>();

// Directory labels update every six hours. Published deep reports are archival.
const maxAgeSeconds: Record<FeedId, number> = {
  buying: 60, movers: 60, kols: 21600, launches: 900,
  openings: 180, transfers: 900, deep: Infinity,
};

export function freshThrough(id: FeedId, asOf: number) {
  return (asOf + maxAgeSeconds[id]) * 1000;
}

export function listedMover(target: {network: string; mint: string; pool: string}, range: string) {
  if (!moverWindow(range)) return;
  const key = 'movers&window=' + range;
  const snapshots = [publicBoards.get(key), publicBoards.get(key + '&side=decliners')]
    .filter((board): board is HomeBoard => !!board).sort((a,b) => b.asOf-a.asOf);
  for (const snapshot of snapshots) {
    const row = snapshot.rows.find(item => {
      const link = overviewTargetFromSearch(item.href.split('?')[1] || '');
      return link && link.network === target.network && link.pool === target.pool && link.mint === target.mint;
    });
    if (row) return {name: row.name, symbol: row.symbol, change: row.change, asOf: row.observedAt ?? snapshot.asOf};
  }
}
