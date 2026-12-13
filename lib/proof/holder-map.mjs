import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { ANALYST_BUDGET_REASON, isAnalystBudgetError } from './request-security.mjs';

export const HOLDER_TTL_MS = 5 * 60 * 1000;

const SYSTEM = '11111111111111111111111111111111';
// Raydium AMM v4 authority, then Raydium CPMM authority.
export const POOL_AUTHORITIES = new Set([
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1',
  'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL',
]);
/** Program allowlist for pool and vault accounts. Labels are used only when the account owner matches. */
export const VAULT_PROGRAMS = Object.freeze({
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM v4',
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'Raydium CPMM',
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium CLMM',
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'PumpSwap',
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca Whirlpool',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora DLMM',
});

const FILLS = { wallet: '#6FA8FF', pda: '#B596FF', vault: '#B596FF', exchange: '#46CFE0', unverified: '#8B9A93' };
const LETTERS = { wallet: 'W', pda: 'P', vault: 'P', exchange: 'E', unverified: '?' };

export function classifyHolderOwner({ read, accountOwner, label, address, vaults }) {
  const locker = VAULT_PROGRAMS[accountOwner];
  if (read && locker) return { type: 'vault', label: locker };
  if (address && (POOL_AUTHORITIES.has(address) || vaults?.has?.(address))) return { type: 'vault', label: 'Pool or vault' };
  if (address === SYSTEM) return { type: 'unverified', label: null };
  if (read && accountOwner && accountOwner !== SYSTEM) return { type: 'pda', label: 'Program-owned account' };
  if (typeof label === 'string' && label.trim()) return { type: 'exchange', label: label.trim().slice(0, 40) + ', labelled by CoinGecko' };
  if (read && accountOwner === SYSTEM) return { type: 'wallet', label: 'Wallet' };
  return { type: 'unverified', label: null };
}

export function parseTopHolders(body) {
  const holders = body?.data?.attributes?.holders;
  if (!Array.isArray(holders)) return null;
  const rows = [];
  for (const row of holders.slice(0, 40)) {
    const address = row?.address || row?.account;
    const percent = Number(row?.percentage ?? row?.percent);
    if (!isMintAddress(address) || !Number.isFinite(percent) || percent < 0 || percent > 100) continue;
    rows.push({
      address,
      owner: isMintAddress(row?.owner) ? row.owner : null,
      percent,
      amount: typeof row?.amount === 'string' && /^\d{1,24}$/.test(row.amount) ? row.amount : null,
      label: typeof row?.label === 'string' ? row.label : null,
    });
  }
  if (!rows.length) return null;
  const sum = rows.reduce((total, row) => total + row.percent, 0);
  if (sum > 100.01) return null;
  return rows;
}

export function holderConcentration(rows) {
  const top = rows.slice(0, 10);
  const raw = top.reduce((total, row) => total + row.percent, 0);
  const excluded = top.filter(row => row.type !== 'vault' && row.type !== 'pda').reduce((total, row) => total + row.percent, 0);
  return {
    rawTop10: Math.round(raw * 100) / 100,
    excludedTop10: Math.round(excluded * 100) / 100,
  };
}

export function holderTransferLinks(transfers, owners) {
  const set = new Set((owners || []).slice(0, 20).filter(isMintAddress));
  const links = [];
  let checked = 0;
  for (const row of Array.isArray(transfers) ? transfers : []) {
    checked += 1;
    if (!set.has(row?.from) || !set.has(row?.to)) continue;
    if (typeof row.signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature)) continue;
    links.push({
      from: row.from, to: row.to, label: 'observed transfer',
      href: 'https://solscan.io/tx/' + row.signature,
    });
  }
  return { links, checked };
}

