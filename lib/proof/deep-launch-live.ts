import {getStore} from './runtime';
import {rpc} from './wallet-live';
import {readActivity} from './terminal.mjs';
import { env } from 'cloudflare:workers';
import {enforceRequestRate} from './request-security.mjs';
import {HISTORY_LIMIT,PAGE_SIZE,FUNDING_HOPS,FUNDING_WINDOW,nativeSol,startHistory,publicHistory,addHistoryPage,fundingEdge,walletCredits,largestCredit,
  type Checkpoint,type Buyer,type FundingPath,type PathEnd} from './deep-launch';

const stateKey=(mint:string)=>'public-launch-depth:v1:'+mint;
const fail=(message:string,status:number)=>Object.assign(Error(message),{status});

export async function publishedDepth(mint:string){
  const checkpoint:Checkpoint|null=await getStore().getState(stateKey(mint));
  return checkpoint?publicHistory(checkpoint):null;
}

async function advanceHistory(state:Checkpoint){
  for(let page=0;page<2&&state.status==='scanning';page++){
    const limit=Math.min(PAGE_SIZE,HISTORY_LIMIT-state.fetched);
    const response=await rpc('getTransactionsForAddress',[state.mint,{
      transactionDetails:'full',encoding:'jsonParsed',maxSupportedTransactionVersion:1,sortOrder:'asc',commitment:'finalized',limit,
      filters:{status:'succeeded',slot:{gte:state.slot},blockTime:{lte:state.asOf}},...(state.cursor?{paginationToken:state.cursor}:{})
    }],{timeoutMs:7500});
    if(!Array.isArray(response?.data))throw fail('The opening-history index is unavailable. Resume to retry this page.',503);
    addHistoryPage(state,response.data,typeof response.paginationToken==='string'?response.paginationToken:null,
      records=>readActivity(records,{mint:state.mint}).events,limit);
    await getStore().putState(stateKey(state.mint),state);
  }
}

async function upstream(wallet:string,cut:{slot:number;time:number},signal:AbortSignal){
  const filters={slot:{lt:cut.slot},blockTime:{gte:cut.time-FUNDING_WINDOW,lte:cut.time}};
  const [index,history]=await Promise.all([
    rpc('getTransfersByAddress',[wallet,{mint:nativeSol,solMode:'separate',direction:'in',limit:100,sortOrder:'desc',
      commitment:'finalized',filters}],{timeoutMs:5500,signal}).catch(()=>null),
    rpc('getTransactionsForAddress',[wallet,{transactionDetails:'full',encoding:'jsonParsed',maxSupportedTransactionVersion:1,
      sortOrder:'desc',limit:40,commitment:'finalized',filters:{...filters,status:'succeeded'}}],{timeoutMs:6500,signal}).catch(()=>null)
  ]);
  const indexed=Array.isArray(index?.data)?index.data:null;
  const records:any[]|null=Array.isArray(history?.data)?history.data:null;
  const payments=(records??[]).flatMap(tx=>walletCredits(tx,wallet,cut));
  const bySignature=new Map((records??[]).map(tx=>[tx.transaction?.signatures?.[0],tx]));
  const candidates=(indexed??[]).filter((r:any)=>r.toUserAccount===wallet&&r.mint===nativeSol&&typeof r.signature==='string'&&r.fromUserAccount!==wallet)
    .sort((a:any,b:any)=>Number(b.amount)-Number(a.amount)||b.slot-a.slot);
  let missed=false;
  for(const candidate of candidates.slice(0,3)){
    const tx=bySignature.get(candidate.signature)??await rpc('getTransaction',[candidate.signature,
      {encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}],{timeoutMs:4000,signal}).catch(()=>null);
    if(!tx){missed=true;continue;}
    const edge=fundingEdge(tx,candidate,wallet,cut)??walletCredits(tx,wallet,cut).find(row=>row.sender===candidate.fromUserAccount&&
      String(row.lamports)===String(candidate.amount)&&row.signature===candidate.signature&&row.slot===candidate.slot);
    if(edge)payments.push(edge);
  }
  const best=largestCredit(payments);
  if(best)return {edge:best,end:null};
  if(!indexed||!records||missed)throw Error('A funding source was unavailable.');
  return {edge:null,end:(indexed.length===0?'empty':'unverified') as PathEnd};
}

