import type { ScannerFeed, ScannerToken } from './token-scanner';
import type { HomeBoard, HomeRow } from './home-boards';
import { marketMovers } from './ranked-scan.mjs';
import { reportedCount, reportedRate } from './list-order.mjs';
import { tokenOverviewHref } from './token-overview.mjs';
import { rankedBuyerCoverage } from './buyer-coverage.mjs';

export type WireRange = 'm5' | 'h1' | 'h24';
export type MoverSide = 'gainers' | 'decliners';

export function poolMarketRow(token: ScannerToken, range: WireRange): HomeRow {
  const trades = token.txns?.[range];
  const total = reportedCount(trades?.buys, trades?.sells);
  const share = reportedRate(trades?.buys, total);
  const volume = token.volume[range], liquidity = token.liquidity;
  const turnover = volume != null && volume >= 0 && liquidity != null && liquidity > 0 ? volume/liquidity : NaN;
  return {
    address: token.mint, mint: token.mint, symbol: token.symbol, name: token.name, icon: token.icon,
    href: tokenOverviewHref(token, undefined, range)!, sourceUrl: token.sourceUrl,
    observedAt: token.checkedAt, priceUsd: token.priceUsd ?? undefined,
    marketCap: token.marketCap ?? undefined, fdv: token.fdv ?? undefined, liquidity: liquidity ?? undefined,
    ageSeconds: token.createdAt && token.createdAt <= token.checkedAt ? token.checkedAt-token.createdAt : undefined,
    turnover: Number.isFinite(turnover) ? turnover : undefined,
    change: token.change[range] ?? undefined, change5m: token.change.m5 ?? undefined,
    change1h: token.change.h1 ?? undefined, change24h: token.change.h24 ?? undefined,
    volume: token.volume[range] ?? undefined, buys: trades?.buys ?? undefined, sells: trades?.sells ?? undefined,
    buyers: trades?.buyers ?? undefined, sellers: trades?.sellers ?? undefined,
    buyShare: share == null ? undefined : share * 100,
  };
}

export function marketBoard(feed: ScannerFeed, range: WireRange, source = 'Market scanner', side: MoverSide = 'gainers', options: { fallback?: boolean; rateLimited?: boolean; providerError?: string | null } = {}): HomeBoard {
  const now = Date.now() / 1000;
  if (!feed.checkedAt || now - feed.checkedAt > 120) throw Error('Market snapshot is delayed.');
  const selected = marketMovers(feed, now, 20, range, side);
  const rows = selected.map(t => poolMarketRow(t, range));
  const partial = Boolean(feed.partial) || Boolean(options.fallback);
  const buyerCoverage = rankedBuyerCoverage({
    checkedAt: feed.checkedAt, partial, poolsScanned: feed.poolsScanned, windowKey: range, rows: selected,
    shown: rows.length, qualified: rows.length, rateLimited: Boolean(options.rateLimited), providerError: options.providerError || null,
  });
  return {rows, asOf: feed.checkedAt, source, partial, buyerCoverage};
}