/** Spiral placement. Radius follows the square root of share. Vaults use the P letter. */
export function packCircles(rows, size = 326) {
  const width = Number.isFinite(size) ? size : 326;
  const source = rows.slice(0, 40)
    .map(row => ({ ...row, percent: Number(row.percent) || 0 }))
    .sort((a, b) => b.percent - a.percent || String(a.address || '').localeCompare(String(b.address || '')));
  const base = 14.2 * (width / 340);
  let placed = [];
  let scale = 1;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const k = base * scale;
    placed = [];
    let fit = true;
    const originX = width / 2;
    const originY = width * 0.5;
    for (const row of source) {
      const share = Math.max(row.percent, 0);
      const radius = Math.max(share < 1 ? 4 : 7, k * Math.sqrt(share));
      let angle = 0;
      let distance = 0;
      let spot = null;
      for (let step = 0; step < 4000; step += 1) {
        const cx = originX + distance * Math.cos(angle);
        const cy = originY + distance * Math.sin(angle) * 0.86;
        const inside = cx - radius > 2 && cx + radius < width - 2 && cy - radius > 2 && cy + radius < width * 0.98;
        const clear = placed.every(other => Math.hypot(other.cx - cx, other.cy - cy) >= other.r + radius + 3);
        if (inside && clear) { spot = { cx, cy }; break; }
        angle += 0.55;
        distance += 0.35;
      }
      if (!spot) { fit = false; break; }
      placed.push({
        ...row, r: radius, cx: spot.cx, cy: spot.cy,
        fill: FILLS[row.type] || FILLS.unverified,
        letter: LETTERS[row.type] || LETTERS.unverified,
      });
    }
    if (fit) break;
    scale *= 0.82;
  }
  return { width, height: width, placed };
}

function aborted(signal) {
  return Boolean(signal?.aborted);
}

function abortError() {
  const error = new Error('timed out');
  error.name = 'AbortError';
  return error;
}

function isAbort(error, signal) {
  return aborted(signal) || error?.name === 'AbortError';
}

