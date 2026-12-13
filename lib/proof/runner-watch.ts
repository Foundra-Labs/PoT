import type { Bond } from './newly-bonded';
import type { SetupRisk } from './setup-risk';

export const MAX_RUNNERS = 20;
export const MAX_RUNNER_OBSERVATIONS = 120;
export const RUNNER_STALE_SECONDS = 180;
export const RUNNER_MILESTONES = [250_000, 500_000, 1_000_000] as const;
export type RunnerMilestone = typeof RUNNER_MILESTONES[number];
export type RunnerMarket = NonNullable<Bond['market']>;
export type RunnerSource = 'DEX Screener' | 'GeckoTerminal' | 'Discovery snapshot';
export type RunnerObservation = {
  /** Time this quote was fetched, not a transaction or exchange event timestamp. */
  observedAt: number;
  source: RunnerSource;
  market: RunnerMarket;
};
export type RunnerRecord = {
  id: string;
  bond: Bond & { pool: string };
  addedAt: number;
  initial?: RunnerObservation;
  capBaseline?: RunnerObservation;
  observations: RunnerObservation[];
  high?: RunnerObservation;
  milestones: Partial<Record<RunnerMilestone, number>>;
  maxObservationGapSeconds: number;
  thesis: string;
  reviewBelowMarketCap: number | null;
  reviewBelowLiquidity: number | null;
  risk?: SetupRisk & { saved?: boolean };
  lastAttemptAt?: number;
  refreshError?: string;
};

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sources = new Set<RunnerSource>(['DEX Screener', 'GeckoTerminal', 'Discovery snapshot']);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const amount = (value: unknown): number | null => finite(value) && value >= 0 ? value : null;
const count = (value: unknown): number | null => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
const time = (value: unknown, now: number): value is number => Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= now;
const text = (value: unknown, limit: number): string | undefined => typeof value === 'string' ? value.trim().slice(0, limit) || undefined : undefined;
const https = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length > 500) return;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; } catch { return; }
};
export const runnerId = (mint: string, pool: string) => `solana:${mint}:${pool}`;

function marketFrom(value: unknown): RunnerMarket | null {
  if (!object(value)) return null;
  const market: RunnerMarket = {
    marketCap: amount(value.marketCap), fdv: amount(value.fdv), liquidity: amount(value.liquidity),
    volume: amount(value.volume), priceChange: finite(value.priceChange) ? value.priceChange : null,
    buys: count(value.buys), sells: count(value.sells),
  };
  return Object.values(market).some(value => value !== null) ? market : null;
}

function bondFrom(value: unknown, now: number): (Bond & { pool: string }) | null {
  if (!object(value) || typeof value.mint !== 'string' || !address.test(value.mint) ||
      typeof value.pool !== 'string' || !address.test(value.pool) || value.pool === value.mint) return null;
  return {
    mint: value.mint, pool: value.pool, name: text(value.name, 100), symbol: text(value.symbol, 100), icon: https(value.icon),
    bondedAt: time(value.bondedAt, now) ? value.bondedAt : undefined,
    migratedAt: time(value.migratedAt, now) ? value.migratedAt : undefined,
    secondsToBond: amount(value.secondsToBond) ?? undefined,
    sameSecond: typeof value.sameSecond === 'boolean' ? value.sameSecond : undefined,
  };
}

function observationFrom(value: unknown, now: number): RunnerObservation | null {
  if (!object(value) || !time(value.observedAt, now) || !sources.has(value.source as RunnerSource)) return null;
  const market = marketFrom(value.market);
  return market ? { observedAt: value.observedAt, source: value.source as RunnerSource, market } : null;
}

const sameObservation = (a: RunnerObservation, b: RunnerObservation) =>
  a.observedAt === b.observedAt && a.source === b.source &&
  (Object.keys(a.market) as (keyof RunnerMarket)[]).every(key => a.market[key] === b.market[key]);

