import { createElement, useEffect, useState } from 'react';

/** Persisted off-by-default choice for the mint page and the wallet briefing. */
export const SHOW_API_KEY = 'pot-show-api';

const INFO = {
  endpoint: {
    CoinGecko: 'GET /onchain/networks/solana/tokens/{address}/info',
    GeckoTerminal: 'GET /networks/solana/tokens/{address}/info',
  },
  match: "'/networks/solana/tokens/' + mint + '/info'",
  file: 'lib/proof/token-info.mjs',
  fetcher: 'fetchTokenInfo',
};

const POOLS = {
  endpoint: {
    CoinGecko: 'GET /onchain/networks/solana/tokens/{address}/pools',
    GeckoTerminal: 'GET /networks/solana/tokens/{address}/pools',
  },
  match: "const path = '/networks/solana/tokens/' + mint + '/pools'",
  file: 'lib/proof/mint-market-snapshot.mjs',
  fetcher: 'fetchMintMarket',
};

/**
 * Figure key → the path template the fetch code builds.
 * `match` is a contiguous substring of the fetcher's source. Captions read `endpoint` only.
 * `fetcher` is the exported function that performs the read.
 * Placeholders stand in for ids. No host, query, header, or key belongs here.
 */
export const API_SOURCES = {
  pools: POOLS,
  volumeToken: {
    endpoint: { GeckoTerminal: 'GET /networks/solana/tokens/{address}' },
    match: "const tokenPath = '/networks/solana/tokens/' + mint",
    file: 'lib/proof/token-headline.mjs',
    fetcher: 'loadHeadlineFeeds',
  },
  volumePools: {
    endpoint: { GeckoTerminal: 'GET /networks/solana/tokens/{address}/pools' },
    match: "path: tokenPath + '/pools'",
    file: 'lib/proof/token-headline.mjs',
    fetcher: 'loadHeadlineFeeds',
  },
  holders: INFO,
  gtScore: INFO,
  topHolders: {
    endpoint: {
      CoinGecko: 'GET /onchain/networks/solana/tokens/{address}/top_holders',
      GeckoTerminal: 'GET /networks/solana/tokens/{address}/top_holders',
    },
    match: "'/networks/solana/tokens/' + mint + '/top_holders'",
    file: 'lib/proof/holder-map.mjs',
    fetcher: 'loadHolderMap',
  },
  lpShares: {
    endpoint: 'Solana RPC getMultipleAccounts',
    match: "'getMultipleAccounts'",
    file: 'lib/proof/mint-market-snapshot.mjs',
    fetcher: 'readPoolLp',
  },
  vaults: {
    endpoint: 'Solana RPC getMultipleAccounts',
    match: "'getMultipleAccounts'",
    file: 'lib/proof/token-headline.mjs',
    fetcher: 'loadVaultLiquidity',
  },
  largestAccounts: {
    endpoint: 'Solana RPC getTokenLargestAccounts',
    match: "'getTokenLargestAccounts'",
    file: 'lib/proof/mint-quick-check.mjs',
    fetcher: 'quickMintCheck',
  },
  accountInfo: {
    endpoint: 'Solana RPC getAccountInfo',
    match: "'getAccountInfo'",
    file: 'lib/proof/mint-quick-check.mjs',
    fetcher: 'quickMintCheck',
  },
  tokenAccounts: {
    endpoint: 'Solana RPC getTokenAccountsByOwner',
    match: "'getTokenAccountsByOwner'",
    file: 'lib/proof/wallet-health-read.mjs',
    fetcher: 'loadWalletHealth',
  },
  transaction: {
    endpoint: 'Solana RPC getTransaction',
    match: "'getTransaction'",
    file: 'lib/proof/buyers-insiders.mjs',
    fetcher: 'loadBuyerEvidence',
  },
  walletBalances: {
    endpoint: { CoinGecko: 'GET /onchain/wallets/{address}/balances' },
    match: 'ONCHAIN.walletBalances',
    file: 'lib/proof/wallet-health-read.mjs',
    fetcher: 'readPrices',
  },
  walletPrice: {
    endpoint: {
      CoinGecko: 'GET /onchain/networks/solana/tokens/multi/{addresses}',
      GeckoTerminal: 'GET /networks/solana/tokens/multi/{addresses}',
    },
    match: "'/networks/solana/tokens/multi/'",
    file: 'lib/proof/wallet-health-read.mjs',
    fetcher: 'readPrices',
  },
  dexTokens: {
    endpoint: 'DEX Screener /tokens/v1/solana/{addresses}',
    match: 'https://api.dexscreener.com/tokens/v1/solana/',
    file: 'lib/proof/wallet-health-read.mjs',
    fetcher: 'readPrices',
  },
  dexPairs: {
    endpoint: 'DEX Screener /token-pairs/v1/solana/{address}',
    match: 'https://api.dexscreener.com/token-pairs/v1/solana/',
    file: 'lib/proof/mint-market-snapshot.mjs',
    fetcher: 'fetchMintMarket',
  },
  ohlcv: {
    endpoint: {
      CoinGecko: 'GET /onchain/networks/solana/pools/{pool}/ohlcv/{interval}',
      GeckoTerminal: 'GET /networks/solana/pools/{pool}/ohlcv/{interval}',
    },
    match: "'/networks/solana/pools/' + chosen + '/ohlcv/'",
    file: 'lib/proof/market-depth.mjs',
    fetcher: 'fetchMarketDepth',
  },
  trades: {
    endpoint: {
      CoinGecko: 'GET /onchain/networks/solana/pools/{pool}/trades',
      GeckoTerminal: 'GET /networks/solana/pools/{pool}/trades',
    },
    match: "'/networks/solana/pools/' + chosen + '/trades'",
    file: 'lib/proof/market-depth.mjs',
    fetcher: 'fetchMarketDepth',
  },
};

