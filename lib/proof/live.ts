import {readRpc, mainnetReadEndpoints} from './rpc-transport.mjs';
import {configuredRpc} from './rpc-config';
import { parseInput, inspectTransaction } from './core.mjs';
import type { Report, Receipt } from './types';
import { tokenIconUrl } from './token-metadata';
import { readTokenAccounts } from './token-account-read.mjs';

const RPC = 'https://api.mainnet.solana.com';
async function fetchJson(url:string,init:RequestInit={}) {
 const response=await fetch(url,{...init,signal:AbortSignal.timeout(8000),headers:{accept:'application/json',...init.headers}});
 if(!response.ok) throw new Error(`Upstream returned HTTP ${response.status}.`);
 return response.json() as Promise<any>;
}
export async function rpcRequest(method:string,params:unknown[],endpoint=RPC,options:{signal?:AbortSignal;timeoutMs?:number}={}) {
 if(endpoint===RPC){const configured=await configuredRpc();if(configured)endpoint=configured;}
 const endpoints=mainnetReadEndpoints(method,endpoint);
 return readRpc(method,params,{endpoints,...options});
}
const valueOf=(r:PromiseSettledResult<any>)=>r.status==='fulfilled'?r.value:null;
export async function investigate(input:string,options:{rpcUrl?:string;onTransaction?:(tx:any)=>Promise<void>}={}):Promise<Report> {
 const rpc=(method:string,params:unknown[])=>rpcRequest(method,params,options.rpcUrl);
 const parsed=parseInput(input); let mint=parsed.value; let exact:any=null;
 if(parsed.type==='transaction') {
  const tx=await rpc('getTransaction',[parsed.value,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'finalized'}]);
  if(!tx) throw new Error('Transaction not found at finalized commitment.');
  exact=inspectTransaction(tx,parsed.value);
  if(!exact?.launch) throw new Error('This transaction does not contain a supported successful Pump.fun create instruction.');
  mint=exact.launch.mint;
 }
 const [marketResult,accountResult,signaturesResult,holderResult]=await Promise.allSettled([
  fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${mint}`),
  rpc('getAccountInfo',[mint,{encoding:'jsonParsed',commitment:'finalized'}]),
  rpc('getSignaturesForAddress',[mint,{limit:100,commitment:'finalized'}]),
  readTokenAccounts(rpc,'getTokenLargestAccounts',[mint,{commitment:'finalized'}])
 ]);
 const pairs=valueOf(marketResult); const validPairs=Array.isArray(pairs)?pairs.filter((p:any)=>p.chainId==='solana'&&p.baseToken?.address===mint):[];
 validPairs.sort((a:any,b:any)=>(b.liquidity?.usd||0)-(a.liquidity?.usd||0)); const pair=validPairs[0];
 const account=valueOf(accountResult); const info=account?.value?.data?.parsed?.info;
 const isMint=account?.value?.data?.parsed?.type==='mint';
 if(!pair&&!isMint&&!exact) throw new Error(accountResult.status==='rejected'?'Live RPC is unavailable and no indexed market was found. Try a listed mint later; no attribution was produced.':'No supported Solana token mint or indexed market was found.');
 const signatures:any[]=valueOf(signaturesResult)||[];
 const sample=Array.from(new Map([...signatures.slice(-3),...signatures.slice(0,2)].filter(x=>!x.err).map(x=>[x.signature,x])).values());
 const txResults=await Promise.allSettled(sample.map(async (s:any)=>{
  const tx=await rpc('getTransaction',[s.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'finalized'}]);
  return inspectTransaction(tx,s.signature,mint);
 }));
 const inspected=txResults.map(valueOf).filter(Boolean); if(exact) inspected.unshift(exact);
 for(const tx of inspected)if(options.onTransaction)await options.onTransaction(tx);
 const launch=inspected.find((x:any)=>x.launch)?.launch;
 const launchTx=inspected.find((x:any)=>x.launch);
 const now=new Date().toISOString(); const receipts:Receipt[]=[];
 const actors:Report['actors']=[];
 if(launchTx) {
  for(const [i,signer] of (launchTx.signers as string[]).entries()) {
   const id=`SIGN-${i+1}`;
   receipts.push({id,title:i===0?'Creation transaction fee payer':'Creation transaction signer',status:'observed',summary:`${signer} signed the observed creation transaction.`,detail:'This address is explicitly listed as a signer in a successfully finalized transaction containing a supported Pump.fun creation instruction.',addresses:[signer],signature:launchTx.signature,time:launchTx.time,source:'Solana finalized transaction',sourceUrl:`https://solscan.io/tx/${launchTx.signature}`,limitation:'Signers can include a mint key, services, and sponsored payers. Signing is not proof of a human identity or beneficial ownership.'});
   if(i===0) actors.push({id:'launch',label:'Launch fee payer',address:signer,role:'Signed and paid transaction fee',status:'observed',identity:'Public identity unverified',receiptIds:[id]});
  }
  receipts.push({id:'CREATOR',title:'Declared creator',status:'observed',summary:`${launch.creator} is named in the creation instruction.`,detail:'Decoded from the instruction data after the name, symbol, and metadata URI. This is separate from the transaction signer.',addresses:[launch.creator],signature:launchTx.signature,time:launchTx.time,source:'Pump.fun creation instruction',sourceUrl:`https://solscan.io/tx/${launchTx.signature}`,limitation:'The creator field alone does not establish a signed public identity or common ownership with the fee payer.'});
  actors.push({id:'creator',label:'Declared creator',address:launch.creator,role:'Named in creation instruction',status:'observed',identity:'Public identity unverified',receiptIds:['CREATOR']});
 }
 if(isMint) {
  receipts.push({id:'MINT',title:'Mint account inspected',status:'observed',summary:`Mint authority: ${info.mintAuthority?'present':'revoked'}. Freeze authority: ${info.freezeAuthority?'present':'revoked'}.`,detail:JSON.stringify({supply:info.supply,decimals:info.decimals,mintAuthority:info.mintAuthority,freezeAuthority:info.freezeAuthority},null,2),addresses:[mint],source:'Solana getAccountInfo',sourceUrl:`https://solscan.io/token/${mint}`,limitation:'Authority state is a point-in-time fact. Revoked authorities do not establish safety or rule out manipulation.'});
 }
 let index=1;
 for(const tx of inspected) for(const transfer of tx.transfers.slice(0,3)) {
  if(receipts.some(r=>r.signature===tx.signature&&r.summary.startsWith(transfer.source))) continue;
  receipts.push({id:`FLOW-${index++}`,title:'Observed SOL transfer',status:'observed',summary:`${transfer.source} → ${transfer.destination}: ${transfer.lamports/1e9} SOL`,detail:'An explicit System Program transfer appears in a sampled transaction. Its purpose and beneficial owners have not been classified.',addresses:[transfer.source,transfer.destination],signature:tx.signature,time:tx.time,source:'Solana parsed instruction',sourceUrl:`https://solscan.io/tx/${tx.signature}`,limitation:'A transfer can represent fees, liquidity, account creation, or another payment. It does not prove common control or misconduct.'});
 }
 const largest=valueOf(holderResult)?.value||[]; let owners:any[]=[];
 if(largest.length) {try{owners=(await rpc('getMultipleAccounts',[largest.slice(0,10).map((x:any)=>x.address),{encoding:'jsonParsed',commitment:'finalized'}])).value||[];}catch{/* Do not infer unresolved owners. */}}
 const holders=largest.slice(0,10).map((h:any,i:number)=>({address:h.address,owner:owners[i]?.data?.parsed?.info?.owner,percentage:info?.supply&&Number(info.supply)>0?Number(h.amount)/Number(info.supply)*100:null}));
 const warnings=['Bounded alpha scan: at most 100 recent mint-address signatures and 5 sampled transactions. This is not a complete launch history.','No real-person identity, common-control cluster, coordination allegation, or risk score is inferred from this scan.'];
 if(!launch) warnings.push('Creation was not found in the sampled window. Supply the exact launch transaction signature for supported Pump.fun attribution.');
 if(accountResult.status==='rejected'||signaturesResult.status==='rejected') warnings.push('The public Solana RPC limited or rejected part of this scan. Unavailable facts remain unknown.');
 if(marketResult.status==='rejected') warnings.push('DEX Screener market data is unavailable.');
 const availableCount=receipts.length;
 return {version:'0.1',mode:'live',id:`POT-${mint.slice(0,8)}-${Date.now()}`,address:mint,name:launch?.name||pair?.baseToken?.name||'Solana token',symbol:launch?.symbol||pair?.baseToken?.symbol||'TOKEN',generatedAt:now,launchFound:Boolean(launch),actors,receipts,holders,warnings,scannedSignatures:signatures.length,
  iconUrl:tokenIconUrl(pair?.info?.imageUrl),
  market:pair?{price:Number(pair.priceUsd)||null,liquidity:pair.liquidity?.usd??null,volume24h:pair.volume?.h24??null,url:pair.url,dex:pair.dexId,pairCreatedAt:pair.pairCreatedAt}:undefined,
  coverage:[{label:'Launch roles',available:Boolean(launch),note:launch?'Decoded from a successful creation transaction.':'Not found in bounded scan.'},{label:'Onchain evidence',available:availableCount>0,note:`${receipts.length} evidence records from this scan.`},{label:'Creator-fee attribution',available:false,note:'Fee-payout classification is not implemented in this alpha.'},{label:'Public identity',available:false,note:'No verified identity claim attached.'},{label:'Cross-launch history',available:false,note:'Historical launch index is not connected.'},{label:'Bundle verification',available:false,note:'No block-engine evidence supplied.'}]
 };
}
