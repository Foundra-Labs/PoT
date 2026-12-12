import { decode58 } from './core.mjs';
import { parseDexProjectLinks, parseGeckoProjectLinks, mergeProjectLinks, type TokenProjectLink } from './token-project-links.mjs';
import { fetchPublicMarket, retainMarketTask } from './gecko-transport.mjs';

type TokenEvent = {
  kind?: unknown; mint?: unknown; ts?: unknown; pool?: unknown; name?: unknown; symbol?: unknown;
  graduated_after_s?: unknown; same_second?: unknown;
};
type EventsPage = { events?: TokenEvent[]; more?: boolean; next_since?: number; as_of?: string };
type EventObservation = { sourceUrl: string; sourceAsOf: number | null; checkedAt: number };
type Pair = {
  chainId?: string; dexId?: string; pairAddress?: string; baseToken?: { address?: string; name?: string; symbol?: string };
  marketCap?: number; fdv?: number; liquidity?: { usd?: number }; volume?: { m5?: number };
  priceChange?: { m5?: number }; txns?: { m5?: { buys?: number; sells?: number } };
  info?: { imageUrl?: string; websites?: unknown; socials?: unknown };
};

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isAddress = (value: unknown): value is string => {
  if (typeof value !== 'string' || !address.test(value)) return false;
  try { return decode58(value).length === 32; } catch { return false; }
};
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const amount = (value: unknown) => { const n = number(value); return n !== null && n >= 0 ? n : null; };
const count = (value: unknown) => { const n = amount(value); return n !== null && Number.isSafeInteger(n) ? n : null; };
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 100) || undefined : undefined;
const MARKET_LIMIT = 120;
const TARGET = 1_000_000;
export const MIN_SETUP_LIQUIDITY = 10_000;
const RECENT_POOL_SECONDS = 3600;
const POOL_PAGES = 3;

export const setupNetworks = {
  solana: 'Solana',
  robinhood: 'Robinhood Chain',
  bsc: 'BNB Smart Chain',
} as const;
export type SetupNetwork = keyof typeof setupNetworks;
export type EvmSetupNetwork = Exclude<SetupNetwork, 'solana'>;

type ListedToken = {
  mint: string; name?: string; symbol?: string; projectLinks?: TokenProjectLink[];
  icon?: string; market?: {
    marketCap: number | null; fdv: number | null; liquidity: number | null;
    volume: number | null; priceChange: number | null; buys: number | null; sells: number | null;
  };
  marketSource?: 'GeckoTerminal';
  rank?: { score: number; liquidity: number; activity: number; momentum: number; buyShare: number };
};
export type Bond = ListedToken & {
  bondedAt?: number; migratedAt?: number; pool?: string; secondsToBond?: number; sameSecond?: boolean;
  eventOrigin?: EventObservation & {
    network: 'solana'; mint: string; launchpad: 'Pump.fun'; provider: 'PumpData';
    kind: 'graduation' | 'migration'; eventAt: number;
  };
};
export type PoolSetup = ListedToken & {
  pool: string; createdAt: number; dex?: string; rank: NonNullable<ListedToken['rank']>;
};
export type PoolSetupFeed = {
  tokens: PoolSetup[]; checkedAt: number; poolsScanned: number; missingMetrics: number; truncated: boolean;
  projectLinksEnrichment?: 'complete' | 'partial' | 'unavailable' | 'not-needed';
};

type Relationship = { data?: { id?: string } };
type GeckoPool = {
  type?: string; id?: string;
  attributes?: {
    address?: string; name?: string; pool_created_at?: string; market_cap_usd?: unknown;
    fdv_usd?: unknown; reserve_in_usd?: unknown; price_change_percentage?: { m5?: unknown };
    volume_usd?: { m5?: unknown }; transactions?: { m5?: { buys?: unknown; sells?: unknown } };
  };
  relationships?: { base_token?: Relationship; dex?: Relationship };
};
type GeckoPage = {
  data: GeckoPool[];
  included?: { type: string; id: string; attributes?: { address?: string; name?: string; symbol?: string; image_url?: string; websites?: unknown; twitter_handle?: unknown } }[];
};
const evmToken = /^0x[0-9a-f]{40}$/i;
const evmPool = /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const nativeToken = /^0x(?:0{40}|e{40})$/i;
const geckoNumber = (value: unknown) => number(typeof value === 'string' && value.trim() ? Number(value) : value);