const SECRET = /x-cg-|api[_-]?key|authorization|bearer\s|pro-api\.coingecko|api\.coingecko\.com|geckoterminal\.com\/api|\?/i;

export function readShowApi(storage) {
  try { return storage?.getItem?.(SHOW_API_KEY) === 'on'; }
  catch { return false; }
}

export function writeShowApi(storage, on) {
  try { storage?.setItem?.(SHOW_API_KEY, on ? 'on' : 'off'); }
  catch { /* Storage can be blocked. The control still works for this view. */ }
}

/** @returns {[boolean, () => void]} */
export function useShowApi() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    try { setOn(readShowApi(globalThis.localStorage)); }
    catch { /* Stay off when storage cannot be read. */ }
  }, []);
  function toggle() {
    setOn(current => {
      const next = !current;
      writeShowApi(globalThis.localStorage, next);
      return next;
    });
  }
  return /** @type {[boolean, () => void]} */ ([on, toggle]);
}

export function canonicalProvider(provider) {
  const text = String(provider || '');
  if (/gecko\s*terminal/i.test(text)) return 'GeckoTerminal';
  if (/dex\s*screener/i.test(text)) return 'DEX Screener';
  if (/coin\s*gecko/i.test(text)) return 'CoinGecko';
  if (/^solana rpc$/i.test(text)) return 'Solana RPC';
  return '';
}

export function providerFromCredit(credit) {
  return canonicalProvider(credit);
}

/** A failed or partial read is named, never echoed. */
export function labelledStatus(status) {
  if (status === 429 || status === '429' || status === 'rate-limited') return 'rate-limited';
  if (status === '' || status == null || status === false) return '';
  return 'unavailable';
}

export function measuredValue(value) {
  if (typeof value !== 'string' || !value) return false;
  if (/rate-limited|unavailable|not shown|source unavailable|not checked|not read/i.test(value)) return false;
  return /[$%]|\d/.test(value);
}

export function hideMeasured(value, status) {
  return Boolean(labelledStatus(status)) && measuredValue(value);
}

