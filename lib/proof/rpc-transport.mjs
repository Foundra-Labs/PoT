const publicMainnet = 'https://api.mainnet-beta.solana.com';
const legacyMainnet = 'https://api.mainnet.solana.com';
const standardReads = new Set(['getSignaturesForAddress', 'getTransaction', 'getAccountInfo', 'getTokenAccountsByOwner', 'getBalance', 'getMultipleAccounts', 'getTokenLargestAccounts']);

// Only standard, read-only mainnet requests can use a public fallback.
// Each destination gets a fresh request body, without the primary endpoint's credentials.
export function mainnetReadEndpoints(method, primary) {
  if (primary === publicMainnet) return [primary];
  if (primary === legacyMainnet) {
    const existing = ['https://solana.api.onfinality.io/public', 'https://solana-rpc.publicnode.com', legacyMainnet];
    return standardReads.has(method) ? [publicMainnet, ...existing] : existing;
  }
  return standardReads.has(method) ? [primary, publicMainnet] : [primary];
}

// getSignaturesForAddress returns signatures only, so it has no version field.
// Version 1 keeps legacy transactions, v0 lookup-table transactions, and the
// receipts some providers reject when the maximum is left at 0.
const versionedReads=new Set(['getTransaction','getParsedTransaction','getBlock','getTransactionsForAddress']);
export function transactionReadParams(method,params){if(!versionedReads.has(method)||!Array.isArray(params))return params;const config=typeof params[1]==='string'?{encoding:params[1]}:{...(params[1]||{})};return[params[0],{...config,maxSupportedTransactionVersion:1},...params.slice(2)];}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
/**
 * @param {string} method
 * @param {unknown[]} params
 * @param {any} options
 */
export async function readRpc(method,params,{endpoints,fetcher=fetch,sleep=pause,maxAttempts=endpoints.length===1?3:1,signal,timeoutMs=8000}={}){
 let last='UNAVAILABLE';const readParams=transactionReadParams(method,params);
 for(const endpoint of (method.startsWith('get')?endpoints:endpoints.slice(0,1))){for(let attempt=0;attempt<maxAttempts;attempt++){
  if(signal?.aborted){last='ABORTED';break;}
  let retry=false;
  // Workers supports manual redirects. The non-OK status check below rejects 3xx without forwarding credentials.
  const timeout=AbortSignal.timeout(timeoutMs),requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
  try{const r=await fetcher(endpoint,{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:method,method,params:readParams}),redirect:'manual',signal:requestSignal});
   if(!r.ok){last=`HTTP_${r.status}`;retry=[429,500,502,503,504].includes(r.status);}else{let d;try{d=await r.json();}catch{last='INVALID_JSON';retry=true;}
    if(d){if(d.error){last=Number.isInteger(d.error.code)?`RPC_${d.error.code}`:'RPC_ERROR';retry=[-32004,-32005,-32007,-32009].includes(d.error.code);}else if(method==='getTransaction'&&d.result===null){last='NOT_AVAILABLE';retry=true;}else if(Object.hasOwn(d,'result'))return d.result;else{last='INVALID_RESPONSE';retry=true;}}
   }
  }catch{last=signal?.aborted?'ABORTED':'NETWORK_OR_TIMEOUT';retry=!signal?.aborted;}
  if(signal?.aborted){last='ABORTED';break;}
  if(!method.startsWith('get')||!retry||attempt===maxAttempts-1)break;
  await sleep(400*2**attempt);
 }if(signal?.aborted)break;}
 const error=new Error(`Onchain read ${method} failed (${last}).`);error.code=last;throw error;
}