async function abortable(signal, run) {
  const work = Promise.resolve().then(run);
  if (!signal) return work;
  if (aborted(signal)) {
    work.catch(() => {});
    throw abortError();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(value => {
      signal.removeEventListener('abort', onAbort);
      if (aborted(signal)) reject(abortError());
      else resolve(value);
    }, error => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

function annotate(rows, reads, vaults) {
  return rows.map((row, index) => {
    const read = reads ? reads[index] : null;
    const kind = classifyHolderOwner({
      read: Boolean(reads),
      accountOwner: read ? read.owner : undefined,
      label: row.label,
      address: row.owner || read?.tokenOwner || row.address,
      vaults,
    });
    const owner = row.owner || read?.tokenOwner || row.address;
    return {
      ...row, owner, type: kind.type, display: kind.label,
      href: 'https://solscan.io/account/' + (owner || row.address),
    };
  });
}

/**
 * @param {string} mint
 * @param {{ credentials?: { pro?: string, demo?: string }, fetchImpl?: typeof fetch, read?: Function, store?: { getState?: (key: string, fallback?: any, signal?: AbortSignal) => Promise<any>, putState?: (key: string, value: any, signal?: AbortSignal) => Promise<any> }, now?: () => number, transfers?: any[], reservePro?: (signal?: AbortSignal) => Promise<void>, signal?: AbortSignal }} [options]
 */
export async function loadHolderMap(mint, { credentials, fetchImpl = fetch, read, store, now = Date.now, transfers = [], reservePro, vaults, signal } = {}) {
  if (!isMintAddress(mint)) return { kind: 'invalid' };
  const clock = typeof now === 'function' ? now : () => now;
  const key = 'cg-holders:v1:' + mint;
  const at = clock();
  let saved = null;
  try { saved = await abortable(signal, () => store?.getState?.(key, null, signal)); }
  catch (error) {
    if (isAbort(error, signal)) throw error;
    saved = null;
  }
  const savedAt = Date.parse(saved?.fetchedAt || '');
  if (saved?.kind === 'holders' && saved.mint === mint && Number.isFinite(savedAt) && at >= savedAt && at - savedAt < HOLDER_TTL_MS) {
    return { ...saved, cacheAgeSec: Math.floor((at - savedAt) / 1000) };
  }
  let plan = coinGeckoPlan(credentials);
  if (plan.tier !== 'geckoterminal' && reservePro) {
    try { await abortable(signal, () => reservePro(signal)); }
    catch (error) {
      if (isAbort(error, signal)) throw error;
      if (isAnalystBudgetError(error)) {
        if (saved?.kind === 'holders' && saved.mint === mint && Number.isFinite(savedAt)) {
          return { ...saved, cacheAgeSec: Math.max(0, Math.floor((at - savedAt) / 1000)), stale: true };
        }
        return { kind: 'limited', reason: ANALYST_BUDGET_REASON, retryMinutes: error.retryMinutes || 1 };
      }
      plan = coinGeckoPlan({});
    }
  }
  const unavailable = { kind: 'unavailable', reason: 'CoinGecko top holders are unavailable.' };
  const requestPlan = async active => {
    const path = (active.tier === 'geckoterminal' ? '' : '/onchain') + '/networks/solana/tokens/' + mint + '/top_holders';
    const url = requestUrl(active, { path, query: { holders: 'max' } });
    const headers = { accept: 'application/json' };
    if (active.header && active.key) headers[active.header] = active.key;
    const fetchSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500);
    const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: fetchSignal });
    return { response, path, tier: active.tier === 'geckoterminal' ? 'geckoterminal' : 'coingecko' };
  };
  try {
    let loaded = await requestPlan(plan);
    if (!loaded.response?.ok && plan.tier !== 'geckoterminal') loaded = await requestPlan(coinGeckoPlan({}));
    const { response, path, tier } = loaded;
    if (!response?.ok) return unavailable;
    const text = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
    if (text.length > 200_000) return unavailable;
    const parsed = parseTopHolders(JSON.parse(text));
    if (!parsed) return unavailable;
    let reads = null;
    if (read) {
      try {
      const accounts = parsed.map(row => row.address);
      const listed = await read('getMultipleAccounts', [accounts, { encoding: 'jsonParsed', commitment: 'finalized' }]);
      if (Array.isArray(listed?.value) && listed.value.length === accounts.length) {
        const owners = listed.value.map((item, index) => {
          const tokenOwner = item?.data?.parsed?.info?.owner;
          return isMintAddress(tokenOwner) ? tokenOwner : accounts[index];
        });
        const ownerAccounts = await read('getMultipleAccounts', [owners, { encoding: 'base64', commitment: 'finalized' }]);
        if (Array.isArray(ownerAccounts?.value) && ownerAccounts.value.length === owners.length) {
          reads = ownerAccounts.value.map((item, index) => ({
            owner: item ? item.owner : null,
            tokenOwner: owners[index],
          }));
        }
      }
      } catch { reads = null; }
    }
    const rows = annotate(parsed, reads, vaults);
    const concentration = holderConcentration(rows);
    const linked = holderTransferLinks(transfers, rows.map(row => row.owner));
    const result = {
      kind: 'holders', mint, rows, ...concentration,
      links: linked.links, linksChecked: linked.links.length, linksSampled: linked.checked,
      endpoint: path, fetchedAt: new Date(at).toISOString(), cacheAgeSec: 0, tier,
      attribution: tier === 'geckoterminal' ? 'Data by GeckoTerminal' : 'Data by CoinGecko API',
      sourceUrl: tier === 'geckoterminal' ? 'https://www.geckoterminal.com' : 'https://www.coingecko.com/en/api',
    };
    try { await abortable(signal, () => store?.putState?.(key, result, signal)); }
    catch (error) {
      if (isAbort(error, signal)) throw error;
    }
    return result;
  } catch (error) {
    if (isAbort(error, signal)) throw error;
    return unavailable;
  }
}

/** View box around the packed circles, with padding, so empty canvas is cropped. */
export function cropPacked(placed, pad = 12) {
  const rows = Array.isArray(placed) ? placed : [];
  if (!rows.length) return { x: 0, y: 0, width: 1, height: 1 };
  const minX = Math.min(...rows.map(row => row.cx - row.r)) - pad;
  const minY = Math.min(...rows.map(row => row.cy - row.r)) - pad;
  const maxX = Math.max(...rows.map(row => row.cx + row.r)) + pad;
  const maxY = Math.max(...rows.map(row => row.cy + row.r)) + pad;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

export function circlesOverlap(placed) {
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const dx = placed[i].cx - placed[j].cx;
      const dy = placed[i].cy - placed[j].cy;
      const gap = Math.hypot(dx, dy) - placed[i].r - placed[j].r;
      if (gap < -0.05) return true;
    }
  }
  return false;
}
