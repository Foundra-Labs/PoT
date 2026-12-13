import { encode58 } from './core.mjs';
import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { activeUpstreamLane, admitUpstreamFetch, claimCoreRead, coreBudgetOpen, readMarketOnceMore, temporaryMarketStatus } from './gecko-transport.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { readTokenAccounts } from './token-account-read.mjs';
import { allowlistedQuote, flagPools } from './readout.mjs';
import { loadHeadlineFeeds } from './token-headline.mjs';
import { ANALYST_BUDGET_REASON, isAnalystBudgetError } from './request-security.mjs';
import { poolProviderPartial } from './token-page.mjs';

const raydiumAmmV4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const raydiumCpmm = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const raydiumClmm = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const pumpAmm = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const orcaWhirlpool = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const meteoraDlmm = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const systemProgram = '11111111111111111111111111111111';
const baseVaultOffset = 336;
const quoteVaultOffset = 368;
const lpMintOffset = 464;
const lpReserveOffset = 720;
const incinerator = '1nc1nerator11111111111111111111111111111111';
const nftLiquidity = new Set([raydiumClmm, orcaWhirlpool, meteoraDlmm]);
// First 8 bytes of recorded PumpSwap and Raydium CPMM pool accounts.
const pumpDisc = 'f19a6d0411b16dbc';
const cpmmDisc = 'f7ede3f5d7c3de46';
// Streamflow token lock, mainnet program id from streamflow-finance/js-sdk PROGRAM_ID.
export const LP_LOCKERS = Object.freeze({
  strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m: 'Streamflow',
});
const systemLink = /\/11111111111111111111111111111111(?=[/?#]|$)/;
const accountHref = address => address && address !== systemProgram ? 'https://solscan.io/account/' + address : '';
const keptHref = value => typeof value === 'string' && value && !systemLink.test(value) ? value : '';

function metric(value, minimum = 0) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= minimum ? number : null;
}

function mintFromRelation(id) {
  return typeof id === 'string' && id.startsWith('solana_') ? id.slice('solana_'.length) : '';
}

function marketFields(row, mint, source) {
  if (source !== 'DEX Screener') {
    const base = row?.relationships?.base_token?.data?.id === 'solana_' + mint;
    const quote = row?.relationships?.quote_token?.data?.id === 'solana_' + mint;
    if (!base && !quote) return null;
    const item = row.attributes;
    return { pool: item?.address, side: base ? 'base' : 'quote',
      quoteMint: mintFromRelation(row?.relationships?.quote_token?.data?.id),
      price: base ? item?.base_token_price_usd : item?.quote_token_price_usd,
      liquidity: item?.reserve_in_usd, volume: item?.volume_usd?.h24,
      change: base ? item?.price_change_percentage?.h24 : null,
      marketCap: item?.market_cap_usd };
  }
  const base = row?.baseToken?.address === mint;
  const quote = row?.quoteToken?.address === mint;
  if (row?.chainId !== 'solana' || (!base && !quote)) return null;
  return { pool: row.pairAddress, side: base ? 'base' : 'quote',
    quoteMint: typeof row?.quoteToken?.address === 'string' ? row.quoteToken.address : '',
    price: base ? row.priceUsd : null, liquidity: row.liquidity?.usd,
    volume: row.volume?.h24, change: base ? row.priceChange?.h24 : null,
    marketCap: base ? row.marketCap : null };
}

function preferPool(candidate, best) {
  const quoted = row => allowlistedQuote(row.quoteMint) ? 1 : 0;
  if (quoted(candidate) !== quoted(best)) return quoted(candidate) > quoted(best);
  if (candidate.side !== best.side) return candidate.side === 'base';
  if (candidate.liquidityUsd !== best.liquidityUsd) return candidate.liquidityUsd > best.liquidityUsd;
  return candidate.pool < best.pool;
}

/** The whole card is one exact base mint and one pool, not a market-wide aggregate. */
export function selectMintMarket(body, mint, source, pool = undefined) {
  const rows = source !== 'DEX Screener' ? body?.data : body;
  if (!Array.isArray(rows)) throw new Error('Unusable market response.');
  const candidates = [];
  for (const row of rows) {
    const fields = marketFields(row, mint, source);
    if (!isMintAddress(fields?.pool) || (pool && fields.pool !== pool)) continue;
    const liquidityUsd = metric(fields.liquidity);
    if (liquidityUsd === null) continue;
    const candidate = {
      pool: fields.pool, liquidityUsd, side: fields.side, quoteMint: fields.quoteMint || '',
      volumeUsd: metric(fields.volume),
      priceUsd: metric(fields.price),
      volume24hUsd: metric(fields.volume),
      change24h: metric(fields.change, -100),
    };
    const cap = metric(fields.marketCap);
    if (cap !== null) candidate.marketCapUsd = cap;
    candidates.push(candidate);
  }
  let best = null;
  for (const candidate of flagPools(candidates)) {
    if (candidate.flagged) continue;
    if (!best || preferPool(candidate, best)) best = candidate;
  }
  if (!best) return null;
  const { side, quoteMint, volumeUsd, flagged, ...picked } = best;
  return picked;
}

/** Display figures from the same pools feed as trending, including a non-allowlisted quote. */
export function identityPool(body, mint, source) {
  if (source === 'DEX Screener') return null;
  const rows = body?.data;
  if (!Array.isArray(rows)) return null;
  const candidates = [];
  for (const row of rows) {
    const fields = marketFields(row, mint, source);
    if (!isMintAddress(fields?.pool) || fields.side !== 'base') continue;
    const liquidityUsd = metric(fields.liquidity);
    if (liquidityUsd === null) continue;
    candidates.push({
      pool: fields.pool,
      quoteMint: fields.quoteMint || '',
      liquidityUsd,
      priceUsd: metric(fields.price),
      volumeUsd: metric(fields.volume),
      volume24hUsd: metric(fields.volume),
      change24h: metric(fields.change, -100),
      marketCapUsd: metric(fields.marketCap),
    });
  }
  const credible = flagPools(candidates).filter(row => !row.flagged);
  const poolRows = credible.length ? credible : candidates;
  const positive = poolRows.filter(row => row.liquidityUsd > 0);
  const list = positive.length ? positive : poolRows;
  list.sort((a, b) => {
    const quote = row => allowlistedQuote(row.quoteMint) ? 1 : 0;
    if (quote(a) !== quote(b)) return quote(b) - quote(a);
    if (a.liquidityUsd !== b.liquidityUsd) return b.liquidityUsd - a.liquidityUsd;
    return a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0;
  });
  if (!list.length) return null;
  const { quoteMint, volumeUsd, flagged, ...picked } = list[0];
  return picked;
}

/** A full core pool returns the same labelled partial a provider 429 does, with no price attached. */
export function rateLimitedMarketPartial(mint, now = Date.now) {
  const at = new Date(typeof now === 'function' ? now() : now).toISOString();
  return {
    kind: 'partial',
    mint,
    checkedAt: at,
    partials: [
      poolProviderPartial('GeckoTerminal', 429, at),
      poolProviderPartial('DEX Screener', 429, at),
    ],
  };
}

/**
 * @param {string} mint
 * @param {typeof fetch} [get]
 * @param {() => number} [now]
 * @param {{proKey?: string, pool?: string, reservePro?: () => Promise<unknown>, budget?: object}} [options]
 */
export async function fetchMintMarket(mint, get = fetch, now = Date.now, options = {}) {
  if (!isMintAddress(mint) || (options.pool !== undefined && !isMintAddress(options.pool))) return { kind: 'invalid' };
  const core = activeUpstreamLane() === 'core';
  const release = claimCoreRead(options.budget);
  if (!release) return rateLimitedMarketPartial(mint, now);
  // The transport would claim again for each gecko read. This call already holds the one core slot.
  const reader = core ? admitUpstreamFetch(get) : get;
  return fetchMintMarketAdmitted(mint, reader, now, options).finally(() => release());
}

async function fetchMintMarketAdmitted(mint, get, now, options) {
  const path = '/networks/solana/tokens/' + mint + '/pools';
  const query = { page: '1' };
  const pro = coinGeckoPlan({ pro: options.proKey });
  const gecko = requestUrl(coinGeckoPlan({}), { path, query });
  const fallback = [
    { source: 'GeckoTerminal', url: gecko },
    { source: 'DEX Screener', url: 'https://api.dexscreener.com/token-pairs/v1/solana/' + mint },
  ];
  const sources = pro.tier === 'pro'
    ? [{ source: 'CoinGecko', url: requestUrl(pro, { path: '/onchain' + path, query }) }, ...fallback]
    : fallback;
  const available = new Set();
  const partials = [];
  let identity = null;
  let skipPublic = false;
  let proServed = false;
  let savedCandidates = null;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const published = headline => {
    if (!headline) return {};
    const { liquidityCandidates, ...rest } = headline;
    return rest;
  };
  const withPartials = result => {
    if (partials.length) result.partials = partials;
    return result;
  };
  for (const { source, url } of sources) {
    if (skipPublic && source !== 'CoinGecko') continue;
    try {
      const headers = new Headers({ accept: 'application/json' });
      if (source === 'CoinGecko') {
        // Reserve a credit before making a paid-tier request. A failed
        // reservation skips Pro entirely; public sources never receive the key.
        if (!options.reservePro || !pro.header) continue;
        try { await options.reservePro(); }
        catch (error) {
          if (!isAnalystBudgetError(error)) throw error;
          skipPublic = true;
          partials.push({ provider: 'CoinGecko', label: ANALYST_BUDGET_REASON, asOf: new Date(now()).toISOString() });
          continue;
        }
        headers.set(pro.header, pro.key);
      }
      const init = () => ({ redirect: 'manual', headers, credentials: 'omit', signal: AbortSignal.timeout(2800) });
      const response = source === 'GeckoTerminal' || source === 'DEX Screener'
        ? await readMarketOnceMore(get, url, init, { now, sleep })
        : await get(url, init());
      if (!response?.ok) {
        if ((source === 'GeckoTerminal' || source === 'DEX Screener') && (!response || temporaryMarketStatus(response.status))) {
          const notice = poolProviderPartial(source, response?.status || 0, new Date(now()).toISOString(), {
            proConfigured: pro.tier === 'pro',
            proHealthy: proServed,
          });
          if (notice) partials.push(notice);
        }
        continue;
      }
      const body = await response.json();
      let picked = null;
      if (!identity && source !== 'DEX Screener') picked = identityPool(body, mint, source);
      // A caller pool pin is not the verdict. Home, /t/, and the stored receipt
      // all read this same unpinned pool, including its LP.
      const snapshot = selectMintMarket(body, mint, source);
      available.add(source === 'DEX Screener' ? 'dex' : 'gecko');
      // Token volume and the volume-sorted pool list come from public GeckoTerminal.
      // The Pro key stays on the pool snapshot above and is not sent again.
      const headline = source !== 'DEX Screener' && (picked || snapshot)
        ? await loadHeadlineFeeds(mint, get, body, source, { proKey: source === 'CoinGecko' ? options.proKey : '' }) : null;
      const pub = published(headline);
      if (source === 'CoinGecko' && (picked || snapshot)) proServed = true;
      if (picked) {
        identity = { source, ...picked, ...pub };
        savedCandidates = headline?.liquidityCandidates || savedCandidates;
      }
      if (snapshot) {
        const checkedAt = new Date(now()).toISOString();
        const result = dropReserve({ kind: 'market', mint, source, checkedAt, ...snapshot, ...(source === 'DEX Screener' ? {} : pub) });
        const candidates = source === 'DEX Screener' ? savedCandidates : headline?.liquidityCandidates;
        if (candidates?.length) result.liquidityCandidates = candidates;
        if (identity) result.identity = dropReserve({ ...identity, checkedAt });
        return withPartials(result);
      }
    } catch { /* Each source has its own short deadline. */ }
  }
  // The two public feeds both returned usable responses in the credential-free path.
  // With a Pro binding, a usable Pro response can stand in for GeckoTerminal.
  if (identity) {
    const result = { kind: 'no-pool', mint, identity: dropReserve({ ...identity, checkedAt: new Date(now()).toISOString() }) };
    if (savedCandidates?.length) result.liquidityCandidates = savedCandidates;
    return withPartials(result);
  }
  if (partials.length) return { kind: 'partial', mint, checkedAt: new Date(now()).toISOString(), partials };
  return { kind: available.size === 2 ? 'no-pool' : 'unavailable' };
}

/** What the receipt may treat as a finished market read. Partials stay unread. */
export function storedMarketSummary(result) {
  if (!result || typeof result !== 'object') return null;
  const partials = (Array.isArray(result.partials) ? result.partials : []).slice(0, 4).flatMap(row => {
    if (!row || typeof row.label !== 'string' || !row.label.trim()) return [];
    const asOf = typeof row.asOf === 'string' && Number.isFinite(Date.parse(row.asOf)) ? row.asOf : '';
    return [{
      provider: row.provider === 'DEX Screener' ? 'DEX Screener' : row.provider === 'CoinGecko' ? 'CoinGecko' : 'GeckoTerminal',
      label: row.label.trim().slice(0, 180),
      ...(asOf ? { asOf } : {}),
    }];
  });
  const vault = result.liquiditySource === 'vaults' || result.liquiditySource === 'warning';
  const vaultFields = vault ? {
    liquiditySource: result.liquiditySource,
    vaultLiquidityUsd: result.vaultLiquidityUsd ?? null,
    vaultObservedAt: result.vaultObservedAt ?? null,
    vaultApi: typeof result.vaultApi === 'string' ? result.vaultApi.slice(0, 2000) : '',
    vaultWarnings: Array.isArray(result.vaultWarnings) ? result.vaultWarnings.slice(0, 20) : [],
    priceUsd: result.priceUsd ?? null,
    source: result.source,
    pool: result.pool,
  } : {};
  if (result.kind === 'market' && vault && !partials.length) return vaultFields;
  if (partials.length || result.kind === 'partial' || result.kind === 'unavailable' || result.kind === 'no-pool') {
    return { ...vaultFields, unread: true, partials };
  }
  return null;
}

export function shownPoolLiquidity(market) {
  if (!market) return null;
  const warnings = Array.isArray(market.vaultWarnings) ? market.vaultWarnings : [];
  const note = warnings.some(row => row?.status === 'drained') ? 'Drained'
    : warnings.some(row => row?.status === 'imbalanced') ? 'Imbalanced' : '';
  const observed = typeof market.vaultObservedAt === 'string' && Number.isFinite(Date.parse(market.vaultObservedAt))
    ? 'as of ' + market.vaultObservedAt.slice(11, 16) + ' UTC' : '';
  if (market.liquiditySource === 'vaults' && Number.isFinite(market.vaultLiquidityUsd)) {
    const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 }).format(market.vaultLiquidityUsd);
    return [amount, note, observed].filter(Boolean).join(' · ');
  }
  if (market.liquiditySource === 'warning') return [note || 'Imbalanced', observed].filter(Boolean).join(' · ');
  return null;
}

