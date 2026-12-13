import { tokenIconUrl, tokenImageAddress, type TokenNetwork } from './token-metadata';
import { marketPoolAddress, type TokenMarketLookup } from './market-chart';
import { parseDexPairs, parseGeckoPairs } from './dex-token-details';
import { fetchPublicMarket, retainMarketTask } from './gecko-transport.mjs';

type Provider = 'DEX Screener' | 'GeckoTerminal';
type Fields = Record<string, unknown>;
type Candidate = Omit<TokenMarketLookup, 'checkedAt' | 'partial' | 'reason'> & { pool: string; source: Provider; sourceUrl: string };
const record = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, limit = 100) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit) || undefined : undefined;
const positive = (value: unknown) => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : null;
};

export function resolvableMarketMint(network: TokenNetwork, value: unknown) {
  const mint = tokenImageAddress(network, value);
  if (!mint || (network === 'solana' ? mint === '11111111111111111111111111111111' : /^0x(?:0{40}|e{40})$/i.test(mint))) return undefined;
  return mint;
}

/** Select only an exact base-token market with observed positive liquidity and recent trading. */
export function tokenMarketCandidate(value: unknown, network: TokenNetwork, mint: string, provider: Provider): Candidate | null {
  const exactMint = resolvableMarketMint(network, mint);
  if (!exactMint) return null;
  if (provider === 'DEX Screener') {
    if (!Array.isArray(value)) throw new Error('Token pair source is unavailable.');
    const raw = value.map(record).filter(pair => pair.chainId === network &&
      tokenImageAddress(network, record(pair.baseToken).address) === exactMint &&
      positive(record(pair.liquidity).usd) !== null && positive(record(pair.volume).h1) !== null);
    const selected = parseDexPairs(raw, network, exactMint)?.[0];
    if (!selected || !(selected.liquidity! > 0)) return null;
    const pair = raw.find(pair => marketPoolAddress(network, pair.pairAddress) === selected.address &&
      positive(record(pair.liquidity).usd) === selected.liquidity)!;
    const base = record(pair.baseToken);
    return { network, mint: exactMint, pool: selected.address,
      name: text(base.name), symbol: text(base.symbol, 30), icon: tokenIconUrl(record(pair.info).imageUrl),
      liquidityUsd: selected.liquidity, volume1hUsd: positive(record(pair.volume).h1), source: provider,
      sourceUrl: 'https://dexscreener.com/' + network + '/' + selected.address };
  }
  const body = record(value);
  if (!Array.isArray(body.data)) throw new Error('Token pair source is unavailable.');
  const raw = body.data.map(record).filter(pair => {
    const id = record(record(record(pair.relationships).base_token).data).id;
    const wanted = network + '_' + exactMint;
    const baseMatches = typeof id === 'string' && (network === 'solana' ? id === wanted : id.toLowerCase() === wanted);
    return baseMatches && positive(record(pair.attributes).reserve_in_usd) !== null && positive(record(record(pair.attributes).volume_usd).h1) !== null;
  });
  const selected = parseGeckoPairs({ data: raw }, network, exactMint)?.[0];
  if (!selected || !(selected.liquidity! > 0)) return null;
  const pair = raw.find(pair => parseGeckoPairs({ data: [pair] }, network, exactMint)?.[0]?.address === selected.address &&
    positive(record(pair.attributes).reserve_in_usd) === selected.liquidity)!;
  const included = rows(body.included).map(record).find(token => token.type === 'token' &&
    (network === 'solana' ? token.id === network + '_' + exactMint : typeof token.id === 'string' && token.id.toLowerCase() === network + '_' + exactMint) &&
    tokenImageAddress(network, record(token.attributes).address) === exactMint);
  const metadata = record(included?.attributes);
  return { network, mint: exactMint, pool: selected.address,
    name: text(metadata.name), symbol: text(metadata.symbol, 30), icon: tokenIconUrl(metadata.image_url),
    liquidityUsd: selected.liquidity, volume1hUsd: positive(record(record(pair.attributes).volume_usd).h1), source: provider,
    sourceUrl: 'https://www.geckoterminal.com/' + network + '/pools/' + selected.address };
}

export function createTokenMarketLoader(get: typeof fetch = fetchPublicMarket, clock: () => number = Date.now) {
  const completed = new Map<string, { until: number; result: TokenMarketLookup }>();
  const pending = new Map<string, Promise<TokenMarketLookup>>();
  return async (network: TokenNetwork, address: string): Promise<TokenMarketLookup> => {
    const mint = resolvableMarketMint(network, address);
    if (!mint) throw new Error('Choose a valid token contract.');
    const key = network + ':' + mint, cached = completed.get(key);
    if (cached && cached.until > clock()) return cached.result;
    const running = pending.get(key);
    if (running) return running;
    const task = (async () => {
      const budget = AbortSignal.timeout(10000);
      const providers: [Provider, string][] = [
        ['DEX Screener', 'https://api.dexscreener.com/token-pairs/v1/' + network + '/' + mint],
        ['GeckoTerminal', 'https://api.geckoterminal.com/api/v2/networks/' + network + '/tokens/' + mint + '/pools?include=base_token&page=1'],
      ];
      let failed = 0, returned = 0;
      for (const [provider, url] of providers) {
        try {
          const response = await get(url, { headers: { accept: 'application/json' }, credentials: 'omit',
            redirect: 'manual', signal: AbortSignal.any([budget, AbortSignal.timeout(4500)]) });
          if (!response.ok) throw new Error('Token pair source unavailable.');
          const raw = await response.text();
          if (raw.length > 2_000_000) throw new Error('Token pair response exceeded its limit.');
          const candidate = tokenMarketCandidate(JSON.parse(raw), network, mint, provider);
          returned++;
          if (candidate) return { ...candidate, checkedAt: clock(), partial: failed > 0 };
        } catch { failed++; }
      }
      return { network, mint, pool: null, checkedAt: clock(), liquidityUsd: null, volume1hUsd: null,
        reason: returned ? 'no-active-pool' as const : 'source-unavailable' as const, partial: failed > 0 };
    })().then(result => {
      // Preserve the original receipt clock; never cache an outage as a successful lookup.
      if (result.reason !== 'source-unavailable') {
        completed.delete(key); completed.set(key, { until: clock() + 60000, result });
        if (completed.size > 128) completed.delete(completed.keys().next().value!);
      }
      return result;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    retainMarketTask(task);
    return task;
  };
}

export const fetchTokenMarket = createTokenMarketLoader();
