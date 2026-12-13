import { marketMovers } from './ranked-scan.mjs';
import { cheapAuthorityGate, inEarlyWindow } from './early-scanner.mjs';
import { healthVerdict } from './token-health.mjs';

export const SCANNER_CACHE_MS = 60_000;
export const SCANNER_ATTRIBUTION = 'Data by CoinGecko API · GeckoTerminal';

const GECKO_SOURCE = /^(trending|top|new|search|daily)(?:-|$)/;
const DEX_SOURCE = /dex|screener/i;

/** Credit the providers that actually supplied this snapshot. */
export function scannerAttribution(feed) {
  const sources = Array.isArray(feed?.sources) ? feed.sources : [];
  const tokens = Array.isArray(feed?.tokens) ? feed.tokens : [];
  let gecko = sources.length === 0;
  let dex = false;
  for (const row of sources) {
    if (!row || row.status === 'failed') continue;
    const id = String(row.id || '');
    const label = String(row.label || '');
    if (DEX_SOURCE.test(id) || DEX_SOURCE.test(label)) dex = true;
    if (GECKO_SOURCE.test(id) || /gecko|coin\s*gecko/i.test(label)) gecko = true;
  }
  if (tokens.some(token => token?.marketCapSource === 'DEX Screener' || DEX_SOURCE.test(String(token?.marketCapSource || '')))) dex = true;
  const parts = [];
  if (gecko) parts.push('Data by CoinGecko API', 'GeckoTerminal');
  if (dex) parts.push('DEX Screener');
  return parts.join(' · ');
}

function agePhrase(seconds) {
  const phrase = (count, one, many) => count + ' ' + (count === 1 ? one : many);
  if (seconds < 3600) return phrase(Math.max(1, Math.round(seconds / 60)), 'minute', 'minutes');
  if (seconds < 86400) return phrase(Math.max(1, Math.round(seconds / 3600)), 'hour', 'hours');
  return phrase(Math.max(1, Math.round(seconds / 86400)), 'day', 'days');
}

/** Pro pass or operator. Signed-out is 401. Any other signed-in account is 403. */
export function scannerStatus(access) {
  if (!access?.signedIn) return 401;
  if (access.basis === 'pass' || access.basis === 'admin') return 200;
  return 403;
}

export function topMoverRows(feed, now = Date.now() / 1000) {
  return marketMovers(feed, now, 20, 'h1', 'gainers').map(token => {
    const row = { mint: token.mint, href: '/?mint=' + token.mint };
    if (token.symbol) row.symbol = token.symbol;
    if (token.name) row.name = token.name;
    if (Number.isFinite(token.priceUsd)) row.price = token.priceUsd;
    if (Number.isFinite(token.change?.h1)) row.changeH1 = token.change.h1;
    if (Number.isFinite(token.liquidity)) row.liquidity = token.liquidity;
    if (Number.isFinite(token.volume?.h1)) row.volume = token.volume.h1;
    return row;
  });
}

function finiteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** 24h pool volume. A 1h figure is not used in its place. */
function earlyVolume(pool) {
  const nested = pool?.volume_usd && typeof pool.volume_usd === 'object' ? pool.volume_usd.h24 : null;
  const objectVolume = pool?.volume && typeof pool.volume === 'object' ? pool.volume.h24 : null;
  const plain = typeof pool?.volume === 'number' || typeof pool?.volume === 'string' ? pool.volume : null;
  for (const value of [pool?.volume24hUsd, pool?.volumeUsd, nested, objectVolume, plain]) {
    const amount = finiteNumber(value);
    if (amount != null) return amount;
  }
  return null;
}

/** Healthy or Known issuer only. Avoid, Caution, and Unverified stay off the list. */
export function healthyEarlyRows(pools, accounts) {
  const rows = [];
  for (const pool of pools || []) {
    if (!pool || !inEarlyWindow(pool.ageSeconds) || typeof pool.mint !== 'string') continue;
    const account = accounts?.[pool.mint];
    const gate = cheapAuthorityGate(account);
    const read = account && account.ok !== false;
    const verdict = healthVerdict({
      mint: pool.mint,
      scope: ['mint'],
      mintAccount: read
        ? { ok: true, slot: account.slot ?? null, mintAuthority: account.mintAuthority || null, freezeAuthority: account.freezeAuthority || null, extensions: account.extensions || [] }
        : { ok: false, read: account?.read || 'getAccountInfo' },
    });
    if (verdict.level !== 'Healthy' && verdict.level !== 'Known issuer') continue;
    if (!gate.pass && verdict.level !== 'Known issuer') continue;
    const liquidity = typeof pool.liquidity === 'number' ? pool.liquidity : Number.NaN;
    const checked = typeof pool.pool === 'string' && pool.pool.length > 0 && Number.isFinite(liquidity);
    const green = checked;
    const reasons = verdict.reasons.map(row => row.text).filter(Boolean);
    reasons.push('Pool is ' + agePhrase(pool.ageSeconds) + ' old.');
    if (checked) reasons.push('Pool liquidity was checked.');
    const row = {
      mint: pool.mint,
      href: '/?mint=' + pool.mint,
      level: verdict.level,
      green,
      reasons,
    };
    if (pool.symbol) row.symbol = pool.symbol;
    if (pool.name) row.name = pool.name;
    if (typeof pool.price === 'number' && Number.isFinite(pool.price)) row.price = pool.price;
    if (typeof pool.changeH1 === 'number' && Number.isFinite(pool.changeH1)) row.changeH1 = pool.changeH1;
    if (checked) row.liquidity = liquidity;
    const volume = earlyVolume(pool);
    if (volume != null) row.volume = volume;
    rows.push(row);
  }
  return rows;
}

/** One mint-account read replaces the generic Check pill on each mover. */
export function annotateMoverVerdicts(rows, accounts) {
  return (rows || []).map(row => {
    const account = accounts?.[row.mint];
    if (!account) return row;
    const verdict = healthVerdict({
      mint: row.mint,
      scope: ['mint'],
      mintAccount: account.ok === false
        ? { ok: false, read: account.read || 'getMultipleAccounts' }
        : {
          ok: true,
          slot: account.slot ?? null,
          mintAuthority: account.mintAuthority || null,
          freezeAuthority: account.freezeAuthority || null,
          extensions: account.extensions || [],
        },
    });
    const gate = cheapAuthorityGate(account);
    return {
      ...row,
      level: verdict.level,
      green: verdict.level === 'Healthy' || verdict.level === 'Known issuer' ? gate.pass || verdict.level === 'Known issuer' : false,
    };
  });
}

export { priceText, changeText, scannerUpsellHtml, scannerRowsHtml } from './pro-scanner-view.mjs';
