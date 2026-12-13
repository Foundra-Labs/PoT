import { bundleMintChange, finalizedBundle } from './token-bundle.mjs';
import { rpcRequest } from './live';
import { directory } from './identity-live';
import { currentKolCohort } from './scanner-intel';
import { rpc } from './wallet-live';
import { verifiedTokenBalance } from './token-overview.mjs';
import { readTokenAccounts } from './token-account-read.mjs';
import type { SetupNetwork } from './newly-bonded';
type Holders={holders:{wallet:string;name:string;amount:string}[];checked:number;attempted:number;checkedAt:number;
  status:'complete'|'partial'|'unavailable'|'unsupported'};
const limit=8, ttl=60_000, maxOpen=4;
const pending=new Map<string,Promise<Holders>>();
const cache=new Map<string,{through:number;report:Holders}>();
const empty=(status:Holders['status']):Holders=>({holders:[],checked:0,attempted:0,checkedAt:Math.floor(Date.now()/1000),status});
export async function tokenKolHolders(network:SetupNetwork,mint:string):Promise<Holders>{
  if(network!=='solana')return empty('unsupported');
  const saved=cache.get(mint);if(saved&&Date.now()<saved.through)return saved.report;
  const active=pending.get(mint);if(active)return active;
  if(pending.size>=maxOpen)return empty('unavailable');
  const task=(async():Promise<Holders>=>{
    try {
      const cohort=currentKolCohort(await directory()).slice(0,limit);
      if(!cohort.length)return empty('unavailable');
      const batch=await Promise.allSettled(cohort.map(async row=>({
        wallet:row.address,name:row.name,amount:verifiedTokenBalance(await readTokenAccounts(rpc,'getTokenAccountsByOwner',
          [row.address,{mint},{encoding:'jsonParsed',commitment:'finalized'}],{timeoutMs:4500}),mint,row.address)
      })));
      const checked=batch.filter(item=>item.status==='fulfilled').length;
      const holders=batch.flatMap(item=>item.status==='fulfilled'&&item.value.amount!==null?[{...item.value,amount:item.value.amount}]:[]);
      const report:Holders={holders,checked,attempted:cohort.length,checkedAt:Math.floor(Date.now()/1000),
        status:checked===0?'unavailable':checked===cohort.length?'complete':'partial'};
      if(cache.size>=80)cache.clear();cache.set(mint,{through:Date.now()+ttl,report});return report;
    } catch {return empty('unavailable');}
  })().finally(()=>pending.delete(mint));
  pending.set(mint,task);return task;
}

export async function tokenBundleReceipt(network:SetupNetwork,mint:string,bundleId:string,signal:AbortSignal){
  const checkedAt=Math.floor(Date.now()/1000);
  const base={mint,bundleId,checkedAt,slot:null as number|null,checked:0,total:0,matches:[] as string[]};
  if(network!=='solana')return {...base,status:'unsupported'};
  try{
    const result=await rpcRequest('getBundleStatuses',[[bundleId]],
      'https://mainnet.block-engine.jito.wtf/api/v1/getBundleStatuses',{signal,timeoutMs:4500});
    if(result===null||result?.value===null)return {...base,status:'not-found'};
    if(!Array.isArray(result?.value))return {...base,status:'unavailable'};
    if(!result.value.length)return {...base,status:'not-found'};
    const receipt=finalizedBundle(result.value.find((item:any)=>item?.bundle_id===bundleId),bundleId);
    if(!receipt)return {...base,status:'unverified'};
    const proofs=await Promise.allSettled(receipt.transactions.map(async (signature:string)=>
      bundleMintChange(await rpc('getTransaction',[signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}],
        {signal,timeoutMs:4500}),signature,receipt.slot,mint)));
    const matches=receipt.transactions.filter((_:string,i:number)=>proofs[i].status==='fulfilled'&&proofs[i].value===true);
    const checked=proofs.filter(row=>row.status==='fulfilled'&&row.value!==null).length;
    return {...base,slot:receipt.slot,checked,total:receipt.transactions.length,matches,
      status:matches.length?'verified':checked===receipt.transactions.length?'no-match':'unverified'};
  }catch{return {...base,status:'unavailable'};}
}