export function hasPoolMetrics(market: ListedToken['market']) {
  return !!market && [market.fdv, market.liquidity, market.volume].every(value => amount(value) !== null) &&
    number(market.priceChange) !== null && count(market.buys) !== null && count(market.sells) !== null;
}

function geckoMarket(a: NonNullable<GeckoPool['attributes']>) {
  return {
    marketCap: amount(geckoNumber(a.market_cap_usd)), fdv: amount(geckoNumber(a.fdv_usd)),
    liquidity: amount(geckoNumber(a.reserve_in_usd)), volume: amount(geckoNumber(a.volume_usd?.m5)),
    priceChange: geckoNumber(a.price_change_percentage?.m5),
    buys: count(geckoNumber(a.transactions?.m5?.buys)), sells: count(geckoNumber(a.transactions?.m5?.sells)),
  };
}

export function collectBonds(events: TokenEvent[], since: number, checkedAt = Date.now() / 1000,
  observations?: ReadonlyMap<TokenEvent, EventObservation>) {
  const byMint = new Map<string, Bond>();
  for (const event of events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
    const timestamp = number(event.ts);
    if (!isAddress(event.mint) || timestamp === null || timestamp <= 0 || timestamp > checkedAt ||
      (event.kind !== 'graduation' && event.kind !== 'migration')) continue;
    const bond = byMint.get(event.mint) ?? { mint: event.mint };
    bond.name = label(event.name) ?? bond.name;
    bond.symbol = label(event.symbol) ?? bond.symbol;
    let accepted = false;
    if (event.kind === 'graduation') {
      bond.bondedAt = Math.min(timestamp, bond.bondedAt ?? timestamp);
      bond.secondsToBond = amount(event.graduated_after_s) ?? bond.secondsToBond;
      if (typeof event.same_second === 'boolean') bond.sameSecond = event.same_second;
      accepted = true;
    } else if (isAddress(event.pool) && event.pool !== event.mint && timestamp <= (bond.migratedAt ?? Infinity)) {
      bond.migratedAt = timestamp;
      bond.pool = event.pool;
      accepted = true;
    }
    const observation = observations?.get(event);
    if (accepted && observation && (!bond.eventOrigin || timestamp < bond.eventOrigin.eventAt)) {
      bond.eventOrigin = { ...observation, network: 'solana', mint: event.mint,
        launchpad: 'Pump.fun', provider: 'PumpData', kind: event.kind, eventAt: timestamp };
    }
    byMint.set(event.mint, bond);
  }
  const eventTime = (bond: Bond) => bond.bondedAt ?? bond.migratedAt ?? 0;
  return Array.from(byMint.values()).filter(bond => eventTime(bond) >= since)
    .sort((a, b) => eventTime(b) - eventTime(a) || a.mint.localeCompare(b.mint));
}