function riskFrom(value: unknown, now: number): RunnerRecord['risk'] {
  if (value === undefined) return;
  if (!object(value) || !time(value.checkedAt, now) || !Array.isArray(value.checks) || value.checks.length > 40 ||
      (value.saved !== undefined && typeof value.saved !== 'boolean')) {
    throw new Error('Invalid saved risk evidence.');
  }
  const checks: SetupRisk['checks'] = value.checks.map(row => {
    if (!object(row) || !['avoid', 'watch', 'unknown', 'observed'].includes(String(row.level)) ||
        typeof row.title !== 'string' || typeof row.detail !== 'string') throw new Error('Invalid saved risk evidence.');
    return {
      title: row.title.slice(0, 160), detail: row.detail.slice(0, 1500), level: row.level as SetupRisk['checks'][number]['level'],
      source: text(row.source, 100), url: https(row.url),
    };
  });
  return { checkedAt: value.checkedAt, checks, ...(value.saved === true ? { saved: true } : {}) };
}

function reviewValue(value: unknown) {
  if (value === undefined || value === null) return null;
  if (!finite(value) || value < 0) throw new Error('Review thresholds must be non-negative numbers.');
  return value;
}

function withLatestMarket(bond: RunnerRecord['bond'], observation?: RunnerObservation): RunnerRecord['bond'] {
  return observation ? { ...bond, market: observation.market, marketSource: observation.source === 'GeckoTerminal' ? 'GeckoTerminal' : undefined } : bond;
}

/** Omit observedAt for cached/disconnected discovery results. */
export function createRunnerRecord(bond: Bond, now: number, observedAt?: number): RunnerRecord | null {
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  const metadata = bondFrom(bond, now);
  if (!metadata) return null;
  const record: RunnerRecord = {
    id: runnerId(metadata.mint, metadata.pool), bond: metadata, addedAt: now,
    observations: [], milestones: {}, maxObservationGapSeconds: 0,
    thesis: '', reviewBelowMarketCap: null, reviewBelowLiquidity: null,
  };
  if (observedAt === undefined) return record;
  return appendRunnerObservation(record, {
    observedAt, source: bond.marketSource === 'GeckoTerminal' ? 'GeckoTerminal' : 'Discovery snapshot',
    market: bond.market as RunnerMarket,
  }, now);
}

/** Accept only fresh, strictly newer observations; never relabel old data as new. */
export function appendRunnerObservation(record: RunnerRecord, value: RunnerObservation, now: number): RunnerRecord {
  const observation = observationFrom(value, now);
  const latest = record.observations.at(-1);
  if (!observation || now - observation.observedAt > RUNNER_STALE_SECONDS ||
      observation.observedAt < record.addedAt - RUNNER_STALE_SECONDS ||
      (latest && observation.observedAt <= latest.observedAt)) return record;
  const cap = observation.market.marketCap;
  const capBaseline = record.capBaseline ?? [record.initial, ...record.observations, record.high, observation]
    .filter((candidate): candidate is RunnerObservation => !!candidate && candidate.market.marketCap !== null)
    .reduce<RunnerObservation | undefined>((first, candidate) =>
      !first || candidate.observedAt < first.observedAt ? candidate : first, undefined);
  const high = cap !== null && (!record.high || cap > (record.high.market.marketCap ?? -1)) ? observation : record.high;
  const milestones = { ...record.milestones };
  for (const target of RUNNER_MILESTONES) if (cap !== null && cap >= target && milestones[target] === undefined) {
    milestones[target] = observation.observedAt;
  }
  return {
    ...record, bond: withLatestMarket(record.bond, observation), initial: record.initial ?? observation,
    capBaseline,
    observations: [...record.observations, observation].slice(-MAX_RUNNER_OBSERVATIONS), high, milestones,
    maxObservationGapSeconds: Math.max(record.maxObservationGapSeconds, latest ? observation.observedAt - latest.observedAt : 0),
    lastAttemptAt: now, refreshError: undefined,
  };
}

