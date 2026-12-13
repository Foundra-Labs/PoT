import { PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { TOKEN_PROGRAMS } from './wallet.mjs';
import { closedRelayTransfers } from './relay-transfers.mjs';
import { directTokenTransfers } from './exit-trails.mjs';
import { readActivity } from './terminal.mjs';

export const TRACE_BUYERS = 12;
export const TRACE_ACCOUNT_LIMIT = 50;
export const TRACE_READS_PER_ACCOUNT = 3;
export const TRACE_INDEX_LIMIT = 32;
export const TRACE_WINDOW_SECONDS = 180;
export const TRACE_FOLLOW_SECONDS = 86400;

export function traceAccounts(mint, program, launches, events) {
  if (!TOKEN_PROGRAMS.includes(program)) return [];
  let mintKey, tokenProgram;
  try { mintKey=new PublicKey(mint);tokenProgram=new PublicKey(program); }catch{return []}
  const buys=[...(events||[])].filter(r=>r.mint===mint&&r.side==='buy'&&r.status==='observed'&&Number.isInteger(r.slot)&&Number.isFinite(Date.parse(r.time)))
    .sort((a,b)=>a.slot-b.slot||(a.index??Infinity)-(b.index??Infinity)||a.signature.localeCompare(b.signature));
  const creator=(launches||[]).filter(l=>l.mint===mint&&l.creator&&l.signature&&Number.isInteger(l.slot)&&Number.isFinite(Date.parse(l.time))).sort((a,b)=>a.slot-b.slot)[0];
  const entries=new Map();
  if(creator)entries.set(creator.creator,{wallet:creator.creator,slot:creator.slot,time:creator.time,role:'creator',signature:creator.signature});
  const selected=new Set();
  for(const buy of buys){
    if(selected.has(buy.wallet))continue;
    if(selected.size>=TRACE_BUYERS)break;
    selected.add(buy.wallet);
    if(!entries.has(buy.wallet))entries.set(buy.wallet,{wallet:buy.wallet,slot:buy.slot,time:buy.time,role:'early-sample',signature:buy.signature});
  }
  return [...entries.values()].flatMap(r=>{
    try {return [{...r,account:getAssociatedTokenAddressSync(mintKey,new PublicKey(r.wallet),true,tokenProgram).toBase58()}];}catch{return []}
  });
}

/** Recheck the provider's indexed filter locally; returning data does not prove complete coverage. */
export function indexedSourceRecords(anchor, rows, known, after= -2, until=TRACE_WINDOW_SECONDS) {
  const time = Date.parse(anchor.time)/1000;
  return rows.filter(({signature,tx})=>typeof signature==='string' && !known.has(signature)
    && tx?.transaction?.signatures?.[0]===signature && tx?.meta && !tx.meta.err
    && Number.isSafeInteger(tx.slot) && tx.slot>=anchor.slot
    && Number.isSafeInteger(tx.blockTime) && tx.blockTime>=time+after && tx.blockTime<=time+until);
}

export function sourceHistoryCandidates(anchor, rows, known, through=Infinity, after=-2, until=TRACE_WINDOW_SECONDS) {
  const time=Date.parse(anchor.time)/1000;
  const unique=new Map();
  for(const r of rows){
    if(!r || r.err!==null || typeof r.signature!=='string' || known.has(r.signature) ||
        !Number.isSafeInteger(r.slot)||r.slot<anchor.slot || !Number.isSafeInteger(r.blockTime) || r.blockTime<time+after || r.blockTime>Math.min(through,time+until))continue;
    unique.set(r.signature,r);
  }
  const sorted=[...unique.values()].sort((a,b)=>a.slot-b.slot||a.signature.localeCompare(b.signature));
  return [...new Set([...sorted.slice(0,TRACE_READS_PER_ACCOUNT-1),...sorted.slice(-1)].map(r=>r.signature))];
}

export function classifySourceEvidence(mint, records, anchors) {
  const byWallet=new Map(anchors.map(a=>[a.wallet,a]));
  const observed=readActivity(records,{mint}).events.filter(x=>x.status==='observed'&&(x.side==='buy'||x.side==='sell'));
  const swaps=new Set(observed.map(x=>x.signature+':'+x.wallet));
  const seen=new Set();
  const directSales=observed.flatMap(r=>{
    const anchor=byWallet.get(r.wallet), key=r.signature+':'+r.wallet;
    if(!anchor||r.side!=='sell'||r.slot<anchor.slot||seen.has(key))return [];
    seen.add(key);return [{...r,role:anchor.role,anchorSignature:anchor.signature}];
  });
  const transfers=[...directTokenTransfers(null,records,mint,true),...closedRelayTransfers(records,mint)].flatMap(r=>{
    const anchor=byWallet.get(r.source);
    if(!anchor||r.slot<anchor.slot||swaps.has(r.signature+':'+r.source))return [];
    return [{...r,discovery:'source-account',role:anchor.role,anchorSignature:anchor.signature}];
  });
  return {transfers,directSales};
}
export function recoverSourceTransfers(mint, records, anchors) {
  return classifySourceEvidence(mint,records,anchors).transfers;
}
