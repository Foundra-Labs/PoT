import { reportedCount, reportedRate, sortKnown } from './list-order.mjs';
import type { SetupNetwork } from './newly-bonded';
import { decode58 } from './core.mjs';
import { parseDexProjectLinks, parseGeckoProjectLinks, mergeProjectLinks, type TokenProjectLink } from './token-project-links.mjs';
import { fetchPublicMarket, ProviderRateLimitError, retainMarketTask, retryAfterSeconds, shouldRetryGeckoFailure } from './gecko-transport.mjs';

import { noteCacheAge } from './cache-age.mjs';
import { sharedMarketSnapshot } from './shared-market-snapshot.mjs';

export type CapBand = 'all' | 'under100k' | '100k1m' | '1m10m' | '10m100m' | 'over100m' | 'unknown';
export type CapBasis = 'marketCap' | 'fdv';
export type PoolAgeBand = 'all' | 'under24h' | '1d7d' | '7d30d' | 'over30d' | 'unknown';
export type ScannerSort = 'momentum' | 'pace' | 'pace1h' | 'change5m' | 'change1h' | 'change24h' | 'liquidity' | 'volume5m' | 'volume1h' | 'volume24h' | 'cap' | 'trades5m' | 'buyShare' | 'sellShare' | 'decline5m' | 'newest' | 'name';
export type ScannerFocus = 'all' | 'sustained' | 'expanding' | 'waking' | 'pullbacks' | 'cooling';
export type ScannerFilters = { capBand?: CapBand; capBasis?: CapBasis; query?: string; minLiquidity?: number; focus?: ScannerFocus; poolAgeBand?: PoolAgeBand };
export const volumePaceDetail = 'Volume pace compares the last 5m average volume per minute with the preceding 55m. It requires a known pool age of at least 1h, at least $1K in the preceding 55m, and known recent volume and trade counts. Measured zero recent activity can show 0×. The expanding filter additionally requires $1K volume, 10 trades in the last 5m and $10K liquidity.';
export const hourVolumePaceDetail = '1h volume pace = 23 × last 1h volume ÷ (last 24h volume − last 1h volume), from the same provider snapshot. It compares the last hour with average hourly volume in the preceding 23h. It requires a known pool age of at least 24h, at least $23K in the preceding 23h ($1K/hour on average), and known recent-hour volume and trade counts. Measured zero recent activity can show 0×. This does not establish multiday dormancy or predict continuation.';
export const scannerFocusDetail: Record<ScannerFocus, string> = {
  all: 'Tokens in the current sample that pass the liquidity and recent-activity requirements. These checks do not establish safety or future returns.',
  sustained: 'At least 24h of selected-pool history, 1h volume pace at least 1.5×, 5m pace at least 1×, positive 1h price change and non-negative 5m price change. The last 5m must account for no more than 35% of hourly volume. This is an observable continuity filter, not a validated prediction.',
  expanding: 'Volume pace at least 1.5×, $1K volume and 10 trades in the last 5m, and pool liquidity at least $10K. Pace needs 1h pool history and $1K in the preceding 55m. Volume can expand while price falls.',
  waking: 'A selected pool at least 7 days old, positive 5m price change, volume pace at least 1.5×, $1K volume and 10 trades in the last 5m, and at least $10K liquidity. Pace needs $1K in the preceding 55m. This describes recent revival in an established pool, not evidence of multiday dormancy. Pool age is not token age.',
  pullbacks: 'Price is up over 1h and down over 5m. This describes a pullback; it does not predict a bounce.',
  cooling: 'Volume pace at most 0.7× and liquidity at least $10K, plus either negative 5m price change or zero observed volume and trades in the last 5m. Pace needs 1h pool history and $1K in the preceding 55m.',
};
const DAY_SECONDS = 86_400;
export const poolAgeBands: readonly { value: PoolAgeBand; label: string; minSeconds: number | null; maxSeconds: number | null; detail: string }[] = [
  { value: 'all', label: 'All ages', minSeconds: null, maxSeconds: null, detail: 'All selected pool ages, including unknown ages.' },
  { value: 'under24h', label: 'New · under 24h', minSeconds: 0, maxSeconds: DAY_SECONDS, detail: 'Selected pool created less than 24 hours before this observation.' },
  { value: '1d7d', label: '1–7d', minSeconds: DAY_SECONDS, maxSeconds: 7 * DAY_SECONDS, detail: 'Selected pool at least 1 day and less than 7 days old at this observation.' },
  { value: '7d30d', label: '7–30d', minSeconds: 7 * DAY_SECONDS, maxSeconds: 30 * DAY_SECONDS, detail: 'Selected pool at least 7 days and less than 30 days old at this observation.' },
  { value: 'over30d', label: '30d+', minSeconds: 30 * DAY_SECONDS, maxSeconds: null, detail: 'Selected pool at least 30 days old at this observation, with no upper age limit.' },
  { value: 'unknown', label: 'Unknown age', minSeconds: null, maxSeconds: null, detail: 'A valid creation time for the selected pool is unavailable. Token launch age is not inferred.' },
];
export const capBands: readonly { value: CapBand; label: string; min: number | null; max: number | null }[] = [
  { value: 'all', label: 'All caps', min: null, max: null },
  { value: 'under100k', label: 'Under $100K', min: 0, max: 100_000 },
  { value: '100k1m', label: '$100K–$1M', min: 100_000, max: 1_000_000 },
  { value: '1m10m', label: '$1M–$10M', min: 1_000_000, max: 10_000_000 },
  { value: '10m100m', label: '$10M–$100M', min: 10_000_000, max: 100_000_000 },
  { value: 'over100m', label: '$100M+', min: 100_000_000, max: null },
  { value: 'unknown', label: 'Unknown', min: null, max: null },
];

