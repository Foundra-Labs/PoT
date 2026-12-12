export const EARLY_MIN_SECONDS = 15 * 60;
export const EARLY_MAX_SECONDS = 48 * 3600;
export const EARLY_CACHE_MS = 5 * 60 * 1000;
export const EARLY_CACHE_KEY = 'early-scanner:v6';
export const EARLY_READ_LIMIT = 12;
export const EARLY_MIN_LIQUIDITY = 5000;
const EMPTY = 'No pools between 15 minutes and 48 hours old passed the authority check.';

let memory = null;

export function inEarlyWindow(ageSeconds) {
  return Number.isFinite(ageSeconds) && ageSeconds >= EARLY_MIN_SECONDS && ageSeconds <= EARLY_MAX_SECONDS;
}

export function resetEarlyCache() { memory = null; }

export function readEarlyCache(now, saved) {
  if (memory && memory.expires > now) return memory.body;
  if (saved && saved.expires > now && saved.body) return saved.body;
  return null;
}

export function rememberEarly(body, now, ttl = EARLY_CACHE_MS) {
  memory = { body, expires: now + ttl };
  return memory;
}

export function prepareEarlyPools(pools) {
  return pools.filter(pool => inEarlyWindow(pool.ageSeconds) && Number(pool.liquidity) >= EARLY_MIN_LIQUIDITY)
    .sort((a, b) => Number(b.liquidity) - Number(a.liquidity) || a.mint.localeCompare(b.mint))
    .slice(0, EARLY_READ_LIMIT);
}

export function rankEarlyPick(pool, gate) {
  let score = 0;
  const parts = [];
  if (gate.reason.includes('both revoked')) { score += 40; parts.push('authorities revoked'); }
  else if (gate.pass) { score += 10; parts.push('mint authority still active'); }
  const liquidity = Number(pool.liquidity);
  if (liquidity >= 100000) { score += 30; parts.push('$' + Math.round(liquidity / 1000) + 'K liquidity'); }
  else if (liquidity >= EARLY_MIN_LIQUIDITY) { score += 15; parts.push('$' + Math.round(liquidity).toLocaleString('en-US') + ' liquidity'); }
  const volume = Number(pool.volumeH1);
  if (volume >= 1000) { score += 15; parts.push('1h volume $' + Math.round(volume).toLocaleString('en-US')); }
  const buyers = Number(pool.buyersH1);
  if (Number.isFinite(buyers) && buyers >= 10) { score += Math.min(15, Math.round(buyers / 5)); parts.push(buyers + ' buyers in 1h'); }
  const top = Number(pool.topHolderPct);
  if (Number.isFinite(top) && top > 0 && top < 20) { score += 10; parts.push('top holder under 20%'); }
  return { score, rankReason: 'Ranks for ' + (parts.slice(0, 3).join(', ') || 'passing the authority check') + '.' };
}

export function mintInfoFromAccount(account) {
  const info = account?.value?.data?.parsed?.type === 'mint' ? account.value.data.parsed.info : null;
  if (!info) return { ok: false, read: 'getAccountInfo' };
  const extensions = [];
  for (const ext of info.extensions || []) {
    if (ext?.extension === 'transferFeeConfig') extensions.push('transferFee');
    if (ext?.extension === 'permanentDelegate') extensions.push('permanentDelegate');
    if (ext?.extension === 'transferHook') extensions.push('transferHook');
    if (ext?.extension === 'defaultAccountState' && Number(ext.state?.state) === 2) extensions.push('defaultFrozen');
  }
  return {
    ok: true,
    slot: Number.isSafeInteger(account?.context?.slot) ? account.context.slot : null,
    mintAuthority: info.mintAuthority || null,
    freezeAuthority: info.freezeAuthority || null,
    extensions,
  };
}

