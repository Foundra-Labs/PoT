import { tokenImageAddress, tokenIconUrls, type TokenNetwork } from './token-metadata';

export const TOKEN_IMAGE_BATCH = 20;
export type TokenImageMap = Record<string, string[]>;

type GeckoToken = { type?: string; attributes?: { address?: unknown; image_url?: unknown } };
type DexPair = { chainId?: string; baseToken?: { address?: unknown }; info?: { imageUrl?: unknown } };
type Asset = { id?: unknown; content?: { links?: { image?: unknown }; files?: { mime?: string; uri?: unknown; cdn_uri?: unknown }[] } };

export function geckoTokenImages(value: unknown, network: TokenNetwork, requested: Set<string>): TokenImageMap {
  const data = (value as { data?: GeckoToken[] } | null)?.data;
  const images: TokenImageMap = {};
  for (const row of Array.isArray(data) ? data : []) {
    const address = tokenImageAddress(network, row?.attributes?.address);
    if (row?.type !== 'token' || !address || !requested.has(address)) continue;
    const candidates = tokenIconUrls(...(images[address] ?? []), row.attributes?.image_url);
    if (candidates.length) images[address] = candidates;
  }
  return images;
}

export function dexTokenImages(value: unknown, network: TokenNetwork, requested: Set<string>): TokenImageMap {
  const images: TokenImageMap = {};
  for (const row of Array.isArray(value) ? value as DexPair[] : []) {
    const address = tokenImageAddress(network, row?.baseToken?.address);
    if (row?.chainId !== network || !address || !requested.has(address)) continue;
    const candidates = tokenIconUrls(...(images[address] ?? []), row.info?.imageUrl);
    if (candidates.length) images[address] = candidates.slice(0, 3);
  }
  return images;
}

export function heliusTokenImages(value: unknown, requested: Set<string>): TokenImageMap {
  const images: TokenImageMap = {};
  for (const row of Array.isArray(value) ? value as Asset[] : []) {
    const address = tokenImageAddress('solana', row?.id);
    if (!address || !requested.has(address)) continue;
    const files = Array.isArray(row.content?.files) ? row.content.files : [];
    const file = files.find(candidate => typeof candidate?.mime === 'string' && candidate.mime.startsWith('image/'));
    const candidates = tokenIconUrls(file?.cdn_uri, row.content?.links?.image, file?.uri);
    if (candidates.length) images[address] = candidates;
  }
  return images;
}

export type TokenDisplay = {symbol?: string; name?: string; images: string[]};
export type TokenDisplays = Record<string, TokenDisplay>;

const displayText = (value: unknown, limit: number) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, limit) || undefined : undefined;

export function tokenDisplays(requested: Set<string>, network: TokenNetwork, gecko: any, dex: any, assets?: any): TokenDisplays {
  const result: TokenDisplays = {};
  const fromGecko = geckoTokenImages(gecko, network, requested), fromDex = dexTokenImages(dex, network, requested);
  const fromMetadata = heliusTokenImages(assets, requested);
  function merge(address: unknown, symbol: unknown, name: unknown) {
    const id = tokenImageAddress(network, address);
    if (!id || !requested.has(id)) return;
    const entry = result[id] ||= {images: tokenIconUrls(...(fromGecko[id] || []), ...(fromDex[id] || []), ...(fromMetadata[id] || []))};
    entry.symbol ||= displayText(symbol, 32);
    entry.name ||= displayText(name, 96);
  }
  for (const id of requested) merge(id, null, null);
  for (const row of Array.isArray(gecko?.data) ? gecko.data : []) {
    if (row?.type === 'token') merge(row.attributes?.address, row.attributes?.symbol, row.attributes?.name);
  }
  for (const pair of Array.isArray(dex) ? dex : []) {
    if (pair?.chainId !== network) continue;
    for (const token of [pair.baseToken, pair.quoteToken]) merge(token?.address, token?.symbol, token?.name);
  }
  for (const asset of Array.isArray(assets) ? assets : []) merge(asset?.id, asset?.content?.metadata?.symbol, asset?.content?.metadata?.name);
  return result;
}
