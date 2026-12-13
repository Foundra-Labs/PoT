import { closedRelayTransfers } from './relay-transfers.mjs';
import { resolvedAccountKeys } from './transaction-accounts.mjs';
import { TOKEN_PROGRAMS } from './wallet.mjs';

const fail = reason => ({status:'unknown',reason});
const input = x => x?.parsed?.info || {};
const kind = x => x?.parsed?.type;
const isMove = x => ['transfer','transferChecked'].includes(kind(x));
const address = k => typeof k==='string'?k:k?.pubkey;
const ownerBalance = row => typeof row?.uiTokenAmount?.amount==='string' && /^\d+$/.test(row.uiTokenAmount.amount)?BigInt(row.uiTokenAmount.amount):null;

function allTokenInstructions(tx){
  if(!Array.isArray(tx.meta?.innerInstructions))return null;
  const inner=new Map(tx.meta.innerInstructions.map(g=>[g.index,g.instructions]));
  return (tx.transaction?.message?.instructions||[]).flatMap((x,i)=>[x,...(inner.get(i)||[])])
    .filter(x=>TOKEN_PROGRAMS.includes(address(x.programId)));
}
function state(tx,area,account,mint){
  if(!Array.isArray(tx.meta?.[area]))return undefined;
  const keys=resolvedAccountKeys(tx);
  if(!keys)return undefined;
  return tx.meta[area].find(x=>address(keys[x.accountIndex])===account&&x.mint===mint) ?? null;
}
function touches(ix,account){
  return Object.values(input(ix)).includes(account)||ix.accounts?.some(a=>address(a)===account);
}
function raw(ix){
  const v=input(ix).tokenAmount?.amount??input(ix).amount;
  return typeof v==='string'&&/^\d+$/.test(v)?BigInt(v):null;
}
const initTypes=['initializeAccount','initializeAccount2','initializeAccount3'];
const allowedCreditSetup=[...initTypes,'initializeImmutableOwner','getAccountDataSize'];

export function amountBounds(start, credits, sold) {
  let total=start, lo=0n, hi=0n;
  if(start<0n||sold<=0n)return null;
  for(const x of credits){
    const d=x.delta;
    if(x.selected && d<=0n)return null;
    if(d>=0n){total+=d;if(x.selected){lo+=d;hi+=d}}
    else {
      if(-d>total)return null;
      total+=d;
      lo=lo+d<0n?0n:lo+d;
      hi=hi<total?hi:total;
    }
  }
  if(sold>total)return null;
  const min=sold-(total-lo), max=sold<hi?sold:hi;
  return {min:min>0n?min:0n,max,total};
}

/** Explicit transfer and sale in the same account, closed by a finalized address-history page.
 * The caller must independently establish an observed swap and provide every successful receipt between anchors.
 */