type Windows = { m5: number | null; h1: number | null; h24: number | null };
type Transactions = { buys: number | null; sells: number | null; buyers?: number; sellers?: number };
export type ScannerToken = {
  network: SetupNetwork; mint: string; pool: string; name?: string; symbol?: string; icon?: string; dex?: string;
  createdAt: number | null; checkedAt: number; priceUsd: number | null; marketCap: number | null; fdv: number | null;
  liquidity: number | null; volume: Windows; change: Windows; txns: { m5: Transactions; h1: Transactions; h24?: Transactions };
  projectLinks?: TokenProjectLink[];
  sources: string[]; sourceUrl: string; marketCapSource?: 'GeckoTerminal' | 'DEX Screener'; marketCapSourceUrl?: string;
};
export type ScannerSource = { id: string; label: string; status: 'ok' | 'failed'; count: number };
export type ScannerFeed = {
  network: SetupNetwork; tokens: ScannerToken[]; checkedAt: number; sources: ScannerSource[];
  poolsScanned: number; duplicates: number; limited: true; partial: boolean;
  marketCapEnrichment: 'complete' | 'partial' | 'unavailable' | 'not-needed';
  projectLinksEnrichment?: 'complete' | 'partial' | 'unavailable' | 'not-needed';
  query?: string;
  previewStatus?: 'last-known';
  retryAfterSeconds?: number;
};
export type ScannerSignal = { label: string; tone: 'positive' | 'negative' | 'muted'; detail: string };
export const SCANNER_MAX_AGE_SECONDS = 120;
export const SCANNER_MIN_LIQUIDITY = 10_000;
export const SCANNER_DEFAULT_LIQUIDITY = 25_000;
export const discoveryRequirements = 'Current pool snapshot (at most 2 minutes old), at least $10K reported pool liquidity, a positive price, at least $1K volume and 10 trades in the last 5m, including both buys and sells. The default liquidity filter is $25K. Reported reserves are not an executable sell quote; these are screening thresholds, not proof of safety.';
export type DiscoveryExclusion = 'stale' | 'unknown-liquidity' | 'zero-liquidity' | 'thin-liquidity' | 'no-price' | 'unknown-activity' | 'inactive' | 'one-sided';
export const discoveryExclusionLabels: Record<DiscoveryExclusion, string> = {
  stale: 'Out-of-date snapshot', 'unknown-liquidity': 'Liquidity unavailable', 'zero-liquidity': 'Zero liquidity',
  'thin-liquidity': 'Below $10K liquidity', 'no-price': 'Price unavailable', 'unknown-activity': 'Activity unavailable',
  inactive: 'Insufficient recent activity', 'one-sided': 'No observed two-sided trading',
};
/** Evaluate only the current observation. Never revive an earlier qualifying result. */
export function discoveryExclusion(token: ScannerToken, now: number): DiscoveryExclusion | null {
  if (!Number.isFinite(now) || now <= 0 || !Number.isFinite(token.checkedAt) || token.checkedAt <= 0 ||
      token.checkedAt > now || now - token.checkedAt > SCANNER_MAX_AGE_SECONDS) return 'stale';
  if (token.liquidity === null || !Number.isFinite(token.liquidity) || token.liquidity < 0) return 'unknown-liquidity';
  if (token.liquidity === 0) return 'zero-liquidity';
  if (token.liquidity < SCANNER_MIN_LIQUIDITY) return 'thin-liquidity';
  if (token.priceUsd === null || !Number.isFinite(token.priceUsd) || token.priceUsd <= 0) return 'no-price';
  const volume = token.volume.m5, { buys, sells } = token.txns.m5;
  if (volume === null || !Number.isFinite(volume) || volume < 0 || buys === null || sells === null ||
      !Number.isSafeInteger(buys) || !Number.isSafeInteger(sells) || buys < 0 || sells < 0) return 'unknown-activity';
  if (volume < 1_000 || buys + sells < 10) return 'inactive';
  if (buys === 0 || sells === 0) return 'one-sided';
  return null;
}
export function eligibleDiscoveryTokens(tokens: ScannerToken[], now: number): ScannerToken[] {
  return tokens.filter(token => discoveryExclusion(token, now) === null);
}
type JsonRecord = Record<string, unknown>;
type PageInput = { id: string; label: string; data?: unknown; failed?: boolean };
const GECKO = 'https://api.geckoterminal.com/api/v2';
const CACHE_MS = 60_000;
const supported = new Set<string>(['solana', 'bsc', 'robinhood']);
const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const evmAddress = /^0x[0-9a-f]{40}$/i;
const evmPoolAddress = /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const record = (value: unknown): JsonRecord => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const numeric = (value: unknown): number | null => {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};
const nonnegative = (value: unknown): number | null => { const n = numeric(value); return n !== null && n >= 0 ? n : null; };
const count = (value: unknown): number | null => { const n = nonnegative(value); return n !== null && Number.isSafeInteger(n) ? n : null; };
const text = (value: unknown): string | undefined => typeof value === 'string' ? value.trim().slice(0, 100) || undefined : undefined;
const httpsUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length > 2048) return;
  try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url.href; } catch {}
};
export function isScannerNetwork(value: unknown): value is SetupNetwork { return typeof value === 'string' && supported.has(value); }
function address(network: SetupNetwork, value: unknown, pool = false): string | null {
  if (typeof value !== 'string') return null;
  if (network === 'solana') {
    if (!solanaAddress.test(value)) return null;
    try { return decode58(value).length === 32 ? value : null; } catch { return null; }
  }
  return (pool ? evmPoolAddress : evmAddress).test(value) ? value.toLowerCase() : null;
}
function native(network: SetupNetwork, value: string) {
  return network === 'solana' ? value === 'So11111111111111111111111111111111111111112' || /^1{32,44}$/.test(value)
    : /^0x(?:0{40}|e{40})$/i.test(value);
}
function linkedId(value: unknown) { return record(record(value).data).id; }
function windows(value: unknown, signed = false): Windows {
  const r = record(value), convert = signed ? numeric : nonnegative;
  return { m5: convert(r.m5), h1: convert(r.h1), h24: convert(r.h24) };
}
function transactions(value: unknown): Transactions {
  const r = record(value);
  const buys = count(r.buys), sells = count(r.sells);
  const buyers = count(r.buyers), sellers = count(r.sellers);
  return {buys, sells,
    ...(buyers !== null && (buys === null || buyers <= buys) ? {buyers} : {}),
    ...(sellers !== null && (sells === null || sellers <= sells) ? {sellers} : {}),
  };
}