function dropReserve(row) {
  if (!row || typeof row !== 'object' || !Object.prototype.hasOwnProperty.call(row, 'liquidityUsd')) return row;
  const next = { ...row };
  delete next.liquidityUsd;
  return next;
}

function bytesFrom(data) {
  if (!Array.isArray(data) || typeof data[0] !== 'string' || data[0].length > 4096) return null;
  const binary = atob(data[0]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function poolBytes(data) {
  return data instanceof Uint8Array ? data : bytesFrom(data);
}

export function raydiumLpFields(owner, data) {
  const bytes = poolBytes(data);
  if (owner !== raydiumAmmV4 || !bytes || bytes.length !== 752) return null;
  const lpMint = encode58(bytes.subarray(lpMintOffset, lpMintOffset + 32));
  const baseVault = encode58(bytes.subarray(baseVaultOffset, baseVaultOffset + 32));
  const quoteVault = encode58(bytes.subarray(quoteVaultOffset, quoteVaultOffset + 32));
  if (!isMintAddress(lpMint) || !isMintAddress(baseVault) || !isMintAddress(quoteVault)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + lpReserveOffset, 8);
  return { lpMint, baseVault, quoteVault, lpReserve: view.getBigUint64(0, true) };
}

export function lpMintFromPool(owner, data) {
  return raydiumLpFields(owner, data)?.lpMint ?? decodeExtendedPool(owner, data)?.lpMint ?? null;
}

function hasDisc(bytes, hex) {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)) return false;
  return true;
}

