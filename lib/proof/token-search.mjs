import { parseInput } from './core.mjs';
import { coinGeckoPlan, requestUrl } from './coingecko-onchain.mjs';
import { isMintAddress } from './mint-quick-check.mjs';

export function mintFromQuery(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 200) return null;
  try {
    const parsed = parseInput(trimmed);
    return parsed.type === 'mint' && isMintAddress(parsed.value) ? parsed.value : null;
  } catch {
    return null;
  }
}

export function validSearchQuery(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 32 && /^[A-Za-z0-9][A-Za-z0-9 .$-]*$/.test(value);
}

function liquidity(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/** Up to five Solana pools. Never picks one. sharedTicker is true when the name matches more than one mint. */
export function searchCandidates(body, query) {
  const rows = Array.isArray(body?.data) ? body.data : null;
  if (!rows) return null;
  const wanted = String(query || '').trim().toLowerCase();
  const listed = new Set();
  for (const row of Array.isArray(body?.included) ? body.included : []) {
    const listedId = typeof row?.attributes?.coingecko_coin_id === 'string' ? row.attributes.coingecko_coin_id.trim() : '';
    if (row?.type === 'token' && listedId) listed.add(row.id);
  }
  const pools = [];
  const mints = new Set();
  for (const row of rows) {
    const base = row?.relationships?.base_token?.data?.id;
    if (typeof base !== 'string' || !base.startsWith('solana_')) continue;
    const mint = base.slice('solana_'.length);
    const address = row?.attributes?.address;
    const name = row?.attributes?.name;
    if (!isMintAddress(mint) || !isMintAddress(address) || typeof name !== 'string' || !name) continue;
    const created = Date.parse(row.attributes.pool_created_at || '');
    const usd = liquidity(row.attributes.reserve_in_usd);
    if (!Number.isFinite(created) || usd === null) continue;
    const symbol = name.split('/')[0].trim().slice(0, 16);
    mints.add(mint);
    pools.push({
      mint, pool: address, name: name.slice(0, 80), symbol,
      liquidityUsd: usd, poolCreatedAt: new Date(created).toISOString(),
      listed: listed.has(base) || (typeof row.attributes?.coingecko_coin_id === 'string' && row.attributes.coingecko_coin_id.trim().length > 0),
    });
  }
  pools.sort((a, b) => b.liquidityUsd - a.liquidityUsd || a.pool.localeCompare(b.pool));
  return { candidates: pools.slice(0, 5), sharedTicker: mints.size > 1 && wanted.length > 0 };
}

export function searchIsCacheable(result) {
  return result?.kind === 'matches' && Array.isArray(result.candidates) && result.candidates.length > 0;
}

export async function fetchTokenSearch(query, credentials, fetchImpl = fetch, now = Date.now, reservePro) {
  if (!validSearchQuery(query)) return { kind: 'invalid' };
  const plan = coinGeckoPlan(credentials);
  const attempts = [];
  if (plan.tier !== 'geckoterminal') {
    let allowed = true;
    if (reservePro) {
      try { await reservePro(); } catch { allowed = false; }
    }
    if (allowed) attempts.push(plan);
  }
  if (!attempts.length || attempts[0].tier !== 'geckoterminal') attempts.push(coinGeckoPlan({}));
  const unavailable = { kind: 'unavailable', reason: 'Search source unavailable.' };
  for (const active of attempts) {
    try {
      const tier = active.tier === 'geckoterminal' ? 'geckoterminal' : 'coingecko';
      const path = (tier === 'geckoterminal' ? '' : '/onchain') + '/search/pools';
      const url = requestUrl(active, { path, query: { query, network: 'solana' } });
      const headers = { accept: 'application/json' };
      if (active.header && active.key) headers[active.header] = active.key;
      const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(6000) });
      if (!response?.ok) continue;
      const text = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
      if (text.length > 400_000) continue;
      const parsed = searchCandidates(JSON.parse(text), query);
      if (!parsed) continue;
      const at = typeof now === 'function' ? now() : now;
      return {
        kind: 'matches', query, ...parsed, endpoint: path, tier,
        fetchedAt: new Date(at).toISOString(),
        attribution: tier === 'geckoterminal' ? 'Data by GeckoTerminal' : 'Data by CoinGecko API',
        sourceUrl: tier === 'geckoterminal' ? 'https://www.geckoterminal.com' : 'https://www.coingecko.com/en/api',
      };
    } catch { /* try the public host */ }
  }
  return unavailable;
}
