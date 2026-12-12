export const HISTORY_LIMIT = 2000;
export const PAGE_SIZE = 100;
export const FUNDING_HOPS = 6;
export const FUNDING_WINDOW = 86400;
const systemProgram = '11111111111111111111111111111111';
export const nativeSol = 'So11111111111111111111111111111111111111111';

export type Receipt = {signature:string;slot:number;time:number;index:number|null;amount:number};
export type Buyer = {wallet:string;buy:Receipt;buyCount:number;bought:number;sale?:Receipt};
export type FundingEdge = {sender:string;recipient:string;lamports:number;signature:string;slot:number;time:number};
export type PathEnd = 'limit'|'cycle'|'empty'|'unverified'|'unavailable'|'paused';
export type FundingPath = {wallet:string;edges:FundingEdge[];end:PathEnd;at:number;methodVersion?:number;buySol?:number|null};
export type DepthReport = {
  mint:string;name:string;symbol:string;slot:number;creation:string;at:number;pages:number;fetched:number;
  decoded:number;excluded:number;duplicates:number;lastSlot:number|null;buyers:Buyer[];paths:Record<string,FundingPath>;
  status:'scanning'|'limit'|'exhausted'|'stalled';asOf:number;
};
export type Checkpoint = DepthReport & {seen:string[];cursors:string[];cursor:string|null};

export function startHistory(mint:string,slot:number,creation:string,name:string,symbol:string):Checkpoint {
  return {mint,slot,creation,name,symbol,at:Date.now(),asOf:Math.floor(Date.now()/1000),pages:0,fetched:0,decoded:0,
    excluded:0,duplicates:0,lastSlot:null,buyers:[],paths:{},status:'scanning',seen:[],cursors:[],cursor:null};
}
export function publicHistory({seen,cursors,cursor,...report}:Checkpoint):DepthReport {return report;}

function observedReceipt(event:any):Receipt {
  return {signature:event.signature,slot:event.slot,time:Date.parse(event.time)/1000,index:event.index??null,amount:event.amount};
}
function later(a:Receipt,b:Receipt) {
  return a.slot>b.slot || (a.slot===b.slot && a.index!==null && b.index!==null && a.index>b.index);
}

export function collectBuyers(state:Checkpoint,events:any[]) {
  const buyers=new Map(state.buyers.map(row=>[row.wallet,row]));
  for(const event of [...events].sort((a,b)=>a.slot-b.slot||(a.index??0)-(b.index??0))){
    if(event.status!=='observed'||event.mint!==state.mint||!event.wallet||!event.signature||
        !Number.isSafeInteger(event.slot)||event.slot<state.slot||!(event.amount>0)||!Number.isFinite(event.amount)||!Number.isFinite(Date.parse(event.time)))continue;
    const row=buyers.get(event.wallet);
    const receipt=observedReceipt(event);
    if(event.side==='buy'&&event.slot<state.slot+25){
      if(!row)buyers.set(event.wallet,{wallet:event.wallet,buy:receipt,bought:event.amount,buyCount:1});
      else{
        row.bought+=event.amount;row.buyCount++;
        if(later(row.buy,receipt))row.buy=receipt;
      }
    }else if(event.side==='sell'&&row&&later(receipt,row.buy)&&(!row.sale||later(row.sale,receipt))){
      row.sale=receipt;
    }
  }
  state.buyers=[...buyers.values()];
}

export function addHistoryPage(state:Checkpoint,raw:any[],next:string|null,decode:(records:any[])=>any[],requested:number) {
  if(state.status!=='scanning')return;
  const seen=new Set(state.seen), records=[];
  const rows=raw.slice(0,Math.min(requested,HISTORY_LIMIT-state.fetched));
  for(const tx of rows){
    const signature=tx?.transaction?.signatures?.[0];
    if(typeof signature!=='string'||!tx.transaction.message||tx.meta?.err!==null||!Number.isSafeInteger(tx.slot)||tx.slot<state.slot||
        !Number.isFinite(tx.blockTime)||tx.blockTime>state.asOf){state.excluded++;continue;}
    if(seen.has(signature)){state.duplicates++;continue;}
    seen.add(signature);
    if(state.lastSlot!==null&&tx.slot<state.lastSlot){state.status='stalled';state.excluded++;continue;}
    state.lastSlot=tx.slot;
    records.push({signature,tx,window:'early'});
  }
  collectBuyers(state,decode(records));
  state.seen=[...seen];state.fetched+=rows.length;state.decoded+=records.length;state.pages++;state.at=Date.now();
  if(state.status==='stalled')return;
  if(state.fetched>=HISTORY_LIMIT)state.status='limit';
  else if(!next)state.status=rows.length===requested?'stalled':'exhausted';
  else if(!rows.length||state.cursors.includes(next)||(!records.length&&state.duplicates&&rows.every(tx=>seen.has(tx?.transaction?.signatures?.[0]))))state.status='stalled';
  else{state.cursor=next;state.cursors.push(next);}
}

