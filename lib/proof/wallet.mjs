import {decode58} from './core.mjs';
export const TOKEN_PROGRAMS=['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const keyText=key=>typeof key?.pubkey?.toBase58==='function'?key.pubkey.toBase58():'';
/** A wallet may sign this only when it is one SPL Revoke for that token account. */
export function connectedRevoke(tx, owner, tokenAccount){
 const instruction=tx?.instructions?.[0];
 const keys=instruction?.keys||[];
 const data=instruction?.data;
 const program=typeof instruction?.programId?.toBase58==='function'?instruction.programId.toBase58():'';
 const feePayer=typeof tx?.feePayer?.toBase58==='function'?tx.feePayer.toBase58():'';
 return tx?.instructions?.length===1
  && data?.length===1 && data[0]===5
  && keys.length===2
  && keyText(keys[0])===tokenAccount && keys[0].isSigner!==true
  && keyText(keys[1])===owner && keys[1].isSigner===true
  && feePayer===owner
  && TOKEN_PROGRAMS.includes(program);
}
export function walletAddress(value){if(typeof value!=='string'||decode58(value).length!==32)throw new Error('Enter a valid Solana wallet public address.');return value;}
export async function verifyWalletSignature(wallet,message,signature){try{const key=await crypto.subtle.importKey('raw',decode58(wallet),{name:'Ed25519'},false,['verify']);return await crypto.subtle.verify('Ed25519',key,new Uint8Array(signature),new TextEncoder().encode(message));}catch{return false;}}
/** @param {any} options */
export function accessPolicy({usd=null,share=0,runway=null}={}){const intervalHours=runway>=6?0.25:runway>=3?1:runway>=1?6:24;const holder=Number.isFinite(usd)&&usd>=5;const daily=holder?(share>=0.1?300:share>=0.01?100:share>=0.001?30:10):1;return{holder,daily,intervalHours,tier:holder?(daily===300?'Signal':daily===100?'Analyst':daily===30?'Researcher':'Holder'):'Community',usd,share,runway,priceVerified:usd!==null};}
const keyOf=k=>typeof k==='string'?k:k?.pubkey;
export function extractWalletActivity(wallet,transactions,providedTransfers=[]){
 const transfers=[...providedTransfers],cosigners=new Map();let failed=0;
 for(const entry of transactions){const {tx,signature}=entry;if(!tx||tx.meta?.err){failed++;continue;}const keys=tx.transaction?.message?.accountKeys||[];const time=tx.blockTime?new Date(tx.blockTime*1000).toISOString():null;
 const signed=keys.filter(k=>typeof k!=='string'&&k.signer).map(keyOf);if(signed.includes(wallet))for(const s of signed.filter(s=>s!==wallet)){const set=cosigners.get(s)||new Set();set.add(signature);cosigners.set(s,set);}
 const instructions=[...(tx.transaction?.message?.instructions||[]),...(tx.meta?.innerInstructions||[]).flatMap(x=>x.instructions||[])];
 const accounts=new Map();for(const b of [...(tx.meta?.preTokenBalances||[]),...(tx.meta?.postTokenBalances||[])])accounts.set(keyOf(keys[b.accountIndex]),b);
 for(const [i,ix]of instructions.entries()){const p=ix.parsed,info=p?.info;if(!info||!['transfer','transferChecked','transferWithSeed'].includes(p.type))continue;let source=info.source,destination=info.destination,asset='SOL',amount=0;
 if(ix.program==='system'){amount=Number(info.lamports)/1e9;}else if(ix.program==='spl-token'||ix.program==='spl-token-2022'){const a=accounts.get(source),b=accounts.get(destination);asset=info.mint||a?.mint||b?.mint;if(!asset)continue;const decimals=info.tokenAmount?.decimals??a?.uiTokenAmount?.decimals??b?.uiTokenAmount?.decimals;if(decimals==null)continue;amount=Number(info.tokenAmount?.amount??info.amount)/10**decimals;source=a?.owner||source;destination=b?.owner||destination;}else continue;
 if((source!==wallet&&destination!==wallet)||source===destination||!Number.isFinite(amount)||amount<=0)continue;
 transfers.push({id:`${signature}:${i}`,source,destination,asset,amount,direction:source===wallet?'out':'in',counterparty:source===wallet?destination:source,signature,time,slot:tx.slot});
 }}
 const map=new Map();for(const t of transfers){const id=`${t.counterparty}:${t.asset}`;const e=map.get(id)||{wallet:t.counterparty,asset:t.asset,incoming:0,outgoing:0,signatures:new Set(),firstSeen:t.time,lastSeen:t.time};e[t.direction==='in'?'incoming':'outgoing']+=t.amount;e.signatures.add(t.signature);if(t.time&&(!e.firstSeen||t.time<e.firstSeen))e.firstSeen=t.time;if(t.time&&(!e.lastSeen||t.time>e.lastSeen))e.lastSeen=t.time;map.set(id,e);}
 const flows=[...map.values()].map(e=>({...e,count:e.signatures.size,signatures:[...e.signatures]})).sort((a,b)=>b.count-a.count);
 const relations=new Map();for(const f of flows){const r=relations.get(f.wallet)||{wallet:f.wallet,signatures:new Set(),assets:new Set(),incoming:false,outgoing:false};f.signatures.forEach(s=>r.signatures.add(s));r.assets.add(f.asset);r.incoming ||= f.incoming>0;r.outgoing ||= f.outgoing>0;relations.set(f.wallet,r);}
 const associations=[...relations.values()].filter(r=>r.signatures.size>=3).map(r=>({wallet:r.wallet,kind:'Repeated counterparty',confidence:'Observed',count:r.signatures.size,signatures:[...r.signatures],detail:`${r.signatures.size} distinct transactions; ${r.incoming&&r.outgoing?'bidirectional':'one-way'} transfers. Economic relationship only; common control unknown.`}));
 for(const [address,signatures]of cosigners)if(signatures.size>=2)associations.push({wallet:address,kind:'Repeated co-signing',confidence:'Observed',count:signatures.size,signatures:[...signatures],detail:'Both addresses signed these transactions. Automated services and multisig arrangements can explain this pattern.'});
 return{transfers,flows,associations,failed,bundleStatus:'Unverified — no block-engine bundle receipt is attached. Shared slots or repeated transfers do not establish a bundle.'};
}
/** @returns {any} */
export function screenMint(info,market){const flags=[];if(info?.mintAuthority)flags.push('Mint authority active');if(info?.freezeAuthority)flags.push('Freeze authority active');if(market?.liquidity?.usd!=null&&market.liquidity.usd<10000)flags.push('Indexed liquidity below $10k');const level=flags.some(f=>f.includes('authority'))?'high':flags.length?'watch':'unknown';return{level,label:level==='high'?'Elevated':level==='watch'?'Watch':'Unresolved',flags,coverage:info?'Mint state observed; trading history incomplete':'Mint state unavailable',knownWallets:[],topTraders:[],groups:[],note:'No safety clearance. Trader and group fields require sourced indexed records.'};}
export function assessBundleReceipt(id,receipt,signatures){const transactions=Array.isArray(receipt?.transactions)?receipt.transactions:[];const matched=transactions.filter(s=>signatures.includes(s));const status=receipt?.confirmation_status||receipt?.confirmationStatus;const error=receipt?.err;const success=error===null||(error&&Object.keys(error).length===1&&Object.hasOwn(error,'Ok')&&error.Ok===null);const verified=receipt?.bundle_id===id&&status==='finalized'&&success&&matched.length>0;return{bundleId:id,status:verified?'Verified bundle receipt':receipt?'Unverified receipt':'Not found in recent Jito history',verified,matched,transactions,slot:receipt?.slot??null,confirmation:status??null,limitation:'Receipt confirms membership of matched transaction signatures only. It does not prove common control, coordinated dumping or malicious intent. A missing receipt does not rule out a bundle.'};}
