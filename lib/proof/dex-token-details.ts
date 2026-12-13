import { tokenImageAddress, type TokenNetwork } from './token-metadata';
import { decode58 } from './core.mjs';
import { marketPoolAddress } from './market-chart';
import { fetchPublicMarket } from './gecko-transport.mjs';

const DEX = 'https://api.dexscreener.com';
const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
type Retrieved = { value: unknown; checkedAt: number };
const cache = new Map<string, { expires: number; response: Promise<Retrieved> }>();
type RecordValue = Record<string, unknown>;
type Link = { label: string; url: string };
type Pair = { address: string; name: string; venue: string; liquidity: number | null; volume: number | null; boosts: number | null };
type Order = { label: string; profile: boolean; status: string; paidAt: number | null };
type About = { description: string; links: Link[]; source: string };
export type DexPayments = { orders: Order[]; paidBoosts: number | null };
export type DexTokenDetails = {
  about: About | null; pairs: Pair[] | null; pairSource: 'DEX Screener' | 'GeckoTerminal';
  activeBoosts: number | null; latestBoost: number | null; listedBoostTotal: number | null; checkedAt: number;
};

const record = (value: unknown): RecordValue | undefined => value != null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const number = (value: unknown): number | null => {
  const amount = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? amount : null;
};

function publicUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return parsed.href;
  } catch {}
}

function linksFrom(value: unknown): Link[] {
  return rows(value).flatMap(item => {
    const row = record(item);
    const url = publicUrl(row?.url);
    if (!url) return [];
    const label = text(row?.label, 32) || text(row?.type, 32) || new URL(url).hostname.replace(/^www\./, '');
    return [{ label, url }];
  });
}

function read(url: string, refresh = false) {
  const known = cache.get(url);
  if (!refresh && known && known.expires > Date.now()) return known.response;
  const response = fetchPublicMarket(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6500),
    headers: { accept: 'application/json' }, redirect: 'manual',
  }).then(async result => {
    if (!result.ok) throw new Error('Token data unavailable.');
    return { value: await result.json() as unknown, checkedAt: Date.now() };
  }).catch(() => ({ value: null, checkedAt: Date.now() }));
  cache.delete(url);
  cache.set(url, { expires: Date.now() + 120_000, response });
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  return response;
}

const orderLabels: Readonly<Record<string, string>> = {
  tokenProfile: 'Token profile', communityTakeover: 'Community takeover',
  tokenAd: 'Token ad', trendingBarAd: 'Trending bar ad',
};

function paidTime(value: unknown) {
  const amount = number(value);
  if (!amount) return null;
  const millis = amount < 1e12 ? amount * 1000 : amount;
  return Number.isFinite(new Date(millis).getTime()) ? millis : null;
}

export function parseDexPayments(value: unknown): DexPayments | null {
  const body = record(value);
  const raw = Array.isArray(value) ? value : body?.orders;
  if (!Array.isArray(raw)) return null;
  const orders = raw.flatMap((item): Order[] => {
    const row = record(item);
    const type = text(row?.type, 60);
    if (!Object.hasOwn(orderLabels, type)) return [];
    return [{
      label: orderLabels[type], profile: type === 'tokenProfile',
      status: text(row?.status, 30).replace(/[-_]/g, ' ') || 'status unavailable',
      paidAt: paidTime(row?.paymentTimestamp),
    }];
  }).sort((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0));
  const paidBoosts = rows(body?.boosts).flatMap(item => {
    const row = record(item);
    const amount = number(row?.amount);
    return amount != null && paidTime(row?.paymentTimestamp) ? [amount] : [];
  });
  return { orders, paidBoosts: paidBoosts.length ? paidBoosts.reduce((a, b) => a + b, 0) : null };
}

export function dexPaymentLabel(result: DexPayments | null) {
  if (result === null) return 'Payment unavailable';
  if (result.orders.some(order => order.profile && order.paidAt !== null)) return 'Profile paid';
  if (result.orders.some(order => !order.profile && order.paidAt !== null) || result.paidBoosts) return 'Paid promotion';
  if (result.orders.some(order => order.profile)) return 'Profile order listed';
  return 'No paid order listed';
}

export async function loadDexPayments(network: TokenNetwork, address: string, refresh = false) {
  const mint = tokenImageAddress(network, address);
  return mint ? parseDexPayments((await read(DEX + '/orders/v1/' + network + '/' + mint, refresh)).value) : null;
}