/** Strict import: callers keep their existing state when this throws. */
export function restoreRunnerRecords(value: unknown, now: number): RunnerRecord[] {
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid observation clock.');
  if (typeof value === 'string') {
    if (value.length > 2_000_000) throw new Error('Runner file is too large.');
    try { value = JSON.parse(value); } catch { throw new Error('Runner file is not valid JSON.'); }
  }
  if (!Array.isArray(value)) throw new Error('Runner file must contain an array of watches.');
  if (value.length > MAX_RUNNERS) throw new Error(`Keep at most ${MAX_RUNNERS} watched tokens.`);
  const ids = new Set<string>();
  return value.map(row => {
    if (!object(row)) throw new Error('Invalid saved watch.');
    const bond = bondFrom(row.bond, now);
    if (!bond || row.id !== runnerId(bond.mint, bond.pool) || ids.has(String(row.id)) || !time(row.addedAt, now)) {
      throw new Error('Saved watches need distinct, matching Solana token and pool identities.');
    }
    ids.add(row.id as string);
    if (!Array.isArray(row.observations) || row.observations.length > MAX_RUNNER_OBSERVATIONS) throw new Error('Invalid saved observation history.');
    let previousAt = 0;
    const observations = row.observations.map(raw => {
      const observation = observationFrom(raw, now);
      if (!observation || observation.observedAt <= previousAt || observation.observedAt < Number(row.addedAt) - RUNNER_STALE_SECONDS) {
        throw new Error('Saved observations must be valid, ordered and not from the future.');
      }
      previousAt = observation.observedAt;
      return observation;
    });
    const initial = row.initial === undefined ? undefined : observationFrom(row.initial, now);
    if (initial === null || !!initial !== !!observations.length || (initial &&
        (initial.observedAt > observations[0].observedAt || initial.observedAt < row.addedAt - RUNNER_STALE_SECONDS))) {
      throw new Error('Invalid initial observation.');
    }
    if (initial && initial.observedAt === observations[0].observedAt && !sameObservation(initial, observations[0])) {
      throw new Error('Initial observation conflicts with the saved history.');
    }
    const storedHigh = row.high === undefined ? undefined : observationFrom(row.high, now);
    if (storedHigh === null || (storedHigh && (!initial || storedHigh.market.marketCap === null ||
        storedHigh.observedAt < initial.observedAt || storedHigh.observedAt > observations.at(-1)!.observedAt))) {
      throw new Error('Invalid observed market-cap high.');
    }
    if (storedHigh && initial) {
      const matching = [initial, ...observations].find(o => o.observedAt === storedHigh.observedAt);
      if ((matching && !sameObservation(matching, storedHigh)) ||
          (!matching && storedHigh.observedAt >= observations[0].observedAt)) {
        throw new Error('Observed high conflicts with the saved history.');
      }
    }
    const knownEvidence = [...(initial ? [initial] : []), ...observations, ...(storedHigh ? [storedHigh] : [])];
    const storedCapBaseline = row.capBaseline === undefined ? undefined : observationFrom(row.capBaseline, now);
    if (storedCapBaseline === null || (storedCapBaseline && (!initial || storedCapBaseline.market.marketCap === null ||
        storedCapBaseline.observedAt < initial.observedAt || storedCapBaseline.observedAt > observations.at(-1)!.observedAt))) {
      throw new Error('Invalid first market-cap observation.');
    }
    if (storedCapBaseline && initial) {
      const matching = knownEvidence.find(o => o.observedAt === storedCapBaseline.observedAt);
      if ((matching && !sameObservation(matching, storedCapBaseline)) ||
          (!matching && storedCapBaseline.observedAt >= observations[0].observedAt) ||
          knownEvidence.some(o => o.market.marketCap !== null && o.observedAt < storedCapBaseline.observedAt)) {
        throw new Error('First market-cap observation conflicts with the saved history.');
      }
    }
    // Older previews did not retain a separate cap baseline; recover the earliest known cap quote.
    const capBaseline = storedCapBaseline ?? knownEvidence.filter(o => o.market.marketCap !== null)
      .reduce<RunnerObservation | undefined>((first, o) => !first || o.observedAt < first.observedAt ? o : first, undefined);
    const evidence = [...knownEvidence, ...(capBaseline ? [capBaseline] : [])];
    const high = evidence.filter(o => o.market.marketCap !== null)
      .reduce<RunnerObservation | undefined>((best, o) => !best || o.market.marketCap! > best.market.marketCap! ||
        (o.market.marketCap === best.market.marketCap && o.observedAt < best.observedAt) ? o : best, undefined);
    if (row.milestones !== undefined && !object(row.milestones)) throw new Error('Invalid saved milestones.');
    const storedMilestones = object(row.milestones) ? row.milestones : {};
    const milestones: RunnerRecord['milestones'] = {};
    for (const target of RUNNER_MILESTONES) {
      const at = storedMilestones[String(target)];
      if (at !== undefined && (!time(at, now) || !initial || !high || high.market.marketCap! < target ||
          at < initial.observedAt || at > high.observedAt)) throw new Error('Invalid observed milestone.');
      const observed = at === undefined ? undefined : evidence.find(o => o.observedAt === at);
      if (observed && (observed.market.marketCap === null || observed.market.marketCap < target)) {
        throw new Error('Observed milestone conflicts with the saved history.');
      }
      const candidates = evidence.filter(o => o.market.marketCap !== null && o.market.marketCap >= target).map(o => o.observedAt);
      if (at !== undefined) candidates.push(at as number);
      if (candidates.length) milestones[target] = Math.min(...candidates);
    }
    const gap = row.maxObservationGapSeconds ?? 0;
    if (!finite(gap) || gap < 0 || !Number.isSafeInteger(gap) ||
        gap > (initial ? observations.at(-1)!.observedAt - initial.observedAt : 0)) throw new Error('Invalid observation gap.');
    const measuredGap = observations.reduce((largest, o, index) => index ? Math.max(largest, o.observedAt - observations[index - 1].observedAt) : largest, 0);
    if (row.thesis !== undefined && typeof row.thesis !== 'string') throw new Error('A thesis must be text.');
    if (row.lastAttemptAt !== undefined && !time(row.lastAttemptAt, now)) throw new Error('Invalid refresh attempt.');
    if (row.refreshError !== undefined && typeof row.refreshError !== 'string') throw new Error('Invalid refresh status.');
    return {
      id: row.id as string, bond: withLatestMarket(bond, observations.at(-1)), addedAt: row.addedAt,
      initial: initial ?? undefined, capBaseline, observations, high, milestones, maxObservationGapSeconds: Math.max(gap, measuredGap),
      thesis: String(row.thesis ?? '').slice(0, 1000),
      reviewBelowMarketCap: reviewValue(row.reviewBelowMarketCap), reviewBelowLiquidity: reviewValue(row.reviewBelowLiquidity),
      risk: riskFrom(row.risk, now), lastAttemptAt: row.lastAttemptAt as number | undefined,
      refreshError: text(row.refreshError, 180),
    };
  });
}