export function decodeExtendedPool(owner, data) {
  const bytes = poolBytes(data);
  if (!bytes) return null;
  if (nftLiquidity.has(owner)) return { kind: 'nft' };
  if (owner === pumpAmm && bytes.length >= 203 && hasDisc(bytes, pumpDisc)) {
    const lpMint = encode58(bytes.subarray(107, 139));
    const baseVault = encode58(bytes.subarray(139, 171));
    const quoteVault = encode58(bytes.subarray(171, 203));
    if (!isMintAddress(lpMint) || !isMintAddress(baseVault) || !isMintAddress(quoteVault)) return null;
    return { kind: 'fungible', lpMint, baseVault, quoteVault };
  }
  if (owner === raydiumCpmm && bytes.length >= 168 && hasDisc(bytes, cpmmDisc)) {
    const baseVault = encode58(bytes.subarray(72, 104));
    const quoteVault = encode58(bytes.subarray(104, 136));
    const lpMint = encode58(bytes.subarray(136, 168));
    if (!isMintAddress(lpMint) || !isMintAddress(baseVault) || !isMintAddress(quoteVault)) return null;
    return { kind: 'fungible', lpMint, baseVault, quoteVault };
  }
  return null;
}

function formatHundredths(hundredths) {
  const whole = hundredths / 100n;
  const frac = hundredths % 100n;
  if (frac === 0n) return whole.toString();
  const digits = frac.toString().padStart(2, '0');
  return whole.toString() + '.' + (digits[1] === '0' ? digits[0] : digits);
}

