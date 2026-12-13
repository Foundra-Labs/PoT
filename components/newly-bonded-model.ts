import { hasPoolMetrics, MIN_SETUP_LIQUIDITY, rankSetup, type Bond, type BondFeed, type PoolSetup, type PoolSetupFeed } from '../lib/proof/newly-bonded';

export const LIVE_SETUP_MAX_AGE = 120;
type Feed = BondFeed | PoolSetupFeed;
const freshStamp = (at: unknown, now: number): at is number => typeof at === 'number' && Number.isFinite(at) &&
  at > 0 && at <= now + 30 && now - at <= LIVE_SETUP_MAX_AGE;

/** Current retrieval is required; a new range/query time cannot replace a Solana source watermark. */
export function liveSetupFeed(feed: Feed | undefined, failed: boolean | undefined, now: number): feed is Feed {
  return !failed && Number.isFinite(now) && !!feed && Array.isArray(feed.tokens) && freshStamp(feed.checkedAt, now) &&
    (!('sourceAsOf' in feed) || freshStamp(feed.sourceAsOf, now));
}

/** Scores describe activity only; indexed launches do not by themselves qualify. */
export function launchActivity(bond: Bond | PoolSetup, checkedAt: number) {
  const market = bond.market;
  const openedAt = 'createdAt' in bond ? bond.createdAt : bond.migratedAt;
  if (!bond.pool) return { reason: 'No exact pool observed' };
  if (!market || !hasPoolMetrics(market)) return { reason: 'Exact-pool data incomplete' };
  if (!openedAt || !Number.isFinite(openedAt) || openedAt <= 0) return { reason: 'Pool age unverified' };
  if (checkedAt - openedAt < 300) return { reason: 'Pool under 5m old' };
  const { liquidity, fdv, volume, buys, sells } = market;
  if (liquidity! < MIN_SETUP_LIQUIDITY) return { reason: 'Liquidity below $10K' };
  if (fdv! <= 0 || fdv! >= 1_000_000) return { reason: 'FDV outside scoring range' };
  if (volume! < 1_000) return { reason: '5m volume below $1K' };
  if (!Number.isSafeInteger(buys) || !Number.isSafeInteger(sells) || (buys ?? 0) <= 0 ||
      (sells ?? 0) <= 0 || (buys ?? 0) + (sells ?? 0) < 10) return { reason: 'Insufficient two-way 5m trades' };
  const rank = rankSetup(market, openedAt, checkedAt);
  return rank ? { rank } : { reason: 'Activity inputs did not qualify' };
}

export function applyLaunchAvoid<T>(rows: T[], hide: boolean, verdict: (row: T) => string) {
  const visible = rows.filter(row => verdict(row) !== 'avoid');
  return { shown: hide ? visible : rows, flagged: rows.length - visible.length };
}

/** Rankings are rebuilt from this response. Old ranks and persisted snapshots are never a fallback. */
export function liveSetupRows(feed: Feed | undefined, failed: boolean | undefined, ranked: boolean, now: number):
  ((Bond | PoolSetup) & { noScoreReason?: string })[] {
  if (!liveSetupFeed(feed, failed, now)) return [];
  const current = feed.tokens.filter(Boolean).map(bond => {
    const { rank, reason } = launchActivity(bond, feed.checkedAt);
    return { ...bond, rank, noScoreReason: reason };
  });
  if (!ranked) return current;
  return current.filter(bond => bond.rank).sort((a, b) => (b.rank?.score ?? 0) - (a.rank?.score ?? 0) ||
    (b.market?.liquidity ?? 0) - (a.market?.liquidity ?? 0) || a.mint.localeCompare(b.mint));
}