function uniquePairs(items: Pair[]) {
  const pairs = new Map<string, Pair>();
  for (const pair of items.sort((a, b) => (b.liquidity ?? -1) - (a.liquidity ?? -1))) {
    if (!pairs.has(pair.address)) pairs.set(pair.address, pair);
  }
  return [...pairs.values()];
}

export function parseDexPairs(value: unknown, network: TokenNetwork, mint: string): Pair[] | null {
  if (!Array.isArray(value)) return null;
  return uniquePairs(value.flatMap((item): Pair[] => {
    const row = record(item);
    const base = record(row?.baseToken), quote = record(row?.quoteToken);
    const isBase = tokenImageAddress(network, base?.address) === mint;
    const address = marketPoolAddress(network, row?.pairAddress);
    if (row?.chainId !== network || !address || (!isBase && tokenImageAddress(network, quote?.address) !== mint)) return [];
    return [{
      address, name: [text(base?.symbol, 24), text(quote?.symbol, 24)].filter(Boolean).join(' / ') || 'Market pair',
      venue: text(row.dexId, 40) || 'DEX',
      liquidity: number(record(row.liquidity)?.usd), volume: number(record(row.volume)?.h24),
      boosts: isBase ? number(record(row.boosts)?.active) : null,
    }];
  }));
}

export function parseGeckoPairs(value: unknown, network: TokenNetwork, mint: string): Pair[] | null {
  const data = record(value)?.data;
  if (!Array.isArray(data)) return null;
  const requestedId = network + '_' + mint;
  return uniquePairs(data.flatMap((item): Pair[] => {
    const row = record(item);
    const a = record(row?.attributes), relationships = record(row?.relationships);
    const ids = ['base_token', 'quote_token'].map(key => text(record(record(relationships?.[key])?.data)?.id, 110));
    if (network !== 'solana') for (let i = 0; i < ids.length; i++) ids[i] = ids[i].toLowerCase();
    const address = marketPoolAddress(network, a?.address);
    const id = typeof row?.id === 'string' ? network === 'solana' ? row.id : row.id.toLowerCase() : undefined;
    if (row?.type !== 'pool' || !address || !ids.includes(requestedId) || (id !== undefined && id !== network + '_' + address)) return [];
    return [{
      address, name: text(a?.name, 70) || 'Market pair',
      venue: text(record(record(relationships?.dex)?.data)?.id, 40) || 'DEX',
      liquidity: number(a?.reserve_in_usd), volume: number(record(a?.volume_usd)?.h24), boosts: null,
    }];
  }));
}

function matchDexProfile(value: unknown, network: TokenNetwork, mint: string) {
  return (Array.isArray(value) ? value : [value]).map(record).find(row =>
    row?.chainId === network && tokenImageAddress(network, row.tokenAddress) === mint);
}

export function parseGeckoAbout(value: unknown, network: TokenNetwork, mint: string) {
  const row = record(record(value)?.data);
  const attributes = record(row?.attributes);
  const empty = { description: '', links: [] as Link[] };
  const listingAddress = tokenImageAddress(network, attributes?.address);
  if (listingAddress !== mint) return empty;
  const description = text(attributes?.description, 1200);
  const mentioned = (description.match(/[A-Za-z0-9]+/g) ?? []).flatMap(word => {
    const address = tokenImageAddress(network, word);
    return address && (network !== 'solana' || decode58(address).length === 32) ? [address] : [];
  });
  // Some aggregated profiles reuse a description and links from a token with the same symbol.
  if (mentioned.length > 0 && !mentioned.includes(mint)) return empty;
  const twitter = text(attributes?.twitter_handle, 32);
  const telegram = text(attributes?.telegram_handle, 34);
  return {
    description,
    links: linksFrom([
      ...rows(attributes?.websites).map(url => ({ url, label: 'Website' })),
      { label: 'X', url: /^[A-Za-z0-9_]{1,25}$/.test(twitter) ? 'https://x.com/' + twitter : undefined },
      { label: 'Telegram', url: /^[A-Za-z0-9_]{1,34}$/.test(telegram) ? 'https://t.me/' + telegram : undefined },
      { label: 'Discord', url: attributes?.discord_url },
    ]),
  };
}

