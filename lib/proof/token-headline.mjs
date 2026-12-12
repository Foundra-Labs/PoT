import { encode58 } from './core.mjs';
import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { readMarketOnceMore } from './gecko-transport.mjs';
import { isMintAddress } from './mint-quick-check.mjs';

/** One vault side more than this multiple of the other is not a credible price. */
const SIDE_RATIO_LIMIT = 1000;
const CANDIDATE_LIMIT = 20;

const WHIRLPOOL = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const RAYDIUM_CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
// Same PoolState vault offsets as Raydium CLMM. Checked on USDT/USDC 23XoPQqGw9WMsLoqTu8HMzJLD6RnXsufbKyWPLJywsCT.
const RAYDIUM_CLMM_LAYOUT = 'REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2';
const RAYDIUM_AMM = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const RAYDIUM_CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const PUMP_AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const METEORA_DLMM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';

const solscan = address => 'https://solscan.io/account/' + address;

function num(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function plainName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
}

function asBytes(data) {
  const encoded = Array.isArray(data) ? data[0] : data?.data?.[0];
  if (data instanceof Uint8Array) return data;
  if (typeof encoded !== 'string' || encoded.length > 200_000) return null;
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function pubkeyAt(bytes, offset) {
  if (bytes.length < offset + 32) return null;
  const address = encode58(bytes.subarray(offset, offset + 32));
  return isMintAddress(address) ? address : null;
}

/** Vault addresses for pool programs whose account layout was checked on mainnet. */
export function poolVaultAddresses(owner, data) {
  const bytes = asBytes(data);
  if (!bytes) return null;
  let offsets = null;
  if (owner === WHIRLPOOL && bytes.length >= 245) offsets = [133, 213];
  else if ((owner === RAYDIUM_CLMM || owner === RAYDIUM_CLMM_LAYOUT) && bytes.length >= 201) offsets = [137, 169];
  else if (owner === RAYDIUM_AMM && bytes.length === 752) offsets = [336, 368];
  else if (owner === RAYDIUM_CPMM && bytes.length >= 136) offsets = [72, 104];
  else if (owner === PUMP_AMM && bytes.length >= 203) offsets = [139, 171];
  else if (owner === METEORA_DLMM && bytes.length >= 216) offsets = [152, 184];
  if (!offsets) return null;
  const vaults = offsets.map(offset => pubkeyAt(bytes, offset));
  if (vaults.some(vault => !vault) || vaults[0] === vaults[1]) return null;
  return vaults;
}

function mintFromId(id) {
  return typeof id === 'string' && id.startsWith('solana_') ? id.slice('solana_'.length) : '';
}

/** Pools from a GeckoTerminal or CoinGecko on-chain pools document. */
export function poolsFromFeed(body, mint, source) {
  if (source === 'DEX Screener' || !Array.isArray(body?.data)) return [];
  const rows = [];
  const seen = new Set();
  for (const row of body.data) {
    const item = row?.attributes;
    const pool = item?.address;
    const baseMint = mintFromId(row?.relationships?.base_token?.data?.id);
    const quoteMint = mintFromId(row?.relationships?.quote_token?.data?.id);
    if (!isMintAddress(pool) || seen.has(pool) || (baseMint !== mint && quoteMint !== mint)) continue;
    if (!isMintAddress(baseMint) || !isMintAddress(quoteMint)) continue;
    seen.add(pool);
    rows.push({
      pool,
      name: plainName(item?.name),
      baseMint,
      quoteMint,
      basePrice: num(item?.base_token_price_usd),
      quotePrice: num(item?.quote_token_price_usd),
      volume: num(item?.volume_usd?.h24),
    });
  }
  rows.sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1) || a.pool.localeCompare(b.pool));
  return rows;
}

/**
 * Token-level 24h volume when the token document has one.
 * Otherwise the sum of the returned pools, or the single pool when that is all we have.
 */