export function addMarkets(tokens: Bond[], pairs: Pair[], now: number) {
  const byPool = new Map<string, Pair>(), conflicts = new Set<string>();
  for (const pair of pairs) {
    if (pair?.chainId !== 'solana' || pair.dexId !== 'pumpswap' || !isAddress(pair.pairAddress) ||
      !isAddress(pair.baseToken?.address) || pair.pairAddress === pair.baseToken.address || conflicts.has(pair.pairAddress)) continue;
    const prior = byPool.get(pair.pairAddress);
    if (prior && prior.baseToken?.address !== pair.baseToken.address) {
      byPool.delete(pair.pairAddress); conflicts.add(pair.pairAddress);
    } else if (!prior) byPool.set(pair.pairAddress, pair);
  }
  return tokens.map(bond => {
    const pair = bond.pool ? byPool.get(bond.pool) : undefined;
    if (!pair || pair.baseToken?.address !== bond.mint) return bond;
    const market = {
      marketCap: amount(pair.marketCap), fdv: amount(pair.fdv), liquidity: amount(pair.liquidity?.usd),
      volume: amount(pair.volume?.m5), priceChange: number(pair.priceChange?.m5),
      buys: count(pair.txns?.m5?.buys), sells: count(pair.txns?.m5?.sells),
    };
    return {
      ...bond, market, icon: labelUrl(pair.info?.imageUrl), rank: rankSetup(market, bond.migratedAt, now),
      projectLinks: parseDexProjectLinks(pair.info, { sourceUrl: 'https://dexscreener.com/solana/' + bond.pool, observedAt: now }),
      name: label(pair.baseToken.name) ?? bond.name, symbol: label(pair.baseToken.symbol) ?? bond.symbol,
    };
  });
}

function labelUrl(value: unknown) {
  return typeof value === 'string' && value.length <= 500 && value.startsWith('https://') ? value : undefined;
}

export function rankSetup(market: NonNullable<ListedToken['market']>, openedAt: number | undefined, now: number) {
  const { fdv, liquidity, volume, priceChange, buys, sells } = market;
  if (!hasPoolMetrics(market) || openedAt === undefined || !Number.isFinite(openedAt) || openedAt <= 0 || !Number.isFinite(now) || now - openedAt < 300 ||
      fdv === null || fdv <= 0 || fdv >= TARGET || liquidity === null || liquidity < MIN_SETUP_LIQUIDITY ||
      volume === null || priceChange === null || buys === null || sells === null || buys + sells < 10) return;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const factors = {
    liquidity: Math.round(30 * clamp(liquidity / 50_000)),
    activity: Math.round(25 * clamp(volume / 30_000)),
    momentum: Math.round(25 * clamp((priceChange + 10) / 35)),
    buyShare: Math.round(20 * clamp((buys / (buys + sells) - 0.4) / 0.25)),
  };
  return { ...factors, score: Object.values(factors).reduce((sum, points) => sum + points, 0) };
}

export type BondFeed = {
  preview?: boolean;
  tokens: Bond[]; checkedAt: number; sourceAsOf: number; truncated: boolean; marketFailures: number; marketLimit: number;
};