export function reconcileSale(transfer, transferTx, saleTx, history, records) {
  const acct=transfer.destination,mint=transfer.mint, wallet=transfer.recipient;
  if(!acct || transferTx?.transaction?.signatures?.[0]!==transfer.signature || !transferTx?.meta || !saleTx?.meta || transferTx.meta.err || saleTx.meta.err ||
     !Number.isInteger(transferTx.slot) || !Number.isInteger(saleTx.slot) || saleTx.slot<=transferTx.slot)return fail('Receipt order or account is unavailable.');
  const selected=allTokenInstructions(transferTx)?.filter(x=>touches(x,acct));
  const exit=allTokenInstructions(saleTx)?.filter(x=>touches(x,acct));
  if(!selected||!exit)return fail('Token instruction records are incomplete.');
  const pre=state(transferTx,'preTokenBalances',acct,mint), post=state(transferTx,'postTokenBalances',acct,mint);
  const salePre=state(saleTx,'preTokenBalances',acct,mint), salePost=state(saleTx,'postTokenBalances',acct,mint);
  if(pre===undefined||!post||!salePre||!salePost || [post,salePre,salePost,...(pre?[pre]:[])].some(r=>r.owner!==wallet))return fail('Sale does not reconcile to the credited token account.');
  const decimals=post.uiTokenAmount?.decimals;
  if(!Number.isInteger(decimals)||[salePre,salePost,...(pre?[pre]:[])].some(r=>r.uiTokenAmount?.decimals!==decimals))return fail('Token balances are inconsistent.');
  let creditAuthority = transfer.source;
  if (transfer.relayAccount) {
    const match = closedRelayTransfers([{signature: transfer.signature, tx: transferTx}], mint)
      .find(r => r.id === transfer.id && r.source === transfer.source && r.destination === acct && r.recipient === wallet && r.relayAccount === transfer.relayAccount);
    if (!match) return fail('The forwarding path could not be verified.');
    creditAuthority = match.relayOwner;
  }
  const credits=selected.filter(x=>isMove(x)&&input(x).authority===creditAuthority&&input(x).destination===acct&&(input(x).mint==null||input(x).mint===mint));
  if(credits.length!==1 || selected.some(x=>x!==credits[0]&&!allowedCreditSetup.includes(kind(x))))return fail('Transfer receipt has additional account movements.');
  const init=selected.findIndex(x=>initTypes.includes(kind(x))&&input(x).account===acct&&input(x).owner===wallet&&input(x).mint===mint);
  if(!pre && (init<0 || init>=selected.indexOf(credits[0])))return fail('Starting balance is unproven.');
  if(pre && init>=0)return fail('Credited account was reinitialized.');
  const old=pre?ownerBalance(pre):0n, credited=ownerBalance(post), immediatelyBeforeSale=ownerBalance(salePre), afterSale=ownerBalance(salePost);
  if([old,credited,immediatelyBeforeSale,afterSale].includes(null))return fail('Raw balances are missing.');
  const saleKeys=resolvedAccountKeys(saleTx);
  if(!saleKeys)return fail('The sale account list could not be read.');
  const otherBalances = area => saleTx.meta[area].filter(r=>r.mint===mint&&r.owner===wallet&&address(saleKeys[r.accountIndex])!==acct&&ownerBalance(r)!==0n)
    .map(r=>address(saleKeys[r.accountIndex])+':'+ownerBalance(r)).sort().join('|');
  if(otherBalances('preTokenBalances')!==otherBalances('postTokenBalances'))return fail('The sale used more than one token account.');
  const delta=credited-old;
  const debit=exit[0], sold=immediatelyBeforeSale-afterSale;
  if(delta<=0n||raw(credits[0])===null||raw(credits[0])<delta||exit.length!==1||!isMove(debit)||
     input(debit).source!==acct||input(debit).authority!==wallet||(input(debit).mint!=null&&input(debit).mint!==mint)||
     raw(debit)!==sold||sold<=0n)return fail('Transfer or sale amount did not reconcile.');
  if(!Array.isArray(history)||!Array.isArray(records)||history.length!==records.length)return fail('Finalized account history is incomplete.');
  let running=credited, last=transferTx.slot;
  const steps=[{delta,selected:true}];
  for(const [index, tx] of records.entries()){
    if(!tx || tx.meta?.err!==null || tx.slot<=last || tx.slot>=saleTx.slot||
       tx.transaction?.signatures?.[0]!==history[index])return fail('Intervening transaction order is unresolved.');
    last=tx.slot;
    const before=state(tx,'preTokenBalances',acct,mint), after=state(tx,'postTokenBalances',acct,mint);
    const ix=allTokenInstructions(tx)?.filter(x=>touches(x,acct));
    if(!before||!after||before.owner!==wallet||after.owner!==wallet||before.uiTokenAmount?.decimals!==decimals||
        after.uiTokenAmount?.decimals!==decimals||ownerBalance(before)!==running||ownerBalance(after)===null||
        !ix || ix.length!==1 || !isMove(ix[0]))return fail('An intervening balance change did not reconcile.');
    const change=ownerBalance(after)-running; const ins=input(ix[0]);
    if(raw(ix[0])===null||(ins.mint!=null&&ins.mint!==mint)||!(change>0n&&ins.destination===acct&&raw(ix[0])>=change||
      change<0n&&ins.source===acct&&raw(ix[0])===-change))return fail('An intervening token instruction is ambiguous.');
    steps.push({delta:change,selected:false});running=ownerBalance(after);
  }
  const range=amountBounds(old,steps,sold);
  if(!range||range.total!==immediatelyBeforeSale)return fail('Balances do not reconcile to the sale.');
  return {status:'verified',minRaw:String(range.min),maxRaw:String(range.max),saleRaw:String(sold),
    account:acct,decimals,transferSlot:transferTx.slot,saleSlot:saleTx.slot,intervening:history.length};
}
