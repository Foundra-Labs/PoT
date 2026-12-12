import {decode58} from './core.mjs';
const supported=new Set(['solana','bsc','robinhood']);
const base58=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const tokenPrograms=new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
const evm=/^0x[0-9a-f]{40}$/i, evmPool=/^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const validSolana=value=>{try{return base58.test(value)&&decode58(value).length===32;}catch{return false;}};
export function compareSolanaMint(mint,input){
  const address=typeof input==='string'?input.trim():'';
  if(!address)return 'empty';
  if(!validSolana(address)||!validSolana(mint))return 'invalid';
  return address===mint?'match':'different';
}
export function overviewTarget(network,mint,pool){
  if(!supported.has(network)||typeof mint!=='string'||typeof pool!=='string')return null;
  if(network==='solana')return validSolana(mint)&&validSolana(pool)&&mint!==pool?{network,mint,pool}:null;
  return evm.test(mint)&&evmPool.test(pool)&&mint.toLowerCase()!==pool.toLowerCase()?{network,mint:mint.toLowerCase(),pool:pool.toLowerCase()}:null;
}
export function overviewTargetFromSearch(search){
  const query=new URLSearchParams(search);
  return overviewTarget(query.get('network'),query.get('mint'),query.get('pool'));
}
export function moverWindow(value){
  return value==='m5'||value==='h1'||value==='h24'?value:undefined;
}
/** @param {any} target @param {unknown} [scanId] @param {string} [window] */
export function tokenOverviewHref({network,mint,pool},scanId,window){
  const target=overviewTarget(network,mint,pool);if(!target)return null;
  const params=new URLSearchParams({view:'overview',...target});
  if(typeof scanId==='string'&&/^[0-9a-f-]{36}$/.test(scanId))params.set('scan',scanId);
  if(moverWindow(window))params.set('window',window);
  return '/?'+params;
}
// Open X explicitly at the reader's request; mint and ticker searches stay separate.
export function tokenXLinks(mint,symbol){
  if(typeof mint!=='string'||!validSolana(mint))return null;
  const ticker=typeof symbol==='string'?symbol.trim().replace(/^\$/,''):'';
  const cashtag=/^[A-Za-z][A-Za-z0-9]{0,14}$/.test(ticker)?'$'+ticker.toUpperCase():null;
  const link=q=>'https://x.com/search?'+new URLSearchParams({q,src:'typed_query',f:'live'});
  return {mint:link('"'+mint+'"'),cashtag:cashtag?link(cashtag):null,label:cashtag};
}
// Verify a current balance for the exact finalized token accounts. No inference from trades or labels alone.
export function verifiedTokenBalance(result,mint,wallet){
  if(!Array.isArray(result?.value)||result.value.length>200)throw Error('Missing token account snapshot.');
  let sum=0n,decimals=null;
  const seen=new Set();
  for(const account of result.value){
    const addr=account?.pubkey,parsed=account?.account?.data?.parsed,info=parsed?.info,token=info?.tokenAmount;
    if(typeof addr!=='string'||seen.has(addr)||!tokenPrograms.has(account?.account?.owner)||parsed?.type!=='account'||info?.mint!==mint||info?.owner!==wallet||
        !['initialized','frozen'].includes(info?.state)||typeof token?.amount!=='string'||!/^\d{1,20}$/.test(token.amount)||
        !Number.isInteger(token.decimals)||token.decimals<0||token.decimals>18||(decimals!==null&&token.decimals!==decimals))
      throw Error('Token account identity or amount did not match.');
    const raw=BigInt(token.amount);if(raw>18446744073709551615n)throw Error('Invalid raw token balance.');
    seen.add(addr);decimals=token.decimals;sum+=raw;
  }
  if(sum===0n)return null;
  if(!decimals)return sum.toString();
  const value=sum.toString().padStart(decimals+1,'0'),fraction=value.slice(-decimals).replace(/0+$/,'');
  return value.slice(0,-decimals)+(fraction?'.'+fraction:'');
}