export function collectPoolSetups(network: EvmSetupNetwork, pages: GeckoPage[], checkedAt: number): PoolSetupFeed {
  const since = checkedAt - RECENT_POOL_SECONDS;
  const prefix = network + '_';
  const metadata = new Map(pages.flatMap(page => page.included ?? []).filter(item => item && typeof item.type === 'string' && typeof item.id === 'string')
    .map(item => [item.type + ':' + item.id, item.attributes]));
  const pools = new Set<string>();
  const byToken = new Map<string, PoolSetup>();
  let coversWindow = false;
  let missingMetrics = 0;
  for (const { data } of pages) {
    for (const row of data) {
      const a = row?.attributes;
      if (row?.type !== 'pool' || !a) continue;
      const createdAt = Date.parse(a.pool_created_at ?? '') / 1000;
      if (!Number.isFinite(createdAt)) continue;
      const baseId = row.relationships?.base_token?.data?.id;
      const mint = typeof baseId === 'string' && baseId.startsWith(prefix) ? baseId.slice(prefix.length).toLowerCase() : '';
      const pool = typeof a.address === 'string' ? a.address.toLowerCase() : '';
      const poolId = typeof row.id === 'string' ? row.id.toLowerCase() : undefined;
      const token = metadata.get('token:' + baseId);
      // Some launchpad entries use the token contract itself as the pool ID.
      if (createdAt > checkedAt || !evmToken.test(mint) || nativeToken.test(mint) ||
          !evmPool.test(pool) || nativeToken.test(pool) || pool === mint || pools.has(pool) ||
          (poolId !== undefined && poolId !== prefix + pool) ||
          (token?.address !== undefined && (typeof token.address !== 'string' || token.address.toLowerCase() !== mint))) continue;
      if (createdAt < since) { coversWindow = true; continue; }
      pools.add(pool);
      const market = geckoMarket(a);
      if (!hasPoolMetrics(market)) missingMetrics++;
      const rank = rankSetup(market, createdAt, checkedAt);
      if (!rank) continue;
      const prior = byToken.get(mint);
      if (prior && (prior.rank.score > rank.score ||
          (prior.rank.score === rank.score && (prior.market?.liquidity ?? 0) >= (market.liquidity ?? 0)))) continue;
      const dexId = row.relationships?.dex?.data?.id;
      byToken.set(mint, {
        mint, pool, createdAt, market, rank,
        name: label(token?.name) ?? label(a.name),
        symbol: label(token?.symbol), icon: labelUrl(token?.image_url),
        projectLinks: parseGeckoProjectLinks(token, { sourceUrl: 'https://www.geckoterminal.com/' + network + '/pools/' + pool, observedAt: checkedAt }),
        dex: label(metadata.get('dex:' + dexId)?.name) ?? label(dexId),
      });
    }
  }
  return {
    tokens: [...byToken.values()], checkedAt, poolsScanned: pools.size, missingMetrics,
    truncated: pages.length < POOL_PAGES || (!coversWindow && pages.every(page => page.data.length >= 20)),
  };
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetchPublicMarket(url, { headers: { accept: 'application/json' }, ...init, redirect: 'manual', signal: init?.signal ?? AbortSignal.timeout(6500) });
  if (!response.ok) throw new Error(`Feed provider returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

export function addBackupMarkets(tokens: Bond[], pages: GeckoPage[], now: number) {
  const markets = new Map(pages.flatMap(page => page.data)
    .filter(row => row?.type === 'pool' && row.relationships?.dex?.data?.id === 'pumpswap')
    .map(row => [row.attributes?.address, row]));
  const metadata = new Map(pages.flatMap(page => page.included ?? [])
    .filter(item => item?.type === 'token' && typeof item.id === 'string').map(item => [item.id, item.attributes]));
  return tokens.map(bond => {
    if (!bond.pool || hasPoolMetrics(bond.market)) return bond;
    const row = markets.get(bond.pool);
    const baseId = 'solana_' + bond.mint;
    if (!row?.attributes || row.relationships?.base_token?.data?.id !== baseId ||
      (row.id !== undefined && row.id !== 'solana_' + bond.pool)) return bond;
    const market = geckoMarket(row.attributes);
    if (!hasPoolMetrics(market) && (market.liquidity === null || bond.market?.liquidity != null)) return bond;
    const token = metadata.get(baseId);
    if (token?.address !== undefined && token.address !== bond.mint) return bond;
    return {
      ...bond, market, marketSource: 'GeckoTerminal' as const,
      projectLinks: mergeProjectLinks(bond.projectLinks, parseGeckoProjectLinks(token, { sourceUrl: 'https://www.geckoterminal.com/solana/pools/' + bond.pool, observedAt: now })),
      icon: labelUrl(token?.image_url) ?? bond.icon,
      name: label(token?.name) ?? bond.name, symbol: label(token?.symbol) ?? bond.symbol,
      rank: rankSetup(market, bond.migratedAt, now),
    };
  });
}

export async function recoverSolanaMarkets(feed: BondFeed, signal: AbortSignal): Promise<BondFeed> {
  const pools = [...new Set(feed.tokens.flatMap(bond =>
    isAddress(bond.pool) && !hasPoolMetrics(bond.market) ? [bond.pool] : []))].slice(0, 40);
  if (!pools.length) return feed;
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  const batches = [pools.slice(0, 20), pools.slice(20)].filter(batch => batch.length);
  const results = await Promise.allSettled(batches.map(async batch => {
    const page = await getJson<GeckoPage>(`https://api.geckoterminal.com/api/v2/networks/solana/pools/multi/${batch.join(',')}?include=base_token`, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: requestSignal,
    });
    if (!Array.isArray(page?.data) || (page.included != null && !Array.isArray(page.included))) throw new Error('Invalid backup pool response');
    return page;
  }));
  signal.throwIfAborted();
  const pages = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  return pages.length ? { ...feed, tokens: addBackupMarkets(feed.tokens, pages, Math.floor(Date.now() / 1000)) } : feed;
}

