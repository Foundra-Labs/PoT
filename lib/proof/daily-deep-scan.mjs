import { launchConditions } from './daily-conditions.mjs';
import { rankedBoards, mergeRankedBoards, minimumRankedRows } from './ranked-scan.mjs';
import { overviewTarget } from './token-overview.mjs';
import { canonicalJson } from './store.mjs';

export const dailyDeepNetworks = ['solana', 'bsc', 'robinhood'];
export const utcScanDay = (milliseconds = Date.now()) => new Date(milliseconds).toISOString().slice(0, 10);
export const dailyStateKey = day => 'daily-deep-scan:v2:' + day;
export const dailyEvidenceLimit = 12;
export const dailyEvidenceBatch = 3;
const fresh = (t, now) => typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= now + 5 && now - t <= 120;
const sameTarget = (a, b) => a?.network === b?.network && a.mint === b.mint && a.pool === b.pool;

function eligibleToken(token, network, normalize) {
  if (token?.network !== network) return false;
  try { return !!normalize(network, token.mint, token.pool); }
  catch { return false; }
}

/** Choose the strongest 24h observation across fresh, usable results, never from a stale or spoofed chain. */
export function selectDailyLeader(feeds, now, normalize = overviewTarget, networks = dailyDeepNetworks) {
  const results = [], coverage = [];
  for (const chain of networks) {
    const chainFeeds = feeds.filter(feed => feed?.network === chain &&
      fresh(feed.checkedAt, now) && Array.isArray(feed.tokens) &&
      Array.isArray(feed.sources) && feed.sources.some(source => source?.status === 'ok'));
    if (!chainFeeds.length) { coverage.push({ chain, status:'unavailable', qualified:0, checkedAt:null }); continue; }
    const pools = new Map(), conflicting = new Set();
    for (const feed of chainFeeds) for (const row of feed.tokens) {
      if (!eligibleToken(row, chain, normalize) || !fresh(row.checkedAt, now) || conflicting.has(row.pool)) continue;
      const previous = pools.get(row.pool);
      if (previous && previous.mint !== row.mint) { pools.delete(row.pool); conflicting.add(row.pool); continue; }
      if (!previous || row.checkedAt > previous.checkedAt) pools.set(row.pool, row);
    }
    const windows = rankedBoards([...pools.values()], now);
    results.push({ chain, windows });
    coverage.push({ chain, status:chainFeeds.some(feed => feed.partial) ? 'partial' : 'available',
      qualified:windows.h24.count, checkedAt:Math.max(...chainFeeds.map(feed => feed.checkedAt)) });
  }
  const qualified = coverage.reduce((sum,v) => sum + v.qualified, 0);
  const leaders = qualified >= minimumRankedRows ? mergeRankedBoards(results, 'h24') : [];
  return { pick:leaders[0] ?? null, leaders, coverage, qualified };
}

export function usableDailyBrief(brief, target, now) {
  const market = brief?.market;
  return sameTarget(brief?.target,target) && sameTarget(market,target) && fresh(market.checkedAt,now) &&
    Number.isFinite(market.priceUsd) && market.priceUsd > 0 && Number.isFinite(market.liquidity) && market.liquidity >= 10000 &&
    Array.isArray(brief.checks) && Array.isArray(brief.sources) && brief.sources.some(source => source?.id === 'market' && ['ok','partial'].includes(source.status));
}

// Never promote a daily leader based on price/volume when a security finding is
// adverse or critical screening coverage is missing. A pass is not a clearance.
export function dailyBriefScreen(brief, target, now) {
  if (!sameTarget(brief?.target,target) || !Array.isArray(brief.checks)) return 'market';
  if (brief.checks.some(check=>check?.level==='concern')) return 'concern';
  if (!usableDailyBrief(brief,target,now)) return 'market';
  const security = brief.sources.find(source=>source?.id==='security');
  const securityChecks = brief.checks.filter(check=>String(check?.id || '').startsWith('security-'));
  if (!security || security.status!=='ok' || !fresh(security.checkedAt,now) || !securityChecks.length ||
      securityChecks.some(check=>!['observed','watch'].includes(check.level))) return 'security';
  return 'pass';
}