/** Largest-remainder shares. When the buckets cover the supply, the displayed values sum to 100. */
export function lpBucketLabels(amounts, supply) {
  if (typeof supply !== 'bigint' || supply <= 0n) return null;
  const rows = amounts.map(amount => {
    const positive = typeof amount === 'bigint' && amount > 0n;
    if (!positive) return { hundredths: 0n, remainder: 0n, positive: false };
    const scaled = amount * 10000n;
    return { hundredths: scaled / supply, remainder: scaled % supply, positive: true };
  });
  const covered = amounts.reduce((sum, amount) => sum + (typeof amount === 'bigint' && amount > 0n ? amount : 0n), 0n);
  if (covered === supply) {
    let left = 10000n - rows.reduce((sum, row) => sum + row.hundredths, 0n);
    const order = rows.map((row, index) => ({ index, remainder: row.remainder, positive: row.positive }))
      .sort((a, b) => (a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : a.index - b.index));
    for (const item of order) {
      if (left <= 0n) break;
      if (!item.positive) continue;
      rows[item.index].hundredths += 1n;
      left -= 1n;
    }
  }
  return rows.map(row => (row.positive && row.hundredths === 0n ? 'less than 0.01%' : formatHundredths(row.hundredths)));
}

/** Burned, locked, and wallet shares, plus the largest measured LP holder bars. Only when supply was read. */
function lpMeasured(supply, burned, locked, wallets, holders, emphasisOwner, largestWallet) {
  if (typeof supply !== 'bigint' || supply <= 0n) return null;
  const labels = lpBucketLabels([burned, locked, wallets], supply);
  if (!labels) return null;
  const largest = typeof largestWallet === 'bigint' && largestWallet > 0n ? lpBucketLabels([largestWallet], supply) : null;
  const ladder = { burned: labels[0], locked: labels[1], wallets: labels[2], largest: largest ? largest[0] : '0' };
  if (ladder.burned == null || ladder.locked == null || ladder.wallets == null) return null;
  const bars = [];
  for (const row of holders || []) {
    if (!row || typeof row.amount !== 'bigint' || row.amount <= 0n) continue;
    const share = Number((row.amount * 10000n) / supply) / 100;
    if (!Number.isFinite(share) || share <= 0) continue;
    bars.push({ pct: share, emphasis: Boolean(emphasisOwner && row.owner === emphasisOwner) });
  }
  bars.sort((a, b) => b.pct - a.pct);
  return { ladder, bars: bars.slice(0, 12) };
}

