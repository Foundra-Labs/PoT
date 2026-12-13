import type {TokenOpeningEvidence} from './token-row-evidence';
import {exactOpeningEvidence,launchTokenEvidence} from './token-row-evidence';
import {getStore} from './runtime';

// Reuse a verified bulk observation where possible, then check the exact mint.
export async function reportOpening(mint:string):Promise<TokenOpeningEvidence|null>{
  try{
    const stored=await getStore().getState('desk-launch-evidence:v1');
    const launch=launchTokenEvidence(stored).tokens[mint]?.launch;
    if(launch&&launch.earlySupplyShare!==null&&launch.earlyBuyers!==null&&launch.earlySourceAsOf){
      return {mint,createdAt:launch.createdAt,buyersFirst10s:launch.earlyBuyers,supplyShareAt10s:launch.earlySupplyShare,
        sourceUrl:launch.sourceUrl,checkedAt:launch.checkedAt,sourceAsOf:launch.earlySourceAsOf};
    }
  }catch{/* The public exact-mint check also works without a cached batch. */}
  try{
    const path='/check/'+mint+'.json';
    const response=await fetch('https://pumpdata.fun'+path,{redirect:'manual',headers:{accept:'application/json'},signal:AbortSignal.timeout(3500)});
    if(!response.ok)return null;
    const data=await response.json();
    return exactOpeningEvidence(mint,{path,checkedAt:Math.floor(Date.now()/1000),data}).opening;
  }catch{return null;}
}
export function reportMarket(pair:any,mint:string){
  if(pair?.chainId!=='solana'||pair.baseToken?.address!==mint||typeof pair.pairAddress!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pair.pairAddress))return null;
  function numeric(value:unknown,signed=false){
    const n=typeof value==='string'&&value.trim()?Number(value):value;
    return typeof n==='number'&&Number.isFinite(n)&&(signed||n>=0)?n:null;
  }
  return {pool:pair.pairAddress,price:numeric(pair.priceUsd),marketCap:numeric(pair.marketCap),liquidity:numeric(pair.liquidity?.usd),
    volume:numeric(pair.volume?.h24),change:numeric(pair.priceChange?.h24,true),at:Date.now()};
}