export function captionClock(value) {
  let iso = '';
  if (typeof value === 'number' && Number.isFinite(value)) iso = new Date(value).toISOString();
  else if (typeof value === 'string' && Number.isFinite(Date.parse(value))) iso = new Date(value).toISOString();
  if (!iso || iso === 'Invalid Date') return '';
  return iso.slice(11, 16) + ' UTC';
}

/** Path template, provider, and as-of time. A status replaces the figure, not the clock. */
export function apiCaption(figureKey, options = {}) {
  const row = API_SOURCES[figureKey];
  if (!row || !row.endpoint) return '';
  const provider = canonicalProvider(options.provider);
  const endpoint = typeof row.endpoint === 'string' ? row.endpoint : (row.endpoint[provider] || '');
  if (!endpoint || SECRET.test(endpoint)) return '';
  const named = endpoint.startsWith('Solana RPC') || endpoint.startsWith('DEX Screener');
  const status = labelledStatus(options.status);
  const clock = captionClock(options.asOf);
  const parts = [];
  if (!named && provider) parts.push(provider);
  parts.push(endpoint);
  if (status) parts.push(status);
  if (clock) parts.push('as of ' + clock);
  const text = parts.join(' · ');
  return SECRET.test(text) ? '' : text;
}

export function figureKeyForCell(cell) {
  const id = String(cell?.id || '');
  if (id === 'top10') {
    if (cell.onChain) return 'largestAccounts';
    if (cell.thirdParty) return 'topHolders';
    return '';
  }
  if (id === 'largest') return 'largestAccounts';
  if (id === 'holders') return 'holders';
  if (id === 'creator') return 'tokenAccounts';
  if (id === 'early') return 'transaction';
  if (id === 'lp') return cell.api?.startsWith('getMultipleAccounts') ? 'lpShares' : 'accountInfo';
  if (id === 'mint' || id === 'freeze' || id === 'token2022' || id.startsWith('token2022')) return 'accountInfo';
  return '';
}

export function cellProvider(cell) {
  const row = API_SOURCES[figureKeyForCell(cell)];
  if (!row || typeof row.endpoint === 'string') return '';
  const api = String(cell?.api || '');
  if (api.includes('/onchain/')) return 'CoinGecko';
  if (/GeckoTerminal/i.test(api)) return 'GeckoTerminal';
  if (/CoinGecko/i.test(api)) return 'CoinGecko';
  return row.endpoint.GeckoTerminal ? 'GeckoTerminal' : 'CoinGecko';
}

/** Primary CoinGecko rows are wallet balances. A recorded skip means the multi-token fallback. */
export function walletPriceKey(source, skipped) {
  if (source === 'DEX Screener') return 'dexTokens';
  if (source === 'GeckoTerminal') return 'walletPrice';
  if (source === 'CoinGecko') return skipped ? 'walletPrice' : 'walletBalances';
  return '';
}

/**
 * @param {{ on?: boolean, figureKey?: string | null, provider?: string | null, asOf?: string | number | null, status?: string | number | null }} [props]
 */
export function ApiCaption({ on = false, figureKey = '', provider = '', asOf = '', status = '' } = {}) {
  if (!on || !figureKey) return null;
  const text = apiCaption(figureKey, { provider, asOf, status });
  if (!text) return null;
  return createElement('small', { className: 'pot-api', 'data-api-caption': figureKey }, text);
}

/**
 * @param {{ on?: boolean, onToggle?: () => void }} [props]
 */
export function ShowApiButton({ on = false, onToggle } = {}) {
  return createElement('button', {
    type: 'button',
    className: 'pot-btn pot-btn--sm pot-api-toggle',
    'aria-pressed': Boolean(on),
    onClick: () => { if (typeof onToggle === 'function') onToggle(); },
  }, 'Show the API, ', on ? 'on' : 'off');
}

export function partialPriceKey(provider) {
  if (provider === 'DEX Screener') return 'dexTokens';
  if (provider === 'CoinGecko') return 'walletBalances';
  return 'walletPrice';
}

export function partialPoolKey(provider) {
  return provider === 'DEX Screener' ? 'dexPairs' : 'pools';
}