export function classifyFungibleHolders(lpMint, supply, holders, slot, vaults = {}) {
  const href = accountHref(lpMint);
  const base = vaults.base;
  const quote = vaults.quote;
  const poolHref = keptHref(vaults.href) || href;
  if (typeof base !== 'bigint' || typeof quote !== 'bigint') {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'Pool vault balances were not read.', href: poolHref, slot };
  }
  let burned = 0n;
  let locked = 0n;
  let wallet = 0n;
  let burnedAccount = null;
  let lockName = null;
  let lockAccount = null;
  let walletAddress = null;
  let walletAccount = null;
  let walletLargest = -1n;
  for (const row of holders || []) {
    if (!row || typeof row.amount !== 'bigint' || !isMintAddress(row.owner)) continue;
    if (row.owner === incinerator) {
      burned += row.amount;
      burnedAccount = row.address;
      continue;
    }
    const locker = LP_LOCKERS[row.owner] || LP_LOCKERS[row.accountOwner];
    if (locker) {
      locked += row.amount;
      lockName = locker;
      lockAccount = row.address;
      continue;
    }
    const ordinary = row.accountOwner === systemProgram;
    if (ordinary) {
      wallet += row.amount;
      if (walletAddress === null || row.amount > walletLargest) {
        walletLargest = row.amount;
        walletAddress = row.owner;
        walletAccount = row.address;
      }
    }
  }
  const cleared = supply === 0n || (supply > 0n && burned === supply && isMintAddress(burnedAccount));
  const live = base > 0n && quote > 0n;
  const empty = base === 0n && quote === 0n;
  const measured = lpMeasured(supply, burned, locked, wallet, holders, walletAddress, walletLargest > 0n ? walletLargest : 0n) || {};
  if (cleared && live) {
    return {
      status: 'burned',
      reason: supply === 0n
        ? 'LP mint supply is zero while both vaults still hold tokens.'
        : 'The LP mint supply is held by the incinerator burn address while both vaults still hold tokens.',
      href: accountHref(burnedAccount) || href,
      slot,
      ...measured,
    };
  }
  if (cleared && empty) {
    return { status: 'withdrawn', reason: 'Liquidity withdrawn. The LP supply is gone and both vaults are empty.', href: poolHref, slot, ...measured };
  }
  if (cleared) return { status: 'not-verified', reason: 'LP supply is gone, but the pool vaults do not agree.', href: poolHref, slot };
  if (locked === supply && lockName) {
    return { status: 'locked', reason: 'LP is held by the ' + lockName + ' lock program.', href: accountHref(lockAccount) || href, slot, ...measured };
  }
  if (wallet === supply && walletAddress) {
    return { status: 'withdrawable', reason: 'LP is held by wallet ' + walletAddress + '.', href: accountHref(walletAccount || walletAddress) || href, slot, ...measured };
  }
  return { status: 'not-verified', reason: 'LP holders are not a single burned, locked, or wallet balance.', href, slot };
}