/** A lease avoids duplicate work; INSERT OR IGNORE also prevents replacement after lease expiry. */
export async function saveDailySnapshot(store, key, snapshot, owner) {
  const write = await store.run(
    'INSERT OR IGNORE INTO system_state(key,value_json,updated_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>?)',
    key, canonicalJson(snapshot), new Date().toISOString(), key, owner, Math.floor(Date.now()/1000),
  );
  if (write.meta.changes === 1) return snapshot;
  return store.getState(key);
}

export function dailyScreeningSummary(screening) {
  if (!screening || !['ranked','examined','lastRank','unexamined','limit'].every(key =>
    Number.isSafeInteger(screening[key]) && screening[key] >= 0)) return null;
  const { ranked, examined, lastRank, unexamined, limit }=screening;
  return `Exact-pool candidates checked: ${examined} of ${ranked} ranked in the sample (up to ${limit} per run).` +
    (lastRank ? ` Reached rank #${lastRank}.` : '') +
    (unexamined ? ` ${unexamined} were not investigated before the scan stopped.` : '') +
    ' This is a sampled list, not every Solana pool.';
}

export const dailyMarketKey = day => 'daily-market-brief:v1:' + day;
export function dailyMarketBrief(feeds, now, normalize = overviewTarget) {
  const current=feeds.filter(feed=>feed?.network==='solana'&&fresh(feed.checkedAt,now)&&
    Array.isArray(feed.tokens)&&feed.sources?.some(source=>source.status==='ok'));
  if(!current.length)return null;
  const pools=new Map(), conflicted=new Set(), assets=new Map();
  for(const feed of current)for(const row of feed.tokens){
    if(!eligibleToken(row,'solana',normalize)||!fresh(row.checkedAt,now)||conflicted.has(row.pool))continue;
    const prev=pools.get(row.pool);
    if(prev&&prev.mint!==row.mint){pools.delete(row.pool);conflicted.add(row.pool);continue;}
    if(!prev||row.checkedAt>prev.checkedAt)pools.set(row.pool,row);
  }
  for(const row of pools.values()){
    const change=row.change?.h24,volume=row.volume?.h24,liquidity=row.liquidity;
    if(![row.createdAt,change,volume,liquidity].every(Number.isFinite)||row.createdAt<=0||
      row.checkedAt-row.createdAt<86_400||liquidity<10_000||volume<15_000)continue;
    const prev=assets.get(row.mint);
    if(!prev||liquidity>prev.liquidity||liquidity===prev.liquidity&&row.checkedAt>prev.checkedAt)
      assets.set(row.mint,{network:'solana',mint:row.mint,pool:row.pool,
        symbol:typeof row.symbol==='string'?row.symbol.slice(0,24):null,
        name:typeof row.name==='string'?row.name.slice(0,80):null,
        liquidity,change,volume,checkedAt:row.checkedAt});
  }
  const rows=[...assets.values()], ordered=[...rows].sort((a,b)=>b.change-a.change);
  const mid=Math.floor(ordered.length/2);
  const median=ordered.length?(ordered.length%2?ordered[mid].change:(ordered[mid-1].change+ordered[mid].change)/2):null;
  const poolRows=[...pools.values()];
  const holderTargets=[...new Set(poolRows.filter(r=>Number.isFinite(r.volume?.h24)).sort((a,b)=>b.volume.h24-a.volume.h24||a.mint.localeCompare(b.mint)).map(r=>r.mint))].slice(0,16);
  return {launches:launchConditions(poolRows,now),holderTargets,checkedAt:Math.max(...current.map(feed=>feed.checkedAt)),sampledPools:pools.size,tracked:rows.length,
    up:rows.filter(r=>r.change>0).length,down:rows.filter(r=>r.change<0).length,flat:rows.filter(r=>r.change===0).length,median,
    gainers:ordered.filter(r=>r.change>0).slice(0,5),
    losers:ordered.filter(r=>r.change<0).slice(-5).reverse(),
    active:[...rows].sort((a,b)=>b.volume-a.volume).slice(0,5),
    sources:[...new Map(current.flatMap(f=>f.sources).filter(s=>typeof s.label==='string')
      .map(s=>[s.label,{label:s.label,status:s.status}])).values()],
    partial:current.some(f=>f.partial)};
}
