import { tokenDisplays, TOKEN_IMAGE_BATCH, type TokenDisplays, type TokenDisplay } from './token-image-sources';
import { type TokenNetwork } from './token-metadata';
import { fetchPublicMarket } from './gecko-transport.mjs';

type ImageSource = 'market' | 'metadata';
type Resolve = (result: TokenDisplay) => void;
type Batch = { addresses: Map<string, Resolve>; timer?: ReturnType<typeof setTimeout> };
const pending = new Map<string, Batch>();
const cache = new Map<string, { expires: number; result: Promise<TokenDisplay> }>();

async function read(url: string) {
  const response = await fetchPublicMarket(url, {
    credentials: url.startsWith('/') ? 'same-origin' : 'omit',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(5500),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Token images unavailable.');
  return response.json() as Promise<unknown>;
}

async function imageBatch(network: TokenNetwork, addresses: string[], source: ImageSource): Promise<TokenDisplays> {
  const ids = addresses.join(',');
  if (source === 'metadata') {
    const value = await read('/api/token-images?mints=' + ids) as { tokens?: TokenDisplays; icons?: Record<string, string[]> } | null;
    return value?.tokens ?? Object.fromEntries(Object.entries(value?.icons || {}).map(([id, images]) => [id, {images}]));
  }
  const requested = new Set(addresses);
  const result = await Promise.allSettled([
    read('https://api.geckoterminal.com/api/v2/networks/' + network + '/tokens/multi/' + ids),
    network === 'robinhood' ? Promise.resolve(null) : read('https://api.dexscreener.com/tokens/v1/' + network + '/' + ids),
  ]);
  return tokenDisplays(requested, network, result[0].status === 'fulfilled' ? result[0].value : null,
    result[1].status === 'fulfilled' ? result[1].value : null);
}

async function flush(key: string, network: TokenNetwork, source: ImageSource, batch: Batch) {
  pending.delete(key);
  const addresses = [...batch.addresses.keys()].sort();
  for (let start = 0; start < addresses.length; start += TOKEN_IMAGE_BATCH) {
    const mints = addresses.slice(start, start + TOKEN_IMAGE_BATCH);
    const tokens = await imageBatch(network, mints, source).catch((): TokenDisplays => ({}));
    for (const mint of mints) {
      const token = tokens[mint] ?? {images: []};
      const entry = cache.get(key + ':' + mint);
      if (entry) entry.expires = Date.now() + ((token.images.length || token.symbol) ? 15 * 60_000 : 60_000);
      batch.addresses.get(mint)?.(token);
    }
  }
}

export function requestTokenDisplay(network: TokenNetwork, address: string, source: ImageSource) {
  const group = network + ':' + source;
  const key = group + ':' + address;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;

  const batch = pending.get(group) ?? { addresses: new Map<string, Resolve>() };
  pending.set(group, batch);
  const result = new Promise<TokenDisplay>(resolve => batch.addresses.set(address, resolve));
  cache.delete(key);
  cache.set(key, { expires: Infinity, result });
  if (cache.size > 400) {
    const now = Date.now();
    for (const [storedKey, entry] of cache) {
      if (entry.expires <= now || (cache.size > 400 && Number.isFinite(entry.expires))) cache.delete(storedKey);
    }
  }
  batch.timer ??= setTimeout(() => { void flush(group, network, source, batch); }, 45);
  return result;
}

export function requestTokenImages(network: TokenNetwork, address: string, source: ImageSource) {
  return requestTokenDisplay(network, address, source).then(token => token.images);
}