export async function loadDexTokenDetails(network: TokenNetwork, address: string, refresh = false): Promise<DexTokenDetails> {
  const mint = tokenImageAddress(network, address);
  const empty: DexTokenDetails = { about: null, pairs: null, pairSource: 'DEX Screener', activeBoosts: null, latestBoost: null, listedBoostTotal: null, checkedAt: Date.now() };
  if (!mint) return empty;
  const [pairResult, profileResult, boostResult] = await Promise.all([
    read(DEX + '/token-pairs/v1/' + network + '/' + mint, refresh),
    read(DEX + '/token-profiles/recent-updates/v1', refresh),
    read(DEX + '/token-boosts/latest/v1', refresh),
  ]);
  const pairData = pairResult.value, profileData = profileResult.value, boostData = boostResult.value;
  const profile = matchDexProfile(profileData, network, mint), boost = matchDexProfile(boostData, network, mint);
  const dexPairs = parseDexPairs(pairData, network, mint);
  const matchingPairs = rows(pairData).map(record).filter(row =>
    row?.chainId === network && tokenImageAddress(network, record(row.baseToken)?.address) === mint);
  const dexLinks = [
    ...linksFrom(profile?.links), ...linksFrom(boost?.links),
    ...matchingPairs.slice(0, 4).flatMap(row => {
      const info = record(row?.info);
      return [...linksFrom(info?.websites), ...linksFrom(info?.socials)];
    }),
  ];
  const description = text(profile?.description, 1200) || text(boost?.description, 1200);
  const geckoUrl = GECKO + '/' + network + '/tokens/' + mint;
  const [infoResult, poolResult] = await Promise.all([
    description && dexLinks.length ? Promise.resolve(null) : read(geckoUrl + '/info', refresh),
    dexPairs?.length ? Promise.resolve(null) : read(geckoUrl + '/pools', refresh),
  ]);
  const other = parseGeckoAbout(infoResult?.value, network, mint);
  const fallback = parseGeckoPairs(poolResult?.value, network, mint);
  const pairs = dexPairs?.length ? dexPairs : fallback ?? dexPairs;
  const allLinks = [...new Map([...dexLinks, ...other.links].map(link => [link.url, link])).values()].slice(0, 8);
  const active = (dexPairs ?? []).flatMap(pair => pair.boosts === null ? [] : [pair.boosts]);
  return {
    about: description || other.description || allLinks.length ? {
      description: description || other.description, links: allLinks,
      source: other.description && !description && !dexLinks.length ? 'GeckoTerminal' :
        (other.description && !description || other.links.length) && (description || dexLinks.length) ? 'DEX Screener and GeckoTerminal' :
          description || dexLinks.length ? 'DEX Screener' : 'GeckoTerminal',
    } : null,
    pairs,
    pairSource: dexPairs?.length || !fallback ? 'DEX Screener' : 'GeckoTerminal',
    activeBoosts: active.length ? Math.max(...active) : null,
    latestBoost: number(boost?.amount),
    listedBoostTotal: number(boost?.totalAmount),
    checkedAt: dexPairs?.length || !fallback ? pairResult.checkedAt : poolResult!.checkedAt,
  };
}

export async function loadPotPairs(mint: string, refresh = false) {
  if (!tokenImageAddress('solana', mint)) throw new Error('Choose a valid Solana token address.');
  const { value: data } = await read(DEX + '/token-pairs/v1/solana/' + mint, refresh);
  if (!Array.isArray(data)) throw new Error('POT pair data is temporarily unavailable.');
  const pairs = new Map<string, {
    pool: string; mint: string; name: string; symbol: string; venue: string; liquidity: number | null; createdAt: number | null;
  }>();
  for (const value of data) {
    const row = record(value);
    if (row?.chainId !== 'solana') continue;
    const base = record(row.baseToken), quote = record(row.quoteToken);
    const other = base?.address === mint ? quote : quote?.address === mint ? base : undefined;
    const token = tokenImageAddress('solana', other?.address);
    const pool = marketPoolAddress('solana', row.pairAddress);
    if (!pool || !token || token === mint || pairs.has(pool)) continue;
    pairs.set(pool, {
      pool, mint: token, name: text(other?.name, 100) || token,
      symbol: text(other?.symbol, 24) || 'Token', venue: text(row.dexId, 30),
      liquidity: number(record(row.liquidity)?.usd), createdAt: paidTime(row.pairCreatedAt),
    });
  }
  return [...pairs.values()].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}