const percentChange = (current: number | null | undefined, initial: number | null | undefined) =>
  current != null && initial != null && initial > 0 ? 100 * (current / initial - 1) : null;
const buyShare = (market?: RunnerMarket) => market?.buys != null && market.sells != null && market.buys + market.sells > 0
  ? 100 * market.buys / (market.buys + market.sells) : null;

export function runnerSummary(record: RunnerRecord, now: number) {
  const latest = record.observations.at(-1) ?? null;
  const initial = record.initial ?? null;
  const capBaseline = record.capBaseline ?? null;
  const high = record.high ?? null;
  const ageSeconds = latest ? Math.max(0, now - latest.observedAt) : null;
  const fresh = !!latest && latest.observedAt <= now && ageSeconds! <= RUNNER_STALE_SECONDS && !record.refreshError;
  const current = latest?.market;
  const baseline = initial?.market;
  const share = buyShare(current);
  const initialShare = buyShare(baseline);
  const reviewConditions: string[] = [];
  if (fresh && current?.marketCap != null && record.reviewBelowMarketCap !== null && current.marketCap < record.reviewBelowMarketCap) {
    reviewConditions.push('Reported market cap is below your review level.');
  }
  if (fresh && current?.liquidity != null && record.reviewBelowLiquidity !== null && current.liquidity < record.reviewBelowLiquidity) {
    reviewConditions.push('Pool liquidity is below your review level.');
  }
  return {
    latest, initial, capBaseline, high, fresh, stale: !fresh, ageSeconds,
    capChangePct: percentChange(current?.marketCap, capBaseline?.market.marketCap),
    liquidityChangePct: percentChange(current?.liquidity, baseline?.liquidity),
    volumeChangePct: percentChange(current?.volume, baseline?.volume),
    drawdownPct: current?.marketCap != null && high?.market.marketCap != null && high.market.marketCap > 0
      ? Math.max(0, 100 * (1 - current.marketCap / high.market.marketCap)) : null,
    buySharePct: share, buyShareChangePoints: share !== null && initialShare !== null ? share - initialShare : null,
    targetMultiple: current?.marketCap != null && current.marketCap > 0 ? 1_000_000 / current.marketCap : null,
    gapSeconds: record.observations.length ? record.maxObservationGapSeconds : null,
    hasGap: record.maxObservationGapSeconds > RUNNER_STALE_SECONDS,
    reviewConditions, milestones: RUNNER_MILESTONES.map(target => ({ target, observedAt: record.milestones[target] ?? null })),
  };
}