export async function loadBondEvents(init?: RequestInit): Promise<BondFeed> {
  const checkedAt = Math.floor(Date.now() / 1000);
  const start = checkedAt - 3600;
  const events: TokenEvent[] = [];
  const observations = new Map<TokenEvent, EventObservation>();
  let cursor = start;
  let sourceAsOf = 0;
  let truncated = true;
  for (let page = 0; page < 5; page++) {
    const sourceUrl = `https://pumpdata.fun/events/since.json?kinds=graduation,migration&since=${cursor}`;
    let data: EventsPage;
    try {
      data = await getJson<EventsPage>(sourceUrl, init);
      if (!Array.isArray(data.events) || typeof data.more !== 'boolean') throw new Error('Invalid events response');
    } catch (error) {
      if (page === 0) throw error;
      break;
    }
    const asOf = Date.parse(data.as_of ?? '') / 1000;
    const pageAsOf = Number.isFinite(asOf) && asOf > 0 && asOf <= checkedAt + 60 ? asOf : null;
    if (pageAsOf !== null) sourceAsOf = Math.max(sourceAsOf, pageAsOf);
    // The provider explicitly scopes this endpoint to Pump.fun graduation/migration
    // events: https://pumpdata.fun/openapi.json (/events/since.json). A PumpSwap
    // market alone cannot establish this origin. Keep each event's own page watermark.
    const observation = { sourceUrl, sourceAsOf: pageAsOf, checkedAt };
    for (const event of data.events) observations.set(event, observation);
    events.push(...data.events);
    if (!data.more) { truncated = false; break; }
    if (typeof data.next_since !== 'number' || !Number.isFinite(data.next_since) || data.next_since <= cursor || data.next_since > checkedAt) break;
    cursor = data.next_since;
  }
  return { tokens: collectBonds(events, start, checkedAt, observations), checkedAt, sourceAsOf, truncated, marketFailures: 0, marketLimit: MARKET_LIMIT };
}

async function loadFeed(): Promise<BondFeed> {
  // One deadline spans all event pages; the parallel market phase keeps its 6.5s limit.
  const feed = await loadBondEvents({ signal: AbortSignal.timeout(9000) });
  const batches: string[][] = [];
  const mints = feed.tokens.filter(bond => bond.pool).slice(0, MARKET_LIMIT).map(bond => bond.mint);
  for (let i = 0; i < mints.length; i += 30) batches.push(mints.slice(i, i + 30));
  const markets = await Promise.allSettled(batches.map(async batch => {
    const data = await getJson<Pair[]>(`https://api.dexscreener.com/tokens/v1/solana/${batch.join(',')}`);
    if (!Array.isArray(data)) throw new Error('Invalid market response');
    return data;
  }));
  return {
    ...feed,
    tokens: addMarkets(feed.tokens, markets.flatMap(batch => batch.status === 'fulfilled' ? batch.value : []), feed.checkedAt),
    marketFailures: markets.filter(batch => batch.status === 'rejected').length,
  };
}

let cached: BondFeed | undefined;
let loadingFeed: Promise<BondFeed> | undefined;
export async function newlyBonded() {
  if (cached && Date.now() / 1000 >= cached.checkedAt && Date.now() / 1000 - cached.checkedAt < 20) return cached;
  if (!loadingFeed) {
    loadingFeed = loadFeed().then(feed => { cached = feed; return feed; })
      .finally(() => { loadingFeed = undefined; });
    retainMarketTask(loadingFeed);
  }
  return loadingFeed;
}