export function classifyLpSupply(lpMint, supply, holders, slot, liquidity) {
  const href = accountHref(lpMint);
  const reserve = liquidity?.lpReserve;
  const base = liquidity?.baseVault;
  const quote = liquidity?.quoteVault;
  const poolHref = keptHref(liquidity?.href) || href;
  if (typeof reserve !== 'bigint' || typeof base !== 'bigint' || typeof quote !== 'bigint') {
    return { status: 'not-verified', reason: 'Pool reserve and vault balances were not read.', href: poolHref, slot };
  }
  let burned = 0n;
  let burnedAccount = null;
  for (const row of holders || []) {
    if (row?.owner !== incinerator || typeof row.amount !== 'bigint') continue;
    burned += row.amount;
    burnedAccount = row.address;
  }
  const cleared = supply === 0n || (supply > 0n && burned === supply && isMintAddress(burnedAccount));
  const live = reserve > 0n && base > 0n && quote > 0n;
  const empty = reserve === 0n && base === 0n && quote === 0n;
  const measured = supply > 0n && burned === supply ? (lpMeasured(supply, burned, 0n, 0n, holders, null) || {}) : {};
  if (cleared && live) {
    return {
      status: 'burned',
      reason: supply === 0n
        ? 'LP mint supply is zero while the pool reserve and both vaults still hold tokens.'
        : 'The LP mint supply is held by the incinerator burn address while the pool reserve and both vaults still hold tokens.',
      href: accountHref(burnedAccount) || href,
      slot,
      ...measured,
    };
  }
  if (cleared && empty) {
    return {
      status: 'withdrawn',
      reason: 'Liquidity withdrawn. The LP supply is gone and the pool reserve and both vaults are empty.',
      href: poolHref,
      slot,
    };
  }
  if (cleared) return { status: 'not-verified', reason: 'LP supply is gone, but the pool reserve and vaults do not agree.', href: poolHref, slot };
  return { status: 'not-verified', reason: 'LP mint supply is not fully held by the incinerator burn address.', href, slot };
}