/** Parse provider pool identity before metadata or metrics. Unknown metrics never remove a valid token. */
export function collectScannerPools(network: SetupNetwork, pages: PageInput[], checkedAt: number, grouping: 'mint' | 'pool' = 'mint'): ScannerFeed {
  const byPool = new Map<string, ScannerToken>();
  const conflictingPools = new Set<string>();
  const sources: ScannerSource[] = [];
  let poolsScanned = 0;
  for (const page of pages) {
    const data = record(page.data);
    const usable = !page.failed && Array.isArray(data.data);
    sources.push({ id: page.id, label: page.label, status: usable ? 'ok' : 'failed', count: usable ? array(data.data).length : 0 });
    if (!usable) continue;
    const included = new Map(array(data.included).flatMap(item => {
      const row = record(item);
      return typeof row.id === 'string' && typeof row.type === 'string' ? [[row.type + ':' + row.id, record(row.attributes)] as const] : [];
    }));
    for (const item of array(data.data)) {
      const row = record(item), a = record(row.attributes), relations = record(row.relationships);
      if (row.type !== 'pool') continue;
      const pool = address(network, a.address, true), tokenId = linkedId(relations.base_token);
      if (!pool || conflictingPools.has(pool) || native(network, pool) || typeof tokenId !== 'string' || !tokenId.startsWith(network + '_')) continue;
      const mint = address(network, tokenId.slice(network.length + 1));
      if (!mint || native(network, mint) || pool === mint) continue;
      if (typeof row.id === 'string' && (network === 'solana' ? row.id : row.id.toLowerCase()) !== network + '_' + pool) continue;
      const token = included.get('token:' + tokenId) ?? {};
      if (token.address !== undefined && address(network, token.address) !== mint) continue;
      const dexId = linkedId(relations.dex), dex = included.get('dex:' + dexId);
      const parsedCreated = typeof a.pool_created_at === 'string' ? Date.parse(a.pool_created_at) / 1000 : NaN;
      const createdAt = Number.isFinite(parsedCreated) && parsedCreated > 0 && parsedCreated <= checkedAt ? parsedCreated : null;
      const sourceUrl = 'https://www.geckoterminal.com/' + network + '/pools/' + pool;
      const marketCap = nonnegative(a.market_cap_usd);
      const tokenRow: ScannerToken = {
        network, mint, pool, name: text(token.name) ?? text(typeof a.name === 'string' ? a.name.split(' / ')[0] : undefined),
        symbol: text(token.symbol), icon: httpsUrl(token.image_url), dex: text(dex?.name) ?? text(dexId),
        createdAt, checkedAt, priceUsd: nonnegative(a.base_token_price_usd), marketCap, fdv: nonnegative(a.fdv_usd),
        liquidity: nonnegative(a.reserve_in_usd), volume: windows(a.volume_usd), change: windows(a.price_change_percentage, true),
        txns: { m5: transactions(record(a.transactions).m5), h1: transactions(record(a.transactions).h1), h24: transactions(record(a.transactions).h24) },
        sources: [page.id], sourceUrl,
        projectLinks: parseGeckoProjectLinks(token, { sourceUrl, observedAt: checkedAt }),
        ...(marketCap !== null ? { marketCapSource: 'GeckoTerminal' as const, marketCapSourceUrl: sourceUrl } : {}),
      };
      poolsScanned++;
      const priorPool = byPool.get(pool);
      if (priorPool) {
        // Conflicting base identity makes a pool unsuitable for this sample.
        if (priorPool.mint !== mint) { byPool.delete(pool); conflictingPools.add(pool); continue; }
        priorPool.sources = [...new Set([...priorPool.sources, page.id])];
      } else byPool.set(pool, tokenRow);
    }
  }
  if (grouping === 'pool') return {network, tokens:[...byPool.values()], checkedAt, sources, poolsScanned,
    duplicates:poolsScanned - byPool.size, limited:true, partial:sources.some(source=>source.status==='failed'), marketCapEnrichment:'not-needed'};
  const byMint = new Map<string, ScannerToken>();
  for (const token of byPool.values()) {
    const prior = byMint.get(token.mint);
    if (!prior) { byMint.set(token.mint, token); continue; }
    const selected = (token.liquidity ?? -1) > (prior.liquidity ?? -1) ||
      ((token.liquidity ?? -1) === (prior.liquidity ?? -1) && token.pool.localeCompare(prior.pool) < 0) ? token : prior;
    byMint.set(token.mint, { ...selected, sources: [...new Set([...prior.sources, ...token.sources])] });
  }
  return { network, tokens: [...byMint.values()], checkedAt, sources, poolsScanned,
    duplicates: Math.max(0, poolsScanned - byMint.size), limited: true,
    partial: sources.some(source => source.status === 'failed'), marketCapEnrichment: 'not-needed' };
}