// Verify the candidate against the finalized transaction and a top-level System Program payment signed by its sender.
export function fundingEdge(tx:any,candidate:any,destination:string,cut:{slot:number;time:number}):FundingEdge|null {
  const signature=tx?.transaction?.signatures?.[0],message=tx?.transaction?.message;
  if(!signature||signature!==candidate.signature||tx.meta?.err!==null||!message||candidate.type!=='transfer'||
     candidate.confirmationStatus!=='finalized'||candidate.toUserAccount!==destination||candidate.mint!==nativeSol||candidate.decimals!==9||
     !Number.isSafeInteger(tx.slot)||tx.slot!==candidate.slot||tx.slot>=cut.slot||!Number.isSafeInteger(tx.blockTime)||
     tx.blockTime>cut.time||tx.blockTime<cut.time-FUNDING_WINDOW)return null;
  const ix=message.instructions?.[candidate.instructionIdx], info=ix?.parsed?.info;
  const lamports=Number(candidate.amount);
  if(candidate.innerInstructionIdx!=null&&candidate.innerInstructionIdx!==-1)return null;
  if(ix?.programId!==systemProgram||ix.parsed?.type!=='transfer'||info?.destination!==destination||info.source!==candidate.fromUserAccount||
    info.source===destination||!Number.isSafeInteger(lamports)||lamports<=0||String(info.lamports)!==String(candidate.amount)||
    !message.accountKeys?.some((key:any)=>key.signer===true&&key.pubkey===info.source))return null;
  return {sender:info.source,recipient:destination,lamports,signature,slot:tx.slot,time:tx.blockTime};
}


// A full wallet receipt can verify a native credit even when the transfer index omits its instruction coordinates.
export function walletCredits(tx:any,destination:string,cut:{slot:number;time:number}):FundingEdge[]{
  const message=tx?.transaction?.message, signature=tx?.transaction?.signatures?.[0];
  if(!signature||!message||tx.meta?.err!==null||!Number.isSafeInteger(tx.slot)||tx.slot>=cut.slot||
    !Number.isSafeInteger(tx.blockTime)||tx.blockTime<cut.time-FUNDING_WINDOW||tx.blockTime>cut.time)return [];
  const signers=new Set((message.accountKeys??[]).filter((k:any)=>k.signer===true).map((k:any)=>k.pubkey));
  const inner=(tx.meta.innerInstructions??[]).flatMap((group:any)=>group.instructions??[]);
  return [...(message.instructions??[]),...inner].flatMap(ix=>{
    const info=ix.parsed?.info, lamports=Number(info?.lamports);
    if(ix.programId!==systemProgram||ix.parsed?.type!=='transfer'||info?.destination!==destination||
       info.source===destination||!signers.has(info.source)||!Number.isSafeInteger(lamports)||lamports<=0)return [];
    return [{sender:info.source,recipient:destination,lamports,signature,slot:tx.slot,time:tx.blockTime}];
  });
}

export function largestCredit(edges:FundingEdge[]){
  return [...edges].sort((a,b)=>b.lamports-a.lamports||b.slot-a.slot||a.signature.localeCompare(b.signature))[0]??null;
}

// Both trade receipts and the direct payment must belong to the same launch report.
export function openingBuyerPayments(report:DepthReport) {
  const buyers=new Map(report.buyers.map(b=>[b.wallet,b]));
  return Object.values(report.paths).flatMap(path=>{
    const edge=path.edges[0],recipient=buyers.get(path.wallet),sender=edge&&buyers.get(edge.sender);
    if(!edge||!recipient||!sender||edge.recipient!==recipient.wallet||sender.wallet===recipient.wallet||
       edge.slot>=recipient.buy.slot||edge.lamports<=0)return [];
    return [{edge,senderBuy:sender.buy.signature,recipientBuy:recipient.buy.signature}];
  }).sort((a,b)=>b.edge.lamports-a.edge.lamports);
}