function parsedMintSupply(account) {
  const info = account?.value?.data?.parsed?.info;
  if (account?.value?.data?.parsed?.type !== 'mint' || typeof info?.supply !== 'string' || !/^\d{1,20}$/.test(info.supply)) return null;
  return { supply: BigInt(info.supply), slot: Number.isSafeInteger(account?.context?.slot) ? account.context.slot : null };
}

async function readFungibleLp(fields, read, slot, poolHref) {
  const mintAccount = await read('getAccountInfo', [fields.lpMint, { encoding: 'jsonParsed', commitment: 'finalized' }]);
  const parsed = parsedMintSupply(mintAccount);
  if (!parsed) return { status: 'not-verified', unavailable: 'source unavailable', reason: 'The LP mint account could not be read.', href: accountHref(fields.lpMint), slot };
  const vaults = await read('getMultipleAccounts', [[fields.baseVault, fields.quoteVault], { encoding: 'jsonParsed', commitment: 'finalized' }]);
  const vaultRows = vaults?.value;
  const base = Array.isArray(vaultRows) ? tokenAmount(vaultRows[0]) : null;
  const quote = Array.isArray(vaultRows) ? tokenAmount(vaultRows[1]) : null;
  if (base === null || quote === null) {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'Pool vault balances were not read.', href: poolHref, slot: parsed.slot };
  }
  const liquidity = { base, quote, href: poolHref };
  if (parsed.supply === 0n) return classifyFungibleHolders(fields.lpMint, 0n, [], parsed.slot, liquidity);
  const largest = await readTokenAccounts(read, 'getTokenLargestAccounts', [fields.lpMint, { commitment: 'finalized' }]);
  const rows = Array.isArray(largest?.value) ? largest.value.slice(0, 20) : null;
  if (!rows || rows.some(row => !isMintAddress(row?.address) || rawUnits(row?.amount) === null)) {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder read failed.', href: accountHref(fields.lpMint), slot: parsed.slot };
  }
  const addresses = rows.map(row => row.address);
  const accounts = await read('getMultipleAccounts', [addresses, { encoding: 'jsonParsed', commitment: 'finalized' }]);
  const listed = accounts?.value;
  if (!Array.isArray(listed) || listed.length !== addresses.length) {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder accounts could not be read.', href: accountHref(fields.lpMint), slot: parsed.slot };
  }
  const owners = listed.map(item => item?.data?.parsed?.info?.owner);
  if (owners.some(owner => !isMintAddress(owner))) {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder accounts could not be read.', href: accountHref(fields.lpMint), slot: parsed.slot };
  }
  const ownerAccounts = await read('getMultipleAccounts', [owners, { encoding: 'base64', commitment: 'finalized' }]);
  const ownerRows = ownerAccounts?.value;
  if (!Array.isArray(ownerRows) || ownerRows.length !== owners.length) {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder accounts could not be read.', href: poolHref, slot: parsed.slot };
  }
  const holders = owners.map((owner, index) => ({
    owner,
    amount: rawUnits(rows[index].amount),
    address: addresses[index],
    accountOwner: ownerRows[index] === null ? null : ownerRows[index]?.owner || null,
  }));
  return classifyFungibleHolders(fields.lpMint, parsed.supply, holders, parsed.slot, liquidity);
}

