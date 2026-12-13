import { decode58 } from './core.mjs';

const row=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const isSignature=value=>{
  try{return typeof value==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value)&&decode58(value).length===64;}catch{return false;}
};
export const normalizeBundleId=value=>typeof value==='string'&&/^[a-f\d]{64}$/i.test(value.trim())?value.trim().toLowerCase():null;

export function finalizedBundle(receipt,id){
  const {bundle_id,slot,transactions,err}=row(receipt);
  const success=err===null||(err&&Object.keys(row(err)).length===1&&Object.hasOwn(row(err),'Ok')&&err.Ok===null);
  if(bundle_id!==id||!success||(receipt.confirmation_status??receipt.confirmationStatus)!=='finalized'||
    !Number.isSafeInteger(slot)||slot<=0||!Array.isArray(transactions)||!transactions.length||transactions.length>5||
    !transactions.every(isSignature)||new Set(transactions).size!==transactions.length)return null;
  return {slot,transactions};
}

const balances=list=>{
  if(!Array.isArray(list))return null;
  const data=new Map();
  for(const entry of list){
    const {accountIndex,mint,uiTokenAmount}=row(entry),amount=row(uiTokenAmount).amount;
    if(!Number.isSafeInteger(accountIndex)||accountIndex<0||typeof mint!=='string'||typeof amount!=='string'||!/^\d{1,20}$/.test(amount)||data.has(accountIndex))return null;
    data.set(accountIndex,{mint,amount:BigInt(amount)});
  }
  return data;
};

/** Requires a changed token balance for the exact mint, not a mere account mention. */
export function bundleMintChange(payload,signature,slot,mint){
  const {slot:actual,transaction,meta}=row(payload);
  if(actual!==slot||row(transaction).signatures?.[0]!==signature||!meta||meta.err!==null)return null;
  const before=balances(meta.preTokenBalances), after=balances(meta.postTokenBalances);
  if(!before||!after)return null;
  for(const index of new Set([...before.keys(),...after.keys()])){
    const a=before.get(index),b=after.get(index);
    if((a?.mint===mint?a.amount:0n)!==(b?.mint===mint?b.amount:0n))return true;
  }
  return false;
}