/** Every metric belongs to the selected pool's base token. */
export function collectDexScannerSearch(network: SetupNetwork, response: unknown, checkedAt: number, query: string): ScannerFeed | null {
  if (network !== 'solana' && network !== 'bsc') return null;
  const requestedMint = address(network, query);
  const pairs = requestedMint ? response : record(response).pairs;
  if (!Array.isArray(pairs)) return null;
  return { ...collectDexPairs(network, pairs, checkedAt, requestedMint ? new Set([requestedMint]) : null,
    'dex-search', 'DEX Screener token search'), query };
}

function collectDexPairs(network: SetupNetwork, pairs: unknown[], checkedAt: number, allowedMints: Set<string> | null,
  id: string, label: string): ScannerFeed {
  const byPool = new Map<string, ScannerToken>();
  const poolBases = new Map<string, string>();
  const conflictingPools = new Set<string>();
  let poolsScanned = 0;
  for (const item of pairs) {
    const pair = record(item), base = record(pair.baseToken);
    if (pair.chainId !== network) continue;
    const pool = address(network, pair.pairAddress, true), mint = address(network, base.address);
    if (!pool || !mint || pool === mint || native(network, pool) || native(network, mint) || conflictingPools.has(pool)) continue;
    const priorBase = poolBases.get(pool);
    if (priorBase && priorBase !== mint) { byPool.delete(pool); conflictingPools.add(pool); continue; }
    poolBases.set(pool, mint);
    // Token-pairs responses can also contain the requested token on the quote side.
    // Their price, valuation and activity must never be relabelled as the requested base token.
    if (allowedMints && !allowedMints.has(mint)) continue;
    poolsScanned++;
    if (byPool.has(pool)) continue;
    const createdMs = nonnegative(pair.pairCreatedAt);
    const createdAt = createdMs !== null && createdMs > 0 && createdMs / 1000 <= checkedAt ? createdMs / 1000 : null;
    const sourceUrl = 'https://dexscreener.com/' + network + '/' + pool;
    const marketCap = nonnegative(pair.marketCap);
    byPool.set(pool, {
      network, mint, pool, name: text(base.name), symbol: text(base.symbol), icon: httpsUrl(record(pair.info).imageUrl), dex: text(pair.dexId),
      createdAt, checkedAt, priceUsd: nonnegative(pair.priceUsd), marketCap, fdv: nonnegative(pair.fdv),
      liquidity: nonnegative(record(pair.liquidity).usd), volume: windows(pair.volume), change: windows(pair.priceChange, true),
      txns: { m5: transactions(record(pair.txns).m5), h1: transactions(record(pair.txns).h1), h24: transactions(record(pair.txns).h24) },
      sources: [id], sourceUrl,
      projectLinks: parseDexProjectLinks(pair.info, { sourceUrl, observedAt: checkedAt }),
      ...(marketCap !== null ? { marketCapSource: 'DEX Screener' as const, marketCapSourceUrl: sourceUrl } : {}),
    });
  }
  const byMint = new Map<string, ScannerToken>();
  for (const token of byPool.values()) {
    const prior = byMint.get(token.mint);
    if (!prior || (token.liquidity ?? -1) > (prior.liquidity ?? -1) ||
        ((token.liquidity ?? -1) === (prior.liquidity ?? -1) && token.pool.localeCompare(prior.pool) < 0)) byMint.set(token.mint, token);
  }
  return { network, tokens: [...byMint.values()], checkedAt,
    sources: [{ id, label, status: 'ok', count: pairs.length }],
    poolsScanned, duplicates: Math.max(0, poolsScanned - byMint.size), limited: true, partial: false, marketCapEnrichment: 'not-needed' };
}

const profileSource = { id: 'dex-profiles', label: 'DEX Screener latest profiles · limited profile sample' };
export async function discoverDexProfiles(network: SetupNetwork, get: typeof fetch, clock: () => number) {
  const sourceUrl = 'https://api.dexscreener.com/token-profiles/latest/v1';
  const profiles = await json(sourceUrl, get);
  const observedAt = Math.floor(clock() / 1000);
  if (!Array.isArray(profiles)) throw new Error('Invalid profile list.');
  const mints = new Set<string>();
  const linksByMint = new Map<string, TokenProjectLink[]>();
  for (const item of profiles) {
    const profile = record(item);
    const mint = profile.chainId === network ? address(network, profile.tokenAddress) : null;
    if (mint && !native(network, mint)) {
      mints.add(mint);
      linksByMint.set(mint, mergeProjectLinks(linksByMint.get(mint), parseDexProjectLinks(profile, { sourceUrl, observedAt })));
    }
    if (mints.size === 30) break;
  }
  const pairs = mints.size ? await json('https://api.dexscreener.com/tokens/v1/' + network + '/' + [...mints].join(','), get) : [];
  if (!Array.isArray(pairs)) throw new Error('Invalid token pair response.');
  const feed = collectDexPairs(network, pairs, Math.floor(clock() / 1000), mints, profileSource.id, profileSource.label);
  return { ...feed, tokens: feed.tokens.map(token => ({ ...token,
    projectLinks: mergeProjectLinks(token.projectLinks, linksByMint.get(token.mint)) })) };
}

