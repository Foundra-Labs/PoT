import { directory } from './identity-live';
import { traderStyles } from './trader-styles.mjs';
import { getStore } from './runtime';
import { fetchPublicMarket } from './gecko-transport.mjs';

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const prefix = 'https://api.geckoterminal.com/api/v2/networks/solana/';
const cacheKey = 'styles:discovery:v1';
async function rows(path: string) {
  const res = await fetchPublicMarket(prefix + path, {signal: AbortSignal.timeout(5000), headers: {accept:'application/json'}});
  if (!res.ok) throw Error('Market feed unavailable');
  const body = await res.json() as any;
  if (!Array.isArray(body.data)) throw Error('Incomplete market data');
  return body.data;
}
async function discover() {
  const pools = (await rows('trending_pools')).map((row:any) => row.attributes?.address).filter((p:any) => address.test(p)).slice(0,5);
  if (!pools.length) throw Error('Trending pools unavailable');
  const [labels, samples] = await Promise.all([directory(), Promise.allSettled(pools.map((pool:string) => rows('pools/'+pool+'/trades')))]);
  const ok = samples.flatMap(sample => sample.status === 'fulfilled' ? [sample.value] : []);
  if (!ok.length) throw Error('Trade feed unavailable');
  const grouped = new Map<string, {events:any[]; usd:number}>();
  const seen = new Set<string>(), now = Date.now();
  for (const batch of ok) for (const row of batch) {
    const t = row.attributes;
    if (!t || !row.id || seen.has(row.id) || !address.test(t.tx_from_address) || !['buy','sell'].includes(t.kind)) continue;
    const at = Date.parse(t.block_timestamp), buy = t.kind === 'buy';
    const mint = buy ? t.to_token_address : t.from_token_address;
    const amount = Number(buy ? t.to_token_amount : t.from_token_amount), usd = Number(t.volume_in_usd);
    if (!address.test(mint) || !Number.isFinite(at) || at > now || at < now-86400000 || !(amount>0) || !(usd>0) || !Number.isFinite(usd)) continue;
    seen.add(row.id);
    const g = grouped.get(t.tx_from_address) ?? {events:[],usd:0};
    g.usd += usd;
    const quoteMint = buy ? t.from_token_address : t.to_token_address;
    const asset = quoteMint === 'So11111111111111111111111111111111111111112' ? 'SOL' :
      quoteMint === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' ? 'USDC' : null;
    g.events.push({mint,amount,side:t.kind,wallet:t.tx_from_address,signature:t.tx_hash,time:t.block_timestamp,status:'observed',
      quote: asset ? {asset,amount:Number(buy?t.from_token_amount:t.to_token_amount),direction:buy?'spent':'received'} : null});
    grouped.set(t.tx_from_address,g);
  }
  const identities = Object.fromEntries(labels.records.map(r=>[r.address,r]));
  const ranked = [...grouped].sort((a,b)=>b[1].usd-a[1].usd);
  const selected = new Map([...ranked.slice(0,24),...ranked.filter(([wallet])=>identities[wallet]&&!identities[wallet].requiresConfirmation).slice(0,12)]);
  const checkedAt = new Date(now).toISOString();
  const reports:any[] = [];
  for (const [wallet,g] of selected) {
    reports.push({kind:'wallet',address:wallet,events:g.events,generatedAt:checkedAt,identities:{[wallet]:identities[wallet]}});
  }
  const stored = await getStore().all("SELECT value_json FROM system_state WHERE key >= 'terminal-case:' AND key < 'terminal-case;' AND json_extract(value_json,'$.kind')='wallet' ORDER BY updated_at DESC LIMIT 60");
  for (const row of stored) {const report=JSON.parse(row.value_json); if(selected.has(report.address)) reports.push(report);}
  const profiles=traderStyles(reports,now).map(p=>({...p,volume:grouped.get(p.address)!.usd}));
  return {profiles,checkedAt,pools:ok.length,requested:pools.length,trades:seen.size,stale:false};
}
export async function liveTraderStyles() {
  const store=getStore(), prior=await store.getState(cacheKey);
  if (prior && Date.now()-Date.parse(prior.checkedAt)<180000) return prior;
  const owner=crypto.randomUUID();
  if (!await store.acquire(cacheKey,owner,40)) {
    if(prior) return {...prior,stale:true};
    throw Error('Discovery is running. Refresh in a moment.');
  }
  try {const fresh=await discover(); await store.putState(cacheKey,fresh); return fresh;}
  catch(error){if(prior)return {...prior,stale:true};throw error;}
  finally{await store.release(cacheKey,owner);}
}