export function headlineFromFeeds({ mint, source, poolsBody, volumeBody, tokenBody }) {
  const tokenVolume = num(tokenBody?.data?.attributes?.volume_usd?.h24);
  const volumeRows = Array.isArray(volumeBody?.data) && volumeBody.data.length ? volumeBody : poolsBody;
  const listed = poolsFromFeed(volumeRows, mint, source);
  const withVolume = listed.filter(row => row.volume != null);
  let volumeScope = null;
  let headlineVolume24hUsd = null;
  let volumePool = null;
  let volumePoolName = null;
  let volumeEndpoint = null;
  let volumePoolCount = null;
  if (tokenVolume != null && tokenVolume > 0) {
    volumeScope = 'token';
    headlineVolume24hUsd = tokenVolume;
    volumeEndpoint = '/networks/solana/tokens/' + mint;
  } else if (withVolume.length >= 2) {
    volumeScope = 'pools';
    volumePoolCount = withVolume.length;
    headlineVolume24hUsd = withVolume.reduce((sum, row) => sum + row.volume, 0);
    volumeEndpoint = '/networks/solana/tokens/' + mint + '/pools';
  } else if (withVolume.length === 1) {
    volumeScope = 'pool';
    headlineVolume24hUsd = withVolume[0].volume;
    volumePool = withVolume[0].pool;
    volumePoolName = withVolume[0].name || withVolume[0].pool;
    volumeEndpoint = '/networks/solana/tokens/' + mint + '/pools';
  }
  const liquidityCandidates = listed.filter(row => row.basePrice != null && row.quotePrice != null && row.basePrice > 0 && row.quotePrice > 0).slice(0, CANDIDATE_LIMIT);
  return { headlineVolume24hUsd, volumeScope, volumePool, volumePoolName, volumePoolCount, volumeEndpoint, liquidityCandidates };
}

/** Token volume and the volume-sorted pool list. CoinGecko Pro first; public GeckoTerminal only if Pro is absent or fails. */
export async function loadHeadlineFeeds(mint, get, poolsBody, source, options = {}) {
  const proKey = typeof options.proKey === 'string' ? options.proKey : '';
  const plans = [];
  if (proKey && source !== 'DEX Screener') plans.push(coinGeckoPlan({ pro: proKey }));
  plans.push(coinGeckoPlan({}));
  const tokenPath = '/networks/solana/tokens/' + mint;
  let tokenBody = null;
  let volumeBody = null;
  for (const plan of plans) {
    if (tokenBody && volumeBody) break;
    const prefix = plan.tier === 'geckoterminal' ? '' : '/onchain';
    const headers = new Headers({ accept: 'application/json' });
    if (plan.header && plan.key) headers.set(plan.header, plan.key);
    const init = () => ({ redirect: 'manual', headers, credentials: 'omit', signal: AbortSignal.timeout(1500) });
    try {
      const volumeRequest = { path: tokenPath + '/pools', query: { page: '1', sort: 'h24_volume_usd_desc' } };
      if (plan.tier !== 'geckoterminal') volumeRequest.path = '/onchain' + volumeRequest.path;
      const [tokenResponse, volumeResponse] = await Promise.all([
        tokenBody ? Promise.resolve(null) : readMarketOnceMore(get, requestUrl(plan, { path: prefix + tokenPath }), init),
        volumeBody ? Promise.resolve(null) : readMarketOnceMore(get, requestUrl(plan, volumeRequest), init),
      ]);
      if (!tokenBody && tokenResponse?.ok) tokenBody = await tokenResponse.json();
      if (!volumeBody && volumeResponse?.ok) volumeBody = await volumeResponse.json();
    } catch { /* The next plan, or the pool snapshot, still stands. */ }
  }
  return headlineFromFeeds({ mint, source, poolsBody, volumeBody, tokenBody });
}

