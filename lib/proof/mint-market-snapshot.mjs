import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { encode58 } from './core.mjs';
import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { activeUpstreamLane, admitUpstreamFetch, claimCoreRead, coreBudgetOpen, readMarketOnceMore, temporaryMarketStatus } from './gecko-transport.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { readTokenAccounts } from './token-account-read.mjs';
import { allowlistedQuote, flagPools } from './readout.mjs';
import { loadHeadlineFeeds } from './token-headline.mjs';
import { ANALYST_BUDGET_REASON, isAnalystBudgetError } from './request-security.mjs';
import { poolProviderPartial } from './token-page.mjs';
import { shownPoolLiquidity } from './shown-pool-liquidity.mjs';

export { shownPoolLiquidity };

const raydiumAmmV4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const raydiumCpmm = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const raydiumClmm = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const pumpAmm = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const orcaWhirlpool = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const meteoraDlmm = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const systemProgram = '11111111111111111111111111111111';
const incinerator = '1nc1nerator11111111111111111111111111111111';
const nftLiquidity = new Set([raydiumClmm, orcaWhirlpool, meteoraDlmm,
  'REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2', // Other CLMM layout recognized by token-headline.
]);
// First 8 bytes of recorded PumpSwap and Raydium CPMM pool accounts.
const pumpDisc = 'f19a6d0411b16dbc';
const cpmmDisc = 'f7ede3f5d7c3de46';
export const LP_LOCKERS = Object.freeze({
  // Raydium SDK LOCK_CPMM_AUTH is a PDA even though its account is System-owned.
  '3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH': 'Raydium Burn & Earn',
  // Mainnet program id from streamflow-finance/js-sdk PROGRAM_ID.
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

// LP redemptions use the AMM's internal share count. Direct SPL burns reduce
// mint supply alone. Protocol minimums also never appear in a holder account.
const pumpGlobal = 'ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw';
const pumpGlobalDisc = '95089ccaa0fcb0d9';
const maxU64 = (1n << 64n) - 1n;

function u64(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
}

function poolFields(bytes, { lp, base, quote, baseMint, quoteMint, supplyOffset }, withdrawalsEnabled) {
  const keys = [lp, base, quote, baseMint, quoteMint].map(offset => encode58(bytes.subarray(offset, offset + 32)));
  const [lpMint, baseVault, quoteVault, mintA, mintB] = keys;
  if (keys.some(key => !isMintAddress(key) || key === systemProgram) || new Set(keys).size !== keys.length) return null;
  return { kind: 'fungible', lpMint, baseVault, quoteVault, baseMint: mintA, quoteMint: mintB,
    lpReserve: u64(bytes, supplyOffset), withdrawalsEnabled };
}

export function raydiumLpFields(owner, data) {
  const bytes = poolBytes(data);
  if (owner !== raydiumAmmV4 || !bytes || bytes.length !== 752) return null;
  // raydium-amm: AmmInfo.lp_amount, AmmStatus::withdraw_permission.
  const status = u64(bytes, 0);
  return poolFields(bytes, {
    lp: 464, base: 336, quote: 368, baseMint: 400, quoteMint: 432, supplyOffset: 720,
  }, status === 1n || (status >= 3n && status <= 7n));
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
  if (owner === pumpAmm && bytes.length >= 211 && hasDisc(bytes, pumpDisc)) {
    // PumpSwap Pool.lp_supply follows the two vault keys. Withdrawals are gated by GlobalConfig.
    const fields = poolFields(bytes, {
      lp: 107, base: 139, quote: 171, baseMint: 43, quoteMint: 75, supplyOffset: 203,
    }, null);
    if (fields && bytes.length >= 243) fields.coinCreator = encode58(bytes.subarray(211, 243));
    return fields;
  }
  if (owner === raydiumCpmm && bytes.length >= 341 && hasDisc(bytes, cpmmDisc)) {
    // raydium-cp-swap: packed PoolState.lp_supply and PoolStatusBitIndex::Withdraw.
    return poolFields(bytes, {
      lp: 136, base: 72, quote: 104, baseMint: 168, quoteMint: 200, supplyOffset: 333,
    }, (bytes[329] & 2) === 0);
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
  if (typeof supply !== 'bigint' || supply <= 0n || amounts.some(n => typeof n !== 'bigint' || n < 0n)) return null;
  const rows = amounts.map(amount => {
    const positive = amount > 0n;
    if (!positive) return { hundredths: 0n, remainder: 0n, positive: false };
    const scaled = amount * 10000n;
    return { hundredths: scaled / supply, remainder: scaled % supply, positive: true };
  });
  const covered = amounts.reduce((sum, amount) => sum + amount, 0n);
  if (covered > supply) return null;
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
  return rows.map((row, i) => shareLabel(amounts[i], supply, row.hundredths));
}

function shareLabel(amount, supply, hundredths) {
  if (amount > 0n && amount * 10000n < supply) return 'less than 0.01%';
  if (amount < supply && (supply - amount) * 10000n < supply) return 'more than 99.99%';
  return formatHundredths(hundredths);
}

function percent(label) {
  return label.includes('%') ? label : label + '%';
}

function lpMeasured(reserve, burned, locked, wallets, owners) {
  const labels = lpBucketLabels([burned, locked, wallets], reserve);
  const sorted = [...owners.values()].sort((a, b) => a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1);
  const bars = sorted.slice(0, 12).map(({ amount }, i) => {
    // Use the apportioned wallet label when one owner holds the whole bucket.
    const label = sorted.length === 1 ? labels[2] : shareLabel(amount, reserve, (amount * 10000n + reserve / 2n) / reserve);
    const pct = label.startsWith('less') ? 0.01 : label.startsWith('more') ? 99.99 : Number(label);
    return { pct, emphasis: i === 0, ...(label.includes('%') ? { label } : {}) };
  });
  const largest = bars.length ? bars[0].label || String(bars[0].pct) : '0';
  const ladder = { burned: labels[0], locked: labels[1], wallets: labels[2], largest, walletCount: owners.size };
  return { ladder, bars };
}

export function classifyFungibleHolders(lpMint, supply, holders, slot, vaults = {}) {
  const { base, quote, lpReserve: reserve, withdrawalsEnabled } = vaults;
  const href = accountHref(lpMint);
  const poolHref = keptHref(vaults.href) || href;
  const unknown = reason => ({ status: 'not-verified', reason, href: poolHref, slot });
  if (![base, quote, supply, reserve].every(value => typeof value === 'bigint' && value >= 0n && value <= maxU64)) {
    return unknown('Pool reserve, LP supply or vault balances were not read.');
  }
  if (supply === 0n && reserve === 0n && base === 0n && quote === 0n) {
    return { status: 'withdrawn', reason: 'Liquidity withdrawn. The LP supply is gone and both vaults are empty.', href: poolHref, slot };
  }
  if (!reserve || supply > reserve || !base || !quote) return unknown('The LP supply, pool reserve and vaults do not agree.');

  // Unissued minimums and direct burns are indistinguishable from these balances.
  // The incinerator balance, by contrast, is still included in mint supply.
  let burned = reserve - supply;
  let locked = 0n;
  let wallets = 0n;
  let burnAccount, lockAccount;
  const owners = new Map();
  const accounts = new Set();
  for (const row of holders || []) {
    if (typeof row?.amount !== 'bigint' || row.amount < 0n || !isMintAddress(row.address) || accounts.has(row.address)) {
      return unknown('The LP holder accounts could not be reconciled.');
    }
    accounts.add(row.address);
    if (!row.amount) continue;
    if (!isMintAddress(row.owner) || row.owner === systemProgram || row.frozen || row.delegated) {
      return unknown('LP transfer authority could not be verified.');
    }
    if (row.owner === incinerator) {
      burned += row.amount;
      burnAccount = row.address;
    } else if (LP_LOCKERS[row.owner] || LP_LOCKERS[row.accountOwner]) {
      locked += row.amount;
      lockAccount = row.address;
    } else if (row.accountOwner === systemProgram && PublicKey.isOnCurve(row.owner)) {
      wallets += row.amount;
      const owner = owners.get(row.owner) || { amount: 0n, address: row.address };
      owner.amount += row.amount;
      owners.set(row.owner, owner);
    } else {
      return unknown('Some LP tokens are held by an unverified authority.');
    }
  }
  if (burned + locked + wallets !== reserve) return unknown('The sampled LP accounts do not cover the exact mint supply.');
  const measured = lpMeasured(reserve, burned, locked, wallets, owners);
  const evidence = { slot, poolHref, lpMint, mintSupply: String(supply), poolSupply: String(reserve), ...measured };
  if (burned === reserve) {
    return { status: 'burned', reason: supply === 0n
      ? 'LP mint supply is zero while both vaults still hold tokens.'
      : 'The incinerator holds all remaining LP tokens while both vaults still hold tokens.',
      href: accountHref(burnAccount) || href, ...evidence };
  }
  if (!wallets) {
    return { status: 'locked', reason: 'Recognized lockers hold ' + percent(measured.ladder.locked) + ' of this pool’s LP shares.',
      href: accountHref(lockAccount) || href, ...evidence };
  }
  if (withdrawalsEnabled === false) return unknown('The pool has disabled withdrawals.');
  if (withdrawalsEnabled !== true) return unknown('The pool withdrawal setting could not be verified.');
  const single = owners.size === 1;
  const [wallet, account] = owners.entries().next().value;
  const reason = (single ? 'One wallet holds ' : owners.size + ' wallets hold ') + percent(measured.ladder.wallets)
    + ' of this pool’s LP shares.' + (single ? ' Wallet ' + wallet + '.' : '');
  return { status: 'withdrawable', reason, href: single && accounts.size === 1 ? accountHref(account.address) || href : href, ...evidence };
}

export function classifyLpSupply(lpMint, supply, holders, slot, liquidity) {
  return classifyFungibleHolders(lpMint, supply, holders, slot, {
    ...liquidity, base: liquidity?.baseVault, quote: liquidity?.quoteVault,
  });
}

function rawUnits(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return null;
  const n = BigInt(value);
  return n <= maxU64 ? n : null;
}

function parsedToken(account, mint) {
  const parsed = account?.data?.parsed;
  if (parsed?.type !== 'account' || parsed.info?.mint !== mint || parsed.info.state !== 'initialized') return null;
  return parsed.info;
}

function pumpWithdrawals(config) {
  const bytes = config?.owner === pumpAmm && poolBytes(config.data);
  return bytes && bytes.length > 56 && hasDisc(bytes, pumpGlobalDisc) ? (bytes[56] & 4) === 0 : null;
}

// Discovery only. Never use the largest-accounts amounts as balances in the verdict.
async function discoverHolders(read, lpMint) {
  const largest = await readTokenAccounts(read, 'getTokenLargestAccounts', [lpMint, { commitment: 'finalized' }]);
  if (largest.value.some(row => rawUnits(row.amount) === null)) return null;
  const addresses = largest.value.slice(0, 20).filter(row => rawUnits(row.amount) !== 0n).map(row => row.address);
  if (!addresses.length || !addresses.every(isMintAddress) || new Set(addresses).size !== addresses.length) return null;
  const accounts = await read('getMultipleAccounts', [addresses, { encoding: 'jsonParsed', commitment: 'finalized' }]);
  const owners = addresses.map((_, i) => accounts?.value?.[i]?.data?.parsed?.info?.owner);
  if (!owners.every(isMintAddress)) return null;
  return { addresses, owners };
}

export async function readPoolLp(pool, read, expectedMint) {
  const href = accountHref(pool);
  let slot = null;
  const unknown = reason => ({ status: 'not-verified', reason, href, slot });
  const failed = reason => ({ ...unknown(reason), unavailable: 'source unavailable' });
  try {
    const account = await read('getAccountInfo', [pool, { encoding: 'base64', commitment: 'finalized' }]);
    slot = Number.isSafeInteger(account?.context?.slot) ? account.context.slot : null;
    const program = account?.value?.owner;
    const decode = data => program === raydiumAmmV4 ? raydiumLpFields(program, data) : decodeExtendedPool(program, data);
    const fields = decode(account?.value?.data);
    if (fields?.kind === 'nft') return unknown('Liquidity positions are NFTs; not checked');
    if (!fields) return unknown(account?.value ? 'This pool program is not decoded for an LP mint.' : 'The pool account was not found.');
    const { lpMint, baseVault, quoteVault, baseMint, quoteMint } = fields;
    if (expectedMint && expectedMint !== baseMint && expectedMint !== quoteMint) return unknown('The pool does not contain the requested mint.');

    // Only the last getMultipleAccounts response supplies numbers. The initial
    // reads discover keys, including the authorities for up to 20 LP accounts.
    const keys = [pool, lpMint, baseVault, quoteVault];
    if (program === pumpAmm) keys.push(pumpGlobal);
    const batch = extra => read('getMultipleAccounts', [[...keys, ...extra], { encoding: 'jsonParsed', commitment: 'finalized' }]);
    // On migrated pools a subsequent creator deposit can account for the whole
    // outstanding mint. Check the actual Token-2022 ATA in the same read, never
    // infer ownership from the creator key or use the ATA as a partial sample.
    const creator = fields.coinCreator;
    const candidate = creator && creator !== systemProgram
      ? getAssociatedTokenAddressSync(new PublicKey(lpMint), new PublicKey(creator), true, TOKEN_2022_PROGRAM_ID).toBase58()
      : null;
    let extra = candidate ? [candidate, creator] : [];
    let snapshot = await batch(extra);
    if (!snapshot?.value?.[1]) return failed('The LP mint account could not be read.');
    let addresses = [], owners = [];
    const issued = snapshot.value[1].data?.parsed?.info?.supply;
    if (issued !== '0') {
      const token = candidate && parsedToken(snapshot.value[keys.length], lpMint);
      if (token && token.owner === creator && token.tokenAmount?.amount === issued) {
        addresses = [candidate];
        owners = [creator];
      } else {
        const discovered = await discoverHolders(read, lpMint);
        if (!discovered) return failed('LP holder accounts could not be read.');
        ({ addresses, owners } = discovered);
        extra = [...addresses, ...owners];
        snapshot = await batch(extra);
      }
    }
    slot = snapshot?.context?.slot ?? null;
    const rows = snapshot?.value;
    if (!Number.isSafeInteger(slot) || slot <= 0 || !Array.isArray(rows) || rows.length !== keys.length + extra.length) {
      return failed('The pool, LP mint and vault balances could not be read together.');
    }
    const [state, mint, vaultA, vaultB, config] = rows;
    const current = state?.owner === program && decode(state.data);
    if (!current || ['lpMint', 'baseVault', 'quoteVault', 'baseMint', 'quoteMint'].some(key => current[key] !== fields[key])) {
      return unknown('The pool accounts changed during the read.');
    }
    const mintData = mint?.data?.parsed;
    const supply = mintData?.type === 'mint' && mintData.info?.isInitialized !== false ? rawUnits(mintData.info?.supply) : null;
    if (supply === null) return failed('The LP mint account could not be read.');
    const base = rawUnits(parsedToken(vaultA, baseMint)?.tokenAmount?.amount);
    const quote = rawUnits(parsedToken(vaultB, quoteMint)?.tokenAmount?.amount);
    if (base === null || quote === null) return failed('A pool vault balance could not be read.');
    const holders = [];
    for (const [i, address] of addresses.entries()) {
      const token = rows[keys.length + i];
      const info = parsedToken(token, lpMint);
      const amount = rawUnits(info?.tokenAmount?.amount);
      if (amount === null || info.owner !== owners[i] || token.owner !== mint.owner) {
        return unknown('An LP account changed or could not be verified.');
      }
      const authority = rows[keys.length + addresses.length + i];
      holders.push({ address, amount, owner: info.owner, accountOwner: authority?.owner, delegated: Boolean(info.delegate) });
    }
    return classifyFungibleHolders(lpMint, supply, holders, slot, {
      base, quote, href, lpReserve: current.lpReserve,
      withdrawalsEnabled: program === pumpAmm ? pumpWithdrawals(config) : current.withdrawalsEnabled,
    });
  } catch {
    return failed('LP account read failed.');
  }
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
