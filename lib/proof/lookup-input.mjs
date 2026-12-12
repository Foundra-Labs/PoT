import {identityQuery} from './identity.mjs';
const mintOk=value=>identityQuery(value)?.type==='address';
const invalid=/** @type {const} */ ({type:'unsupported'});
/** @returns {{type:'unsupported',value?:undefined}|{type:'pool'|'mint'|'account'|'profile',value:string}|null} */
export function lookupLink(input){
  if(typeof input!=='string'||!/^https?:\/\//i.test(input))return null;
  if(input.length>2048)return invalid;
  let url;try{url=new URL(input);}catch{return invalid;}
  if(url.protocol!=='https:'||url.username||url.password||url.port)return invalid;
  const host=url.hostname.replace(/^www\./,''),parts=url.pathname.split('/').filter(Boolean);
  if(['x.com','twitter.com'].includes(host)){
    const parsed=identityQuery(url.origin+url.pathname);
    return parsed?.type==='handle'?{type:'profile',value:'@'+parsed.value}:invalid;
  }
  if(['solscan.io','explorer.solana.com'].includes(host)&&url.searchParams.getAll('cluster').some(c=>c!=='mainnet-beta'&&c!=='mainnet'))return invalid;
  const id=parts.at(-1);if(!id||!mintOk(id))return invalid;
  if(host==='pump.fun'&&((parts.length===2&&parts[0]==='coin')||parts.length===1))return {type:'mint',value:id};
  if(parts.length===2){
    if(host==='solscan.io'&&parts[0]==='token')return {type:'mint',value:id};
    if((host==='solscan.io'&&parts[0]==='account')||(host==='explorer.solana.com'&&parts[0]==='address'))return {type:'account',value:id};
    if(host==='dexscreener.com'&&parts[0]==='solana')return {type:'pool',value:id};
  }
  if(host==='geckoterminal.com'&&parts.length===3&&parts[0]==='solana'&&parts[1]==='pools')return {type:'pool',value:id};
  return invalid;
}
export function poolLookupInput(search){
  const params=new URLSearchParams(search),pool=params.get('pair');
  return params.get('view')==='terminal'&&pool&&mintOk(pool)?'https://dexscreener.com/solana/'+pool:null;
}