export function filterScannerTokens(tokens: ScannerToken[], filters: ScannerFilters = {}) {
  const band = capBands.find(item => item.value === filters.capBand) ?? capBands[0];
  const ageBand = poolAgeBands.find(item => item.value === filters.poolAgeBand) ?? poolAgeBands[0];
  const basis = filters.capBasis === 'fdv' ? 'fdv' : 'marketCap';
  const query = filters.query?.trim().toLowerCase() ?? '';
  const minimum = nonnegative(filters.minLiquidity) ?? 0;
  return tokens.filter(token => {
    const cap = token[basis];
    const age = poolAgeSeconds(token);
    if (ageBand.value === 'unknown' ? age !== null : ageBand.value !== 'all' &&
        (age === null || (ageBand.minSeconds !== null && age < ageBand.minSeconds) || (ageBand.maxSeconds !== null && age >= ageBand.maxSeconds))) return false;
    if (!scannerFocusMatches(token, filters.focus ?? 'all')) return false;
    if (query && ![token.name, token.symbol, token.mint].some(value => value?.toLowerCase().includes(query))) return false;
    if (minimum > 0 && (token.liquidity === null || token.liquidity < minimum)) return false;
    if (band.value === 'all') return true;
    if (band.value === 'unknown') return cap === null;
    return cap !== null && (band.min === null || cap >= band.min) && (band.max === null || cap < band.max);
  });
}

/** Age of the selected pool at the data observation, never an inferred token launch date. */
export function poolAgeSeconds(token: ScannerToken): number | null {
  if (token.createdAt === null || token.createdAt <= 0 || !Number.isFinite(token.createdAt) || !Number.isFinite(token.checkedAt)) return null;
  const age = token.checkedAt - token.createdAt;
  return age >= 0 && Number.isFinite(age) ? age : null;
}
function knownTransactions(transactions: Transactions, volume: number) {
  const { buys, sells } = transactions;
  return buys !== null && sells !== null && Number.isSafeInteger(buys) && Number.isSafeInteger(sells) &&
    buys >= 0 && sells >= 0 && (volume === 0 || buys + sells > 0);
}
/** Five-minute rate divided by the preceding 55-minute rate, both from the same provider snapshot. */
export function volumePace(token: ScannerToken): number | null {
  const recent = token.volume.m5, hour = token.volume.h1;
  const age = poolAgeSeconds(token);
  if (age === null || age < 3600 ||
      recent === null || hour === null || !Number.isFinite(recent) || !Number.isFinite(hour) || recent < 0 || hour - recent < 1000 ||
      !knownTransactions(token.txns.m5, recent)) return null;
  const pace = 11 * recent / (hour - recent);
  return Number.isFinite(pace) ? pace : null;
}
/** An independent hourly view from the same coherent h1/h24 volume windows; no extra provider calls. */
export function hourVolumePace(token: ScannerToken): number | null {
  const recent = token.volume.h1, day = token.volume.h24, age = poolAgeSeconds(token);
  if (age === null || age < DAY_SECONDS || recent === null || day === null || !Number.isFinite(recent) || !Number.isFinite(day) || recent < 0 ||
      day - recent < 23_000 || !knownTransactions(token.txns.h1, recent)) return null;
  const pace = 23 * recent / (day - recent);
  return Number.isFinite(pace) ? pace : null;
}
export function scannerSignal(token: ScannerToken): ScannerSignal {
  if (scannerFocusMatches(token, 'waking')) return { label: 'Waking up', tone: 'positive', detail: scannerFocusDetail.waking };
  if (scannerFocusMatches(token, 'sustained')) return { label: 'Sustained activity', tone: 'positive', detail: scannerFocusDetail.sustained };
  if (scannerFocusMatches(token, 'expanding')) return { label: token.change.m5 !== null && token.change.m5 < 0 ? 'Volume up, price down'
    : token.change.m5 !== null && token.change.m5 > 0 ? 'Price + volume rising' : 'Volume expanding',
    tone: token.change.m5 !== null && token.change.m5 > 0 ? 'positive' : 'muted', detail: scannerFocusDetail.expanding };
  if (scannerFocusMatches(token, 'cooling')) return { label: 'Volume cooling',
    tone: token.change.m5 !== null && token.change.m5 < 0 ? 'negative' : 'muted', detail: scannerFocusDetail.cooling };
  if (scannerFocusMatches(token, 'pullbacks')) return { label: 'Pullback', tone: 'muted', detail: scannerFocusDetail.pullbacks };
  const age = poolAgeSeconds(token);
  if (age !== null && age < 3600) return {
    label: 'Building baseline', tone: 'muted', detail: 'An hour of pool history is needed for volume pace.',
  };
  const pace = volumePace(token);
  if (pace === null) return { label: 'Limited baseline', tone: 'muted',
    detail: 'Pace requires a known pool age of at least 1h, at least $1K in the preceding 55m, and known recent volume and trade counts.' };
  return { label: 'Mixed activity', tone: 'muted', detail: 'The current figures do not match the volume movers, waking up, cooling or pullback filters.' };
}
export function scannerFocusMatches(token: ScannerToken, focus: ScannerFocus): boolean {
  if (focus === 'all') return true;
  if (focus === 'sustained') {
    const short = volumePace(token), hour = hourVolumePace(token);
    return discoveryExclusion(token, token.checkedAt) === null && short !== null && short >= 1 && hour !== null && hour >= 1.5 &&
      token.change.h1 !== null && token.change.h1 > 0 && token.change.m5 !== null && token.change.m5 >= 0 &&
      token.volume.m5 !== null && token.volume.h1 !== null && token.volume.h1 > 0 && token.volume.m5 / token.volume.h1 <= 0.35;
  }
  if (focus === 'pullbacks') return token.change.h1 !== null && token.change.h1 > 0 && token.change.m5 !== null && token.change.m5 < 0;
  const pace = volumePace(token);
  if (pace === null || token.liquidity === null || token.liquidity < 10_000) return false;
  if (focus === 'expanding' || focus === 'waking') return pace >= 1.5 && token.volume.m5! >= 1000 &&
    token.txns.m5.buys! + token.txns.m5.sells! >= 10 && (focus === 'expanding' ||
      (poolAgeSeconds(token)! >= 7 * DAY_SECONDS && token.change.m5 !== null && token.change.m5 > 0));
  return focus === 'cooling' && pace <= 0.7 && ((token.change.m5 !== null && token.change.m5 < 0) ||
    (token.volume.m5 === 0 && token.txns.m5.buys === 0 && token.txns.m5.sells === 0));
}
export const momentumDetail = 'One check each for positive 5m price, positive 1h price, 5m volume pace of at least 1.5×, and more 5m buys than sells. Requires $10K liquidity, $1K 5m volume, 10 trades, both price windows and a valid pace baseline.';

