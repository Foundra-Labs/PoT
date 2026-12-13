import { rankSetup } from './newly-bonded';

export const validationStart = Date.UTC(2026, 6, 7) / 1000;
export type HistoricalRow = [string, number, number, number, number, number, number, number, number, string];
export type Screen = { score: number; liquidity: number; buyShare: number; marketCap?: number };

export function scoredEntry([mint, at, fdv, liquidity, volume, priceChange, buys, sells, marketCap, outcome]: HistoricalRow) {
  // The exporter admits entries only at ages 300–360s; all satisfy the live age gate.
  const rank = rankSetup({ fdv, liquidity, volume, priceChange, buys, sells, marketCap }, at - 300, at);
  return rank ? [{ mint, at, score: rank.score, marketCap, liquidity, buyShare: 100 * buys / (buys + sells), outcome }] : [];
}
export type Setup = ReturnType<typeof scoredEntry>[number];
export function evaluate(entries: Setup[], rule: Screen) {
  const kept = entries.filter(e => e.score >= rule.score && e.liquidity >= rule.liquidity && e.buyShare >= rule.buyShare && e.marketCap >= (rule.marketCap ?? 0));
  const summarize = (rows: Setup[]) => {
    const hits = rows.filter(r => r.outcome === 'hit').length;
    const misses = rows.filter(r => r.outcome === 'miss').length;
    return { hits, misses, unknown: rows.length - hits - misses, rate: hits + misses ? hits / (hits + misses) : null };
  };
  return { baseline: summarize(entries), candidate: summarize(kept), kept };
}

export const previousScreen: Screen = { score: 60, liquidity: 25000, buyShare: 0, marketCap: 0 };

export function rateInterval(hits: number, misses: number) {
  const n = hits + misses;
  if (!n) return null;
  const p = hits / n, z = 1.96, denominator = 1 + z*z/n;
  const center = p + z*z/(2*n);
  const margin = z * Math.sqrt(p*(1-p)/n + z*z/(4*n*n));
  return { low: Math.max(0,(center-margin)/denominator), high: Math.min(1,(center+margin)/denominator) };
}

export function fitResearchScreen(entries: Setup[]) {
  const earlier = entries.filter(entry => entry.at < validationStart);
  const reference = evaluate(earlier, previousScreen).candidate;
  let best = previousScreen;
  let floor = rateInterval(reference.hits, reference.misses)?.low ?? 0;
  for (const score of [60,70,80]) {
    for (const liquidity of [25000,40000,50000]) {
      for (const marketCap of [0,100000,150000,250000]) {
        const screen = {score, liquidity, marketCap, buyShare: 0};
        const result = evaluate(earlier, screen).candidate;
        if (result.hits < reference.hits * 0.8 || result.hits + result.misses < 20) continue;
        const low = rateInterval(result.hits,result.misses)!.low;
        if (low > floor) { best = screen; floor = low; }
      }
    }
  }
  return best;
}