export async function solanaFeedFallback(signal: AbortSignal): Promise<BondFeed> {
  const feed = await loadBondEvents({
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
  });
  return recoverSolanaMarkets(feed, signal);
}

/** Current pair metadata only, attached to the exact network, pool and base contract. */
export function addPoolSetupLinks(network: EvmSetupNetwork, tokens: PoolSetup[], pairs: Pair[], observedAt: number) {
  return tokens.map(token => {
    const matches = pairs.filter(pair => pair?.chainId === network &&
      typeof pair.pairAddress === 'string' && pair.pairAddress.toLowerCase() === token.pool &&
      typeof pair.baseToken?.address === 'string' && pair.baseToken.address.toLowerCase() === token.mint);
    if (matches.length !== 1) return token;
    return { ...token, projectLinks: mergeProjectLinks(token.projectLinks, parseDexProjectLinks(matches[0].info, {
      sourceUrl: 'https://dexscreener.com/' + network + '/' + token.pool, observedAt,
    })) };
  });
}

async function addPoolProjectLinks(network: EvmSetupNetwork, feed: PoolSetupFeed, signal: AbortSignal): Promise<PoolSetupFeed> {
  if (network !== 'bsc') return feed;
  const candidates = feed.tokens.filter(token => !token.projectLinks?.some(link => link.kind === 'x') ||
    !token.projectLinks?.some(link => link.kind === 'website'));
  const targets = candidates.slice(0, 60);
  if (!targets.length) return { ...feed, projectLinksEnrichment: 'not-needed' };
  const batches: PoolSetup[][] = [];
  for (let offset = 0; offset < targets.length; offset += 30) batches.push(targets.slice(offset, offset + 30));
  // Keep optional metadata inside the existing 12s chain-scan request deadline
  // after its discovery phase (up to 9s); a slow metadata provider leaves links absent.
  const budget = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
  const results = await Promise.allSettled(batches.map(async batch => {
    const response = await getJson<{ pairs?: Pair[] }>('https://api.dexscreener.com/latest/dex/pairs/' + network + '/' +
      batch.map(token => token.pool).join(','), { signal: budget, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!Array.isArray(response?.pairs)) throw new Error('Invalid project metadata response');
    return response.pairs;
  }));
  signal.throwIfAborted();
  const failures = results.filter(result => result.status === 'rejected').length;
  const pairs = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  return { ...feed, tokens: addPoolSetupLinks(network, feed.tokens, pairs, Math.floor(Date.now() / 1000)),
    projectLinksEnrichment: failures === results.length ? 'unavailable' :
      failures || candidates.length > targets.length ? 'partial' : 'complete' };
}

const poolCache = new Map<EvmSetupNetwork, PoolSetupFeed>();
export async function newPoolSetups(network: EvmSetupNetwork, signal: AbortSignal) {
  if (network !== 'bsc' && network !== 'robinhood') throw new Error('Choose a supported pool network.');
  signal.throwIfAborted();
  const checkedAt = Math.floor(Date.now() / 1000);
  const cachedPools = poolCache.get(network);
  if (cachedPools && checkedAt >= cachedPools.checkedAt && checkedAt - cachedPools.checkedAt < 60) return cachedPools;

  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
  const results = await Promise.allSettled(Array.from({ length: POOL_PAGES }, async (_, index) => {
    const url = `https://api.geckoterminal.com/api/v2/networks/${network}/new_pools?include=base_token%2Cdex&page=${index + 1}`;
    const page = await getJson<GeckoPage>(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: requestSignal,
    });
    if (!Array.isArray(page?.data) || (page.included != null && !Array.isArray(page.included))) {
      throw new Error('Invalid pool response');
    }
    return page;
  }));
  signal.throwIfAborted();
  const pages = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (!pages.length) throw new Error('GeckoTerminal pool feed unavailable');

  const feed = await addPoolProjectLinks(network, collectPoolSetups(network, pages, checkedAt), signal);
  poolCache.set(network, feed);
  return feed;
}