export async function readPoolLp(pool, read) {
  const poolHref = accountHref(pool);
  try {
    const account = await read('getAccountInfo', [pool, { encoding: 'base64', commitment: 'finalized' }]);
    const slot = Number.isSafeInteger(account?.context?.slot) ? account.context.slot : null;
    const extended = decodeExtendedPool(account?.value?.owner, account?.value?.data);
    if (extended?.kind === 'nft') {
      return { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href: poolHref, slot };
    }
    if (extended?.kind === 'fungible') return await readFungibleLp(extended, read, slot, poolHref);
    const fields = raydiumLpFields(account?.value?.owner, account?.value?.data);
    if (!fields) {
      return { status: 'not-verified', reason: account?.value ? 'This pool program is not decoded for an LP mint.' : 'The pool account was not found.', href: poolHref, slot };
    }
    const [mintAccount, vaults] = await Promise.all([
      read('getAccountInfo', [fields.lpMint, { encoding: 'jsonParsed', commitment: 'finalized' }]),
      read('getMultipleAccounts', [[fields.baseVault, fields.quoteVault], { encoding: 'jsonParsed', commitment: 'finalized' }]),
    ]);
    const parsed = parsedMintSupply(mintAccount);
    if (!parsed) return { status: 'not-verified', unavailable: 'source unavailable', reason: 'The LP mint account could not be read.', href: accountHref(fields.lpMint), slot };
    const vaultRows = vaults?.value;
    const baseBalance = Array.isArray(vaultRows) ? tokenAmount(vaultRows[0]) : null;
    const quoteBalance = Array.isArray(vaultRows) ? tokenAmount(vaultRows[1]) : null;
    if (baseBalance === null || quoteBalance === null) {
      return { status: 'not-verified', unavailable: 'source unavailable', reason: 'A pool vault balance could not be read.', href: poolHref, slot: parsed.slot };
    }
    const liquidity = { lpReserve: fields.lpReserve, baseVault: baseBalance, quoteVault: quoteBalance, href: poolHref };
    if (parsed.supply === 0n) return classifyLpSupply(fields.lpMint, 0n, [], parsed.slot, liquidity);
    const largest = await readTokenAccounts(read, 'getTokenLargestAccounts', [fields.lpMint, { commitment: 'finalized' }]);
    const rows = Array.isArray(largest?.value) ? largest.value.slice(0, 20) : null;
    if (!rows || rows.some(row => !isMintAddress(row?.address) || rawUnits(row?.amount) === null)) {
      return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder read failed.', href: accountHref(fields.lpMint), slot: parsed.slot };
    }
    const addresses = rows.map(row => row.address);
    const accounts = addresses.length ? await read('getMultipleAccounts', [addresses, { encoding: 'jsonParsed', commitment: 'finalized' }]) : { value: [] };
    const listed = accounts?.value;
    if (!Array.isArray(listed) || listed.length !== addresses.length) {
      return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder accounts could not be read.', href: accountHref(fields.lpMint), slot: parsed.slot };
    }
    const holders = listed.map((item, index) => {
      const owner = item?.data?.parsed?.info?.owner;
      return isMintAddress(owner) ? { owner, amount: rawUnits(rows[index].amount), address: addresses[index] } : null;
    });
    if (holders.some(row => !row)) {
      return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP holder accounts could not be read.', href: accountHref(fields.lpMint), slot: parsed.slot };
    }
    return classifyLpSupply(fields.lpMint, parsed.supply, holders, parsed.slot, liquidity);
  } catch {
    return { status: 'not-verified', unavailable: 'source unavailable', reason: 'LP account read failed.', href: poolHref, slot: null };
  }
}

function tokenAmount(account) {
  return rawUnits(account?.data?.parsed?.info?.tokenAmount?.amount);
}

function rawUnits(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  return BigInt(value);
}

export function createMintMarketCache(now = Date.now, budget) {
  const cached = new Map();
  const pending = new Map();
  return async (mint, load) => {
    if (!coreBudgetOpen(budget)) return rateLimitedMarketPartial(String(mint).split(':')[0], now);
    const entry = cached.get(mint);
    if (entry && entry.until > now()) return entry.result;
    if (entry) cached.delete(mint);
    if (pending.has(mint)) return pending.get(mint);
    if (pending.size >= 16) return { kind: 'unavailable' };
    const request = Promise.resolve().then(load).then(result => {
      if (result.kind === 'market' || result.kind === 'no-pool') {
        cached.set(mint, { result, until: now() + 60_000 });
        if (cached.size > 128) cached.delete(cached.keys().next().value);
      }
      return result;
    }).finally(() => pending.delete(mint));
    pending.set(mint, request);
    return request;
  };
}
