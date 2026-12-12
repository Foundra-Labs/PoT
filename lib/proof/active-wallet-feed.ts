import {configuredRpc} from '@/lib/proof/rpc-config';
import {readRpc} from '@/lib/proof/rpc-transport.mjs';
import {BUYER_WINDOW_SECONDS, collectSample} from '@/lib/proof/active-wallets.mjs';
import {getStore} from '@/lib/proof/runtime';

export const BUYER_SAMPLE_TTL_MS = 5 * 60 * 1000;
export type BuyerWindow = keyof typeof BUYER_WINDOW_SECONDS;
export const buyerSampleKey = (window: BuyerWindow = 'm5') => 'active-wallets:v2:' + window;
const recentSampleKey = (stamp: number) => 'buyer-sample:v2:' + (Math.floor(stamp / 30_000) % 20);

export async function savedBuyerSample(stamp: number): Promise<ActivitySample | null> {
  if (!Number.isSafeInteger(stamp) || stamp <= 0) return null;
  const store = getStore();
  for (const window of Object.keys(BUYER_WINDOW_SECONDS) as BuyerWindow[]) {
    const latest: ActivitySample | null = await store.getState(buyerSampleKey(window));
    if (latest?.checkedAt === stamp) return latest;
  }
  const sample: ActivitySample | null = await store.getState(recentSampleKey(stamp));
  return sample?.checkedAt === stamp ? sample : null;
}
async function namesFor(mints:string[]){
  const names:Record<string,string>={}, symbols:Record<string,string>={};
  await Promise.all(Array.from({length:Math.ceil(mints.length/30)},async(_,i)=>{
    const ids=mints.slice(i*30,i*30+30);
    try{
      const r=await fetch('https://api.dexscreener.com/tokens/v1/solana/'+ids.join(','),{signal:AbortSignal.timeout(3500)});
      if(!r.ok)return;
      const pairs=await r.json() as {baseToken:{address:string;symbol:string;name?:string};quoteToken:{address:string;symbol:string;name?:string}}[];
      for(const pair of pairs)for(const t of [pair.baseToken,pair.quoteToken]){
        if (!t || !ids.includes(t.address)) continue;
        if (typeof t.symbol === 'string' && t.symbol) symbols[t.address] = t.symbol.slice(0,22);
        if (typeof t.name === 'string' && t.name) names[t.address] = t.name.slice(0,80);
      }
    }catch{/* Mints remain usable without market metadata. */}
  }));
  return {names,symbols};
}
export type ActivitySample = {
  blocks: {slot:number;time:number}[]; requested:number; unreadable?:number; transactionsExamined?:number; signaturesExamined?:number;
  checkedAt:number; symbols: Record<string,string>; names?: Record<string,string>;
  trades: {wallet:string;mint:string;side:string;signature:string;slot:number;index:number|null;time:string|null;quote?:{asset:string;amount:number;direction:string}|null}[];
  plan?: {tip:number;stride:number;window:number;slots:number[]};
};
const local = new Map<BuyerWindow, ActivitySample>();
const fresh = (sample: ActivitySample | undefined | null) =>
  Boolean(sample?.blocks.length && Date.now()-sample.checkedAt < BUYER_SAMPLE_TTL_MS);
function buyerWindow(value: unknown): BuyerWindow {
  return value === 'h1' || value === 'h24' ? value : 'm5';
}

export async function readActiveWalletSample(options: {waitForFresh?:boolean; window?: BuyerWindow} = {}) {
  const {waitForFresh = false} = options;
  const window = buyerWindow(options.window);
  const key = buyerSampleKey(window);
  const owner=crypto.randomUUID();
  let store:ReturnType<typeof getStore>|undefined;
  let cached=local.get(window);
  try{store=getStore();cached=(await store.getState(key))||local.get(window);}catch{store=undefined;}
  if (cached && fresh(cached)) return cached;
  let acquired = false;
  try {
    if (store) {
      acquired = await store.acquire(key, owner, 48);
      if (!acquired) {
        if (cached && !waitForFresh) return cached;
        // Another worker owns the refresh. Wait for its result on a cold request.
        for (const delay of [300, 600, 1200, 2000, 3000, 3500, 4000]) {
          await new Promise(resolve=>setTimeout(resolve,delay));
          const updated: ActivitySample | null = await store.getState(key);
          if (updated && fresh(updated)) return updated;
        }
        if (cached) return cached;
        throw Error('Finalized sample still updating');
      }
      // The sample may have been committed while this request acquired its lease.
      const updated: ActivitySample | null = await store.getState(key);
      if (updated && fresh(updated)) return updated;
    }
    const primary=await configuredRpc().catch(()=>null);
    const endpoints=[...new Set([primary,'https://solana-rpc.publicnode.com','https://api.mainnet-beta.solana.com'].filter(Boolean))];
    const deadline=AbortSignal.timeout(35000);
    const sample=await collectSample((method:string,params:unknown[])=>readRpc(method,params,{endpoints,signal:deadline,timeoutMs:4000,maxAttempts:1}), BUYER_WINDOW_SECONDS[window]);
    const mints=[...new Set<string>(sample.trades.map(t=>t.mint))];
    const symbols:Record<string,string>={}, names:Record<string,string>={};
    for(let i=0;i<mints.length && !deadline.aborted;i+=100){
      const batch=mints.slice(i,i+100);
      try{
        const accounts=await readRpc('getMultipleAccounts',[batch,{encoding:'jsonParsed',commitment:'finalized'}],{endpoints,signal:deadline,timeoutMs:3000,maxAttempts:1});
        accounts?.value?.forEach((a:{data?:{parsed?:{info?:{extensions?:{extension:string;state?:{symbol:string;name?:string}}[]}}}}|null,n:number)=>{
          const metadata=a?.data?.parsed?.info?.extensions?.find(e=>e.extension==='tokenMetadata')?.state;
          if(metadata?.symbol)symbols[batch[n]]=metadata.symbol.slice(0,22);
          if(metadata?.name)names[batch[n]]=metadata.name.slice(0,80);
        });
      }catch{/* Market lookup can still resolve symbols. */}
    }
    const fetched = await namesFor(mints.filter(m=>!symbols[m]||!names[m]));
    const data={...sample,symbols:{...fetched.symbols,...symbols},names:{...fetched.names,...names},checkedAt:Date.now()};
    local.set(window, data);
    if (store) {
      // Do not let a slow worker replace a sample after losing the refresh lease.
      const at = new Date(data.checkedAt).toISOString();
      const body = JSON.stringify(data);
      const write = await store.run(`INSERT INTO system_state(key,value_json,updated_at)
        SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM leases WHERE name=? AND owner=? AND expires>unixepoch())
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
        key,body,at,key,owner).catch(()=>null);
      if (write?.meta.changes===1) await store.putState(recentSampleKey(data.checkedAt),data).catch(()=>{});
    }
    return data as ActivitySample;
  } catch (cause) {
    if (cached) return cached;
    throw Error('Finalized blocks unavailable', {cause});
  } finally {
    if (store && acquired) await store.release(key, owner).catch(()=>{});
  }
}