type Pair = {
  chainId?: unknown; pairAddress?: unknown; baseToken?: { address?: unknown; name?: unknown; symbol?: unknown };
  marketCap?: unknown; fdv?: unknown; liquidity?: { usd?: unknown }; volume?: { m5?: unknown };
  priceChange?: { m5?: unknown }; txns?: { m5?: { buys?: unknown; sells?: unknown } }; info?: { imageUrl?: unknown };
};
type RefreshOptions = { fetcher?: typeof fetch; now?: () => number };

/** Bounded exact-pool quotes; discovery age, rank and FDV cutoffs are deliberately irrelevant. */
export async function refreshRunnerRecords(records: RunnerRecord[], signal: AbortSignal, options: RefreshOptions = {}): Promise<RunnerRecord[]> {
  signal.throwIfAborted();
  if (records.length > MAX_RUNNERS) throw new Error(`Keep at most ${MAX_RUNNERS} watched tokens.`);
  if (!records.length) return [];
  const clock = options.now ?? (() => Math.floor(Date.now() / 1000));
  const get = options.fetcher ?? fetch;
  const pools = [...new Set(records.map(record => record.bond.pool))];
  if (records.some(record => !address.test(record.bond.mint) || !address.test(record.bond.pool) ||
      record.id !== runnerId(record.bond.mint, record.bond.pool))) throw new Error('Invalid watched token identity.');
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let pairs: Pair[];
  try {
    const response = await get(`https://api.dexscreener.com/latest/dex/pairs/solana/${pools.join(',')}`, {
      credentials: 'omit', referrerPolicy: 'no-referrer', headers: { accept: 'application/json' }, signal: requestSignal,
    });
    if (!response.ok) throw new Error('Market provider unavailable.');
    const data: unknown = await response.json();
    if (!object(data) || !Array.isArray(data.pairs) || data.pairs.length > 1000) throw new Error('No usable pool quotes returned.');
    pairs = data.pairs.filter(object) as Pair[];
  } catch {
    signal.throwIfAborted();
    const at = clock();
    return records.map(record => ({ ...record, lastAttemptAt: at, refreshError: 'Market refresh unavailable. Previous observations are preserved.' }));
  }
  signal.throwIfAborted();
  const at = clock();
  return records.map(record => {
    const matching = pairs.filter(pair => pair.chainId === 'solana' && pair.pairAddress === record.bond.pool && pair.baseToken?.address === record.bond.mint);
    if (matching.length !== 1) return { ...record, lastAttemptAt: at, refreshError: 'No unique quote matched this Solana token and pool. Previous observations are preserved.' };
    const pair = matching[0];
    const market = marketFrom({ marketCap: pair.marketCap, fdv: pair.fdv, liquidity: pair.liquidity?.usd,
      volume: pair.volume?.m5, priceChange: pair.priceChange?.m5, buys: pair.txns?.m5?.buys, sells: pair.txns?.m5?.sells });
    if (!market) return { ...record, lastAttemptAt: at, refreshError: 'The matched pool quote had no usable metrics. Previous observations are preserved.' };
    const next = appendRunnerObservation(record, { observedAt: at, source: 'DEX Screener', market }, at);
    return { ...next, lastAttemptAt: at, refreshError: undefined, bond: {
      ...next.bond, name: text(pair.baseToken?.name, 100) ?? next.bond.name,
      symbol: text(pair.baseToken?.symbol, 100) ?? next.bond.symbol, icon: https(pair.info?.imageUrl) ?? next.bond.icon,
    } };
  });
}