export function momentumChecks(token: ScannerToken): number | null {
  const pace = volumePace(token), {buys,sells} = token.txns.m5;
  if (pace === null || token.change.m5 === null || token.change.h1 === null ||
      (token.liquidity ?? 0) < 10000 || (token.volume.m5 ?? 0) < 1000 ||
      buys === null || sells === null || buys + sells < 10) return null;
  return [token.change.m5 > 0, token.change.h1 > 0, pace >= 1.5, buys > sells].filter(Boolean).length;
}

export function sortScannerTokens(tokens: ScannerToken[], sort: ScannerSort = 'pace', basis: CapBasis = 'marketCap') {
  function share(token: ScannerToken, side: 'buys'|'sells') {
    const counts = token.txns.m5;
    return reportedRate(counts[side], reportedCount(counts.buys, counts.sells));
  }
  const value = (token: ScannerToken): number | string | null =>
    sort === 'buyShare' ? share(token,'buys') : sort === 'sellShare' ? share(token,'sells') :
    sort === 'decline5m' ? token.change.m5 : sort === 'momentum' ? momentumChecks(token) : sort === 'pace' ? volumePace(token) : sort === 'pace1h' ? hourVolumePace(token) :
    sort === 'change5m' ? token.change.m5 : sort === 'change1h' ? token.change.h1 : sort === 'change24h' ? token.change.h24 :
      sort === 'liquidity' ? token.liquidity : sort === 'volume5m' ? token.volume.m5 : sort === 'volume1h' ? token.volume.h1 :
        sort === 'volume24h' ? token.volume.h24 : sort === 'trades5m' ? reportedCount(token.txns.m5.buys,token.txns.m5.sells) :
          sort === 'cap' ? token[basis] : sort === 'name' ? token.symbol || token.name || null : token.createdAt;
  const tieOrder=[...tokens].sort((a,b)=>(b.liquidity??-1)-(a.liquidity??-1)||a.mint.localeCompare(b.mint));
  return sortKnown(tieOrder,value,sort==='name'||sort==='decline5m'?'asc':'desc');
}

