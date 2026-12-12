import {extractWalletActivity} from './wallet.mjs';
/** Filter failed traffic at the provider, then look beyond read-only references. */
export async function walletHistory(read,address){
 let transferLookup=null;
 try{
  const result=await read('getTransfersByAddress',[address,{limit:100,sortOrder:'desc',solMode:'merged',commitment:'finalized'}]);
  if(!Array.isArray(result?.data))throw new Error('Invalid transfer history');
  const indexedTransfers=normalizeTransferHistory(address,result.data);transferLookup={status:'responded',returned:result.data.length,accepted:indexedTransfers.length,fields:Object.keys(result.data[0]||{}),types:[...new Set(result.data.map(t=>t.type))],confirmation:[...new Set(result.data.map(t=>t.confirmationStatus))]};
  if(!indexedTransfers.length)throw new Error('No usable transfer rows');
  const signatures=[...new Map(indexedTransfers.map(t=>[t.signature,{signature:t.signature,err:null,blockTime:t.time?Date.parse(t.time)/1000:null}])).values()];
  return{signatures,transactions:[],indexedTransfers,historySource:'indexed-transfer-history',historyWarning:null,statusFilter:'succeeded',tokenAccounts:'provider-transfer-index'};
 }catch(error){transferLookup=transferLookup||{status:'unavailable',code:error.code||error.message};}

 try{
  const transactions=[];let paginationToken=null;const cursors=new Set();
  for(let page=0;page<3;page++){
   const result=await read('getTransactionsForAddress',[address,{transactionDetails:'full',encoding:'jsonParsed',maxSupportedTransactionVersion:1,sortOrder:'desc',limit:100,commitment:'finalized',filters:{status:'succeeded',tokenAccounts:'balanceChanged'},...(paginationToken?{paginationToken}:{})}]);
   if(!Array.isArray(result?.data))throw new Error('Invalid indexed history response');
   for(const tx of result.data){const signature=tx?.transaction?.signatures?.[0];if(typeof signature!=='string'||!tx.transaction.message||!tx.meta||tx.meta.err)throw new Error('Invalid successful history records');if(!transactions.some(t=>t.signature===signature))transactions.push({signature,tx});}
   if(extractWalletActivity(address,transactions).transfers.length||!result.paginationToken||!result.data.length)break;
   if(cursors.has(result.paginationToken))break;cursors.add(result.paginationToken);paginationToken=result.paginationToken;
  }
  const signatures=transactions.map(({signature,tx})=>({signature,err:null,blockTime:tx.blockTime}));
  return{signatures,transactions,transferLookup,historySource:'indexed-successful-full',historyWarning:null,statusFilter:'succeeded',tokenAccounts:'balanceChanged'};
 }catch(error){
  const signatures=await read('getSignaturesForAddress',[address,{limit:1000,commitment:'finalized'}]);
  return{signatures,transferLookup,historySource:'raw-signature-fallback',historyWarning:'Filtered history is unavailable from the configured provider. The fallback searches at most 1,000 raw address signatures; failed-transaction traffic may hide older successful activity.',statusFilter:null,tokenAccounts:'none'};
 }
}

export function normalizeTransferHistory(wallet,rows){return rows.filter(t=>t.type==='transfer'&&t.confirmationStatus==='finalized'&&t.fromUserAccount&&t.toUserAccount&&t.fromUserAccount!==t.toUserAccount&&(t.fromUserAccount===wallet||t.toUserAccount===wallet)&&typeof t.signature==='string'&&Number.isInteger(t.decimals)&&t.decimals>=0&&t.decimals<=18).map(t=>({id:`${t.signature}:indexed:${t.instructionIdx}:${t.innerInstructionIdx??-1}`,source:t.fromUserAccount,destination:t.toUserAccount,asset:['So11111111111111111111111111111111111111111','So11111111111111111111111111111111111111112'].includes(t.mint)?'SOL':t.mint,amount:Number(t.amount)/10**t.decimals,direction:t.fromUserAccount===wallet?'out':'in',counterparty:t.fromUserAccount===wallet?t.toUserAccount:t.fromUserAccount,signature:t.signature,time:t.blockTime?new Date(t.blockTime*1000).toISOString():null,slot:t.slot,sourceMethod:'Helius getTransfersByAddress (SOL / WSOL merged)'})).filter(t=>t.asset&&Number.isFinite(t.amount)&&t.amount>0);}