function uiAmount(amount, decimals) {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const frac = amount % scale;
  const digits = decimals ? frac.toString().padStart(decimals, '0').replace(/0+$/, '') : '';
  const ui = Number(whole.toString() + (digits ? '.' + digits : ''));
  return Number.isFinite(ui) ? ui : null;
}

/**
 * USD value of one pool's two vaults. Each mint is priced once.
 * An imbalanced or drained pool is returned with a status instead of being discarded.
 * Null only when the vaults cannot be priced at all.
 * @returns {{ status: 'priced' | 'imbalanced' | 'drained', usd: number | null, reason: string | null } | null}
 */
export function pricedVaultLiquidity(sides) {
  if (!Array.isArray(sides) || sides.length !== 2) return null;
  const seen = new Set();
  const priced = [];
  for (const side of sides) {
    if (!side || !isMintAddress(side.mint) || seen.has(side.mint)) return null;
    seen.add(side.mint);
    if (!Number.isInteger(side.decimals) || side.decimals < 0 || side.decimals > 18) return null;
    if (typeof side.amount !== 'bigint' || side.amount < 0n) return null;
    if (typeof side.priceUsd !== 'number' || !Number.isFinite(side.priceUsd) || side.priceUsd <= 0) return null;
    const ui = uiAmount(side.amount, side.decimals);
    if (ui == null) return null;
    const usd = ui * side.priceUsd;
    if (!Number.isFinite(usd) || usd < 0) return null;
    priced.push({ mint: side.mint, usd });
  }
  const [a, b] = priced;
  const high = Math.max(a.usd, b.usd);
  const low = Math.min(a.usd, b.usd);
  if (high === 0) return { status: 'drained', usd: null, reason: 'Both vaults are empty.' };
  if (low === 0) return { status: 'drained', usd: null, reason: 'One vault is empty.' };
  if (high > low * SIDE_RATIO_LIMIT) {
    return { status: 'imbalanced', usd: null, reason: 'One side is priced at more than 1000× the other.' };
  }
  return { status: 'priced', usd: a.usd + b.usd, reason: null };
}

function tokenBalance(account) {
  const bytes = asBytes(account?.data ?? account);
  if (!bytes || bytes.length < 72) return null;
  const mint = pubkeyAt(bytes, 0);
  if (!mint) return null;
  const amount = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(64, true);
  return { mint, amount };
}

function mintDecimals(account) {
  const bytes = asBytes(account?.data ?? account);
  if (!bytes || bytes.length < 45) return null;
  const decimals = bytes[44];
  return decimals <= 18 ? decimals : null;
}

function poolEvidence(row, prefix) {
  const name = row.name ? row.name + ' ' : '';
  return prefix + 'pool ' + name + solscan(row.pool) + ' vaults ' + row.vaults.map(solscan).join(' ');
}

function evidence(pools, excluded, observedAt) {
  const lines = [
    ...pools.map(row => poolEvidence(row, '')),
    ...excluded.map(row => poolEvidence(row, row.status + ' ') + ' · ' + row.reason),
  ];
  const lead = pools[0] || excluded[0];
  return {
    usd: pools.length ? pools.reduce((sum, row) => sum + row.usd, 0) : null,
    api: lines.join(' · '),
    href: lead ? solscan(lead.pool) : null,
    pools,
    excluded,
    observedAt,
  };
}