function agePhrase(seconds) {
  const phrase = (count, one, many) => count + ' ' + (count === 1 ? one : many);
  if (seconds < 3600) return phrase(Math.max(1, Math.round(seconds / 60)), 'minute', 'minutes');
  if (seconds < 86400) return phrase(Math.max(1, Math.round(seconds / 3600)), 'hour', 'hours');
  return phrase(Math.max(1, Math.round(seconds / 86400)), 'day', 'days');
}

export function cheapAuthorityGate(account) {
  if (!account || account.ok === false) return { pass: false, reason: 'Mint account was not read (getAccountInfo).' };
  const extensions = account.extensions || [];
  if (account.freezeAuthority) return { pass: false, reason: 'Freeze authority is still active.' };
  if (extensions.includes('transferHook')) return { pass: false, reason: 'A transfer hook can block transfers.' };
  if (extensions.includes('permanentDelegate')) return { pass: false, reason: 'A permanent delegate can move tokens.' };
  if (extensions.includes('defaultFrozen')) return { pass: false, reason: 'New token accounts start frozen.' };
  if (account.mintAuthority) return { pass: true, reason: 'Mint authority is still active, so more supply can be created.' };
  if (extensions.includes('transferFee')) return { pass: true, reason: 'A transfer fee is configured.' };
  return { pass: true, reason: 'Mint authority and freeze authority are both revoked.' };
}

export function selectEarlyPicks(pools, accounts, { poolsRead = true } = {}) {
  if (!poolsRead) return { picks: [], sentence: 'Pool feeds could not be read (CoinGecko onchain or GeckoTerminal).' };
  const aged = pools.filter(pool => inEarlyWindow(pool.ageSeconds));
  const windowed = prepareEarlyPools(pools);
  if (!aged.length) return { picks: [], sentence: 'No pools are between 15 minutes and 48 hours old.' };
  if (!windowed.length) return { picks: [], sentence: 'No pools in that window have at least $5,000 liquidity.' };
  const unread = windowed.filter(pool => !accounts?.[pool.mint] || accounts[pool.mint].ok === false);
  const picks = [];
  for (const pool of windowed) {
    const account = accounts?.[pool.mint];
    const gate = cheapAuthorityGate(account);
    if (!gate.pass) continue;
    const ranked = rankEarlyPick(pool, gate);
    const chip = gate.reason.includes('both revoked') ? 'revoked' : gate.pass ? 'active' : null;
    const reasons = [ranked.rankReason, 'Pool is ' + agePhrase(pool.ageSeconds) + ' old.'];
    picks.push({
      mint: pool.mint,
      pool: pool.pool,
      symbol: pool.symbol || '',
      name: pool.name || '',
      ageSeconds: pool.ageSeconds,
      liquidity: pool.liquidity,
      price: pool.price ?? null,
      changeH1: pool.changeH1 ?? null,
      score: ranked.score,
      chip,
      reason: reasons.join(' '),
      reasons,
      slot: account.slot ?? null,
      href: 'https://solscan.io/token/' + pool.mint,
    });
  }
  if (!picks.length && unread.length === windowed.length) return { picks: [], sentence: 'Mint accounts could not be read (getAccountInfo).' };
  if (!picks.length) return { picks: [], sentence: EMPTY };
  const byMint = new Map();
  for (const pick of picks) {
    const group = byMint.get(pick.mint) || [];
    group.push(pick);
    byMint.set(pick.mint, group);
  }
  const unique = [...byMint.values()].map(group => {
    const best = [...group].sort((a, b) => b.score - a.score || a.pool.localeCompare(b.pool))[0];
    const note = group.length > 1 ? group.length + ' pools; showing the strongest.' : null;
    return { ...best, poolCount: group.length, reasons: note ? [...best.reasons, note] : best.reasons, reason: best.reason + (note ? ' ' + note : '') };
  }).sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return { picks: unique, sentence: null };
}

export function earlyList(result) {
  if (!result?.picks?.length) return { showTable: false, sentence: result?.sentence || EMPTY };
  return { showTable: true, sentence: null };
}