const geckoPageRetryMs = 400;
async function readDiscoveryPage(url: string, get: typeof fetch) {
  try {
    return await json(url, get);
  } catch (error) {
    if (!shouldRetryGeckoFailure(error)) throw error;
    await new Promise(resolve => setTimeout(resolve, geckoPageRetryMs));
    return json(url, get);
  }
}
function supplementShortFeed(feed: ScannerFeed, fallback: ScannerFeed): ScannerFeed {
  const seen = new Set(feed.tokens.map(token => token.mint));
  const added = fallback.tokens.filter(token => !seen.has(token.mint));
  return { ...feed, tokens: [...feed.tokens, ...added],
    sources: [...feed.sources, ...fallback.sources],
    poolsScanned: feed.poolsScanned + added.length,
    partial: feed.partial || fallback.partial };
}
async function json(url: string, get: typeof fetch, signal?: AbortSignal) {
  // Workers accepts manual/follow redirects. Manual leaves 3xx non-OK and never follows a provider redirect.
  const response = await get(url, { headers: { accept: url.startsWith(GECKO) ? 'application/json;version=20230203' : 'application/json' },
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'manual',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
  if (response.status === 429) throw new ProviderRateLimitError(retryAfterSeconds(response.headers.get('Retry-After')));
  if (!response.ok) throw new Error('Token source returned HTTP ' + response.status + '.');
  return response.json() as Promise<unknown>;
}
export function enrichScannerCaps(tokens: ScannerToken[], response: unknown, observedAt?: number): ScannerToken[] {
  const pairs = array(record(response).pairs);
  return tokens.map(token => {
    const matches = pairs.filter(value => {
      const pair = record(value);
      return pair.chainId === token.network && address(token.network, pair.pairAddress, true) === token.pool &&
        address(token.network, record(pair.baseToken).address) === token.mint;
    });
    if (matches.length !== 1) return token;
    const cap = nonnegative(record(matches[0]).marketCap);
    const sourceUrl = 'https://dexscreener.com/' + token.network + '/' + token.pool;
    const links = parseDexProjectLinks(record(matches[0]).info, { sourceUrl, observedAt: observedAt ?? token.checkedAt });
    // Metadata may be enriched even when Gecko already supplies the market cap.
    // Never mix volume windows, transaction counts, prices or liquidity across providers.
    return { ...token, projectLinks: mergeProjectLinks(token.projectLinks, links),
      ...(token.marketCap === null && cap !== null ? { marketCap: cap, marketCapSource: 'DEX Screener' as const, marketCapSourceUrl: sourceUrl } : {}) };
  });
}
async function addReportedCaps(feed: ScannerFeed, get: typeof fetch, clock: () => number): Promise<ScannerFeed> {
  const missingCaps = feed.tokens.some(token => token.marketCap === null);
  const missingLinks = feed.tokens.some(token => !token.projectLinks?.some(link => link.kind === 'x') || !token.projectLinks?.some(link => link.kind === 'website'));
  const candidates = feed.tokens.filter(token => token.marketCap === null ||
    !token.projectLinks?.some(link => link.kind === 'x') || !token.projectLinks?.some(link => link.kind === 'website'));
  const targets = candidates.slice(0, 120);
  if (!targets.length || feed.network === 'robinhood') return feed;
  const batches: ScannerToken[][] = [];
  for (let i = 0; i < targets.length; i += 30) batches.push(targets.slice(i, i + 30));
  const budget = AbortSignal.timeout(8000);
  const results = await Promise.allSettled(batches.map(batch => json(
    'https://api.dexscreener.com/latest/dex/pairs/' + feed.network + '/' + batch.map(token => token.pool).join(','), get, budget)));
  const replies = results.flatMap(result => result.status === 'fulfilled' && Array.isArray(record(result.value).pairs) ? array(record(result.value).pairs) : []);
  const failures = results.filter(result => result.status === 'rejected' || !Array.isArray(record(result.value).pairs)).length;
  const enrichment = failures === results.length ? 'unavailable' : failures > 0 || candidates.length > targets.length ? 'partial' : 'complete';
  return { ...feed, tokens: enrichScannerCaps(feed.tokens, { pairs: replies }, Math.floor(clock() / 1000)),
    marketCapEnrichment: missingCaps ? enrichment : 'not-needed',
    projectLinksEnrichment: missingLinks ? enrichment : 'not-needed' };
}
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
const pageDefinitions = [
  { id: 'trending-1', label: 'Trending · page 1', path: '/trending_pools?duration=1h&page=1' },
  { id: 'trending-2', label: 'Trending · page 2', path: '/trending_pools?duration=1h&page=2' },
  { id: 'top-1', label: 'Top pools · page 1', path: '/pools?page=1' },
  { id: 'top-2', label: 'Top pools · page 2', path: '/pools?page=2' },
  { id: 'new-1', label: 'New pools · page 1', path: '/new_pools?page=1' },
];

/** Shared provider requests are owned by the cache; cancelling one caller only cancels that caller's wait. */
export function createScannerLoader(get: typeof fetch = fetchPublicMarket, clock: () => number = Date.now) {
  const cache = new Map<string, { expires: number; feed: ScannerFeed }>();
  const pending = new Map<string, Promise<ScannerFeed>>();
  let profileCooldownUntil = 0;
  return async (network: SetupNetwork, signal?: AbortSignal, query?: string): Promise<ScannerFeed> => {
    if (!isScannerNetwork(network)) throw new Error('Choose a supported token network.');
    signal?.throwIfAborted();
    const search = query?.trim().slice(0, 100);
    if (query !== undefined && (!search || search.length < 2)) throw new Error('Enter at least two characters to search indexed tokens.');
    const key = network + ':' + (search ?? '');
    const saved = cache.get(key);
    if (saved && saved.expires > clock()) return saved.feed;
    let task = pending.get(key);
    if (!task) {
      task = (async () => {
        const checkedAt = Math.floor(clock() / 1000);
        const pages = search ? [{ id: 'search-1', label: 'Token search · page 1',
          url: GECKO + '/search/pools?' + new URLSearchParams({ query: search, network, page: '1', include: 'base_token,dex' }) }]
          : (network === 'solana' ? pageDefinitions : pageDefinitions.filter(page => page.id === 'trending-1' || page.id === 'top-1'))
            .map(page => ({ ...page, url: GECKO + '/networks/' + network + page.path + '&include=base_token%2Cdex' }));
        const results = await Promise.allSettled(pages.map(page => readDiscoveryPage(page.url, get)));
        const feed = collectScannerPools(network, pages.map((page, index) => ({ ...page,
          ...(results[index].status === 'fulfilled' ? { data: (results[index] as PromiseFulfilledResult<unknown>).value } : { failed: true }),
        })), checkedAt);
        let recovered: ScannerFeed | undefined;
        let profileFailure: unknown;
        const short = !feed.tokens.length;
        if (!search && short && (network === 'solana' || network === 'bsc')) {
          try {
            const remaining = Math.ceil((profileCooldownUntil - clock()) / 1000);
            if (remaining > 0) throw new ProviderRateLimitError(remaining);
            const fallback = await discoverDexProfiles(network, get, clock);
            if (fallback.tokens.length || feed.sources.some(source => source.status === 'ok')) {
              recovered = supplementShortFeed(feed, fallback);
            }
          } catch (error) {
            profileFailure = error;
            if (error instanceof ProviderRateLimitError && profileCooldownUntil <= clock()) {
              profileCooldownUntil = clock() + error.retryAfterSeconds * 1000;
            }
            feed.sources.push({ ...profileSource, status: 'failed', count: 0 });
            feed.partial = true;
          }
        }
        if (!recovered && !feed.sources.some(source => source.status === 'ok')) {
          if (search && (network === 'solana' || network === 'bsc')) {
            const requestedMint = address(network, search);
            const url = requestedMint ? 'https://api.dexscreener.com/token-pairs/v1/' + network + '/' + requestedMint
              : 'https://api.dexscreener.com/latest/dex/search?' + new URLSearchParams({ q: search });
            try {
              const response = await json(url, get);
              const fallback = collectDexScannerSearch(network, response, Math.floor(clock() / 1000), search);
              if (fallback?.tokens.length) recovered = { ...fallback, sources: [...feed.sources, ...fallback.sources], partial: true };
            } catch { /* Keep the original provider failure and its cooldown if the independent search is also unavailable. */ }
          }
          if (!recovered) {
            const limited = results.flatMap(result => result.status === 'rejected' && result.reason instanceof ProviderRateLimitError ? [result.reason] : []);
            if (profileFailure instanceof ProviderRateLimitError) limited.push(profileFailure);
            if (limited.length) throw new ProviderRateLimitError(Math.max(...limited.map(error => error.retryAfterSeconds)));
            const failures = results.map((result, index) => pages[index].id + ': ' + (result.status === 'rejected'
              ? result.reason instanceof Error ? result.reason.name + ': ' + result.reason.message.slice(0, 180) : 'Request failed'
              : 'Invalid provider response'));
            throw new Error('Token discovery is temporarily unavailable. A current scan is required before results can be shown.', { cause: new Error(failures.join('; ')) });
          }
        }
        const enriched = recovered ?? await addReportedCaps(search ? { ...feed, query: search } : feed, get, clock);
        cache.set(key, { expires: clock() + CACHE_MS, feed: enriched });
        noteCacheAge('scanner', enriched.checkedAt);
        if (cache.size > 30) cache.delete(cache.keys().next().value!);
        return enriched;
      })().finally(() => pending.delete(key));
      pending.set(key, task);
      retainMarketTask(task);
    }
    return abortable(task, signal);
  };
}
export async function dailyNewPools(signal: AbortSignal, get: typeof fetch = fetchPublicMarket): Promise<ScannerFeed> {
  const pages = await Promise.all([1,2,3].map(async page => {
    const source = {id:'daily-new-' + page, label:'GeckoTerminal new pools · page ' + page};
    try {
      const data = await json(GECKO + '/networks/solana/new_pools?page=' + page + '&include=base_token%2Cdex', get, signal);
      return {...source,data};
    } catch { return {...source,failed:true}; }
  }));
  return collectScannerPools('solana',pages,Math.floor(Date.now()/1000),'pool');
}

/** Bounded 24-hour discovery, only for a daily run with too few initial candidates. */
export async function dailyMarketSupplement(signal: AbortSignal, get: typeof fetch = fetchPublicMarket): Promise<ScannerFeed> {
  const network = 'solana', now = Math.floor(Date.now() / 1000);
  const pages = [1, 2].map(page => ({
    id: 'daily-trending-' + page,
    label: '24-hour trending · page ' + page,
    url: GECKO + '/networks/solana/trending_pools?duration=24h&page=' + page + '&include=base_token%2Cdex',
  }));
  const responses = await Promise.allSettled(pages.map(page => json(page.url, get, signal)));
  if (responses.every(response => response.status === 'rejected')) {
    const waits = responses.flatMap(response =>
      response.status === 'rejected' && response.reason instanceof ProviderRateLimitError ? [response.reason.retryAfterSeconds] : []);
    if (waits.length) throw new ProviderRateLimitError(Math.max(...waits));
  }
  return collectScannerPools(network, pages.map((page, i) => {
    const response = responses[i];
    return response.status === 'fulfilled' ? { ...page, data: response.value } : { ...page, failed: true };
  }), now);
}

const serverLoader = createScannerLoader();
export function tokenScanner(network: SetupNetwork, signal?: AbortSignal, query?: string): Promise<ScannerFeed> {
  signal?.throwIfAborted();
  if (query !== undefined) return serverLoader(network, signal, query);
  return abortable(sharedMarketSnapshot(network, () => serverLoader(network)) as Promise<ScannerFeed>,signal);
}

function isFeed(value: unknown, network: SetupNetwork): value is ScannerFeed {
  const data = record(value);
  return data.network === network && typeof data.checkedAt === 'number' && Number.isFinite(data.checkedAt) &&
    Array.isArray(data.tokens) && Array.isArray(data.sources) && data.limited === true &&
    data.tokens.every(value => { const token = record(value); return token.network === network &&
      !!address(network, token.mint) && !!address(network, token.pool, true) && token.pool !== token.mint &&
      typeof token.checkedAt === 'number' && !!token.volume && !!token.change && !!token.txns; });
}
async function fetchFeed(network: SetupNetwork, signal: AbortSignal, query?: string, workspace = false): Promise<ScannerFeed> {
  const params = new URLSearchParams({ network });
  if (workspace) params.set('mode', 'workspace');
  if (query !== undefined) params.set('q', query.trim().slice(0, 100));
  const response = await fetch('/api/token-scanner?' + params, { cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  if (response.status === 429) throw new ProviderRateLimitError(retryAfterSeconds(response.headers.get('Retry-After')));
  if (!response.ok) {
    const body = record(await response.json().catch(() => null));
    throw new Error(typeof body?.error === 'string' ? body.error : 'The market feed is temporarily unavailable.');
  }
  const value: unknown = await response.json();
  if (!isFeed(value, network)) throw new Error('Invalid scanner response.');
  return value;
}
export function fetchTokenScanner(network: SetupNetwork, signal: AbortSignal, workspace = false) {
  return fetchFeed(network, signal, undefined, workspace);
}
export function fetchScannerSearch(network: SetupNetwork, query: string, signal: AbortSignal) {
  return fetchFeed(network, signal, query, true);
}