/** Price decoded vaults. `balances` maps vault address to { mint, amount }. `decimals` maps mint to decimals. */
export function liquidityFromVaults(candidates, vaultsByPool, balances, decimals, observedAt = new Date().toISOString()) {
  const used = [];
  const excluded = [];
  const seen = new Set();
  const list = Array.isArray(candidates) ? candidates : [];
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    const vaults = vaultsByPool?.[i];
    if (!row || !isMintAddress(row.pool) || seen.has(row.pool) || !Array.isArray(vaults) || vaults.length !== 2) continue;
    const sides = vaults.map(vault => {
      const balance = balances.get(vault);
      if (!balance) return null;
      const priceUsd = balance.mint === row.baseMint ? row.basePrice : balance.mint === row.quoteMint ? row.quotePrice : null;
      return { mint: balance.mint, amount: balance.amount, decimals: decimals.get(balance.mint), priceUsd, vault };
    });
    if (sides.some(side => !side || side.decimals == null)) continue;
    const priced = pricedVaultLiquidity(sides);
    if (!priced) continue;
    seen.add(row.pool);
    const entry = { pool: row.pool, name: row.name || '', vaults, status: priced.status, reason: priced.reason };
    if (priced.status === 'priced' && priced.usd != null) used.push({ ...entry, usd: priced.usd });
    else excluded.push(entry);
  }
  return used.length || excluded.length ? evidence(used, excluded, observedAt) : null;
}

async function readAccounts(read, addresses) {
  if (!addresses.length) return [];
  const result = await read('getMultipleAccounts', [addresses, { encoding: 'base64', commitment: 'finalized' }]);
  const value = result?.value;
  if (!Array.isArray(value) || value.length !== addresses.length) return null;
  return value;
}

/** Sum of honestly priced vaults across the candidate pools. Null when none can be priced. */
export async function loadVaultLiquidity(candidates, read) {
  const list = (Array.isArray(candidates) ? candidates : []).filter(row => isMintAddress(row?.pool)).slice(0, CANDIDATE_LIMIT);
  if (!list.length || typeof read !== 'function') return null;
  const poolAccounts = await readAccounts(read, list.map(row => row.pool));
  if (!poolAccounts) return null;
  const vaultsByPool = poolAccounts.map((account, index) => poolVaultAddresses(account?.owner, account?.data));
  const vaults = vaultsByPool.flatMap(row => row || []);
  if (!vaults.length) return null;
  const vaultAccounts = await readAccounts(read, vaults);
  if (!vaultAccounts) return null;
  const balances = new Map();
  vaults.forEach((address, index) => {
    const parsed = tokenBalance(vaultAccounts[index]);
    if (parsed) balances.set(address, parsed);
  });
  const mints = [...new Set([...balances.values()].map(row => row.mint))];
  const mintAccounts = await readAccounts(read, mints);
  if (!mintAccounts) return null;
  const decimals = new Map();
  mints.forEach((mint, index) => {
    const value = mintDecimals(mintAccounts[index]);
    if (value != null) decimals.set(mint, value);
  });
  return liquidityFromVaults(list, vaultsByPool, balances, decimals, new Date().toISOString());
}

/** Attach vault liquidity, and drop the candidate list so it is not sent to the browser. */
export async function finishMintMarket(snapshot, read) {
  if (!snapshot || (snapshot.kind !== 'market' && snapshot.kind !== 'no-pool')) return snapshot;
  const { liquidityCandidates, ...rest } = snapshot;
  let liquidity;
  try {
    const priced = await loadVaultLiquidity(liquidityCandidates, read);
    const warnings = priced?.excluded || [];
    liquidity = priced
      ? {
        liquiditySource: priced.usd != null ? 'vaults' : 'warning',
        vaultLiquidityUsd: priced.usd,
        vaultApi: priced.api,
        vaultHref: priced.href,
        vaultObservedAt: priced.observedAt,
        vaultWarnings: warnings,
      }
      : { liquiditySource: 'unknown', vaultLiquidityUsd: null, vaultApi: 'Pool vault balances were not priced.', vaultHref: null, vaultObservedAt: null, vaultWarnings: [] };
  } catch {
    liquidity = { liquiditySource: 'unknown', vaultLiquidityUsd: null, vaultApi: 'Pool vault balances were not read.', vaultHref: null };
  }
  const next = { ...rest, ...liquidity };
  if (next.identity && typeof next.identity === 'object') next.identity = { ...next.identity, ...liquidity };
  return next;
}