async function tracePath(mint:string,buyer:Buyer,previous?:FundingPath):Promise<FundingPath>{
  const edges=[...(previous?.edges??[])],seen=new Set([buyer.wallet,...edges.map(e=>e.sender)]);
  const deadline=Date.now()+18000, signal=AbortSignal.timeout(18000);
  let end:PathEnd='paused';
  try{
    while(edges.length<FUNDING_HOPS&&Date.now()<deadline){
      const prior=edges.at(-1),wallet=prior?.sender??buyer.wallet,cut=prior??buyer.buy;
      const next=await upstream(wallet,cut,signal);
      if(!next.edge){end=next.end??'unverified';break;}
      edges.push(next.edge);
      if(seen.has(next.edge.sender)){end='cycle';break;}
      seen.add(next.edge.sender);
    }
    if(edges.length===FUNDING_HOPS&&end==='paused')end='limit';
  }catch{end=signal.aborted&&edges.length>(previous?.edges.length??0)?'paused':'unavailable';}
  let buySol=previous?.buySol??null;
  if(!previous){
    const tx=await rpc('getTransaction',[buyer.buy.signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}],{timeoutMs:3500,signal:AbortSignal.timeout(5000)}).catch(()=>null);
    if(tx?.transaction?.signatures?.[0]===buyer.buy.signature&&tx.slot===buyer.buy.slot){
      const quote=readActivity([{signature:buyer.buy.signature,tx}],{mint}).events.find(e=>e.wallet===buyer.wallet&&e.side==='buy'&&e.status==='observed'&&e.mint===mint)?.quote;
      if(quote?.asset==='SOL'&&quote.direction==='spent'&&quote.amount>0)buySol=quote.amount;
    }
  }
  return {wallet:buyer.wallet,edges,end,at:Date.now(),methodVersion:3,buySol};
}

export async function runLaunchResearch(request:Request,report:any,input:any){
  const launch=report.kind==='token'&&report.launches?.find((r:any)=>r.mint===report.address&&r.signature&&Number.isSafeInteger(r.slot));
  if(!launch)throw fail('This token case needs a verified creation receipt to start a deep scan.',422);
  const store=getStore(),key=stateKey(report.address),owner=crypto.randomUUID();
  if(!await store.acquire(key,owner,85))throw fail('Another scan is updating this launch. Resume in a moment.',409);
  try{
    const meta=report.metadata?.[report.address];
    let state:Checkpoint=await store.getState(key)??startHistory(report.address,launch.slot,launch.signature,report.title,meta?.symbol??'');
    if(state.creation!==launch.signature||state.slot!==launch.slot)throw fail('The launch anchors disagree. Check the creation receipt.',409);
    if(input.action==='launch-depth'){
      if(!Number.isSafeInteger(input.pages)||input.pages<0)throw fail('The saved page count is required.',400);
      const refresh=input.refresh===true&&input.asOf===state.asOf&&input.pages===state.pages&&
        (state.status==='exhausted'||state.status==='stalled')&&Date.now()/1000-state.asOf>=60;
      if(refresh){
        const prior=state;
        state=startHistory(prior.mint,prior.slot,prior.creation,prior.name,prior.symbol);
        state.paths=prior.paths;
      }
      if(state.status==='scanning'&&(refresh||input.pages===state.pages&&(input.asOf==null||input.asOf===state.asOf))){
        await enforceRequestRate(store,request,'launch-history-page',32,env);
        try{await advanceHistory(state);}catch{throw fail('The history provider could not finish this batch. Resume to recover the last saved page.',503);}
      }
    }else{
      const buyer=state.buyers.find(b=>b.wallet===input.buyer);
      if(!buyer)throw fail('Choose a buyer with a signed receipt in the opening window.',404);
      const prev=state.paths[buyer.wallet];
      if(!prev||prev.methodVersion!==3||prev.end==='unavailable'||prev.end==='paused'){
        await enforceRequestRate(store,request,'launch-funding-path',8,env);
        state.paths[buyer.wallet]=await tracePath(state.mint,buyer,prev?.methodVersion===3?prev:undefined);
        await store.putState(key,state);
      }
    }
    return publicHistory(state);
  }finally{await store.release(key,owner);}
}

