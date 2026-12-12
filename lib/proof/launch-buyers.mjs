/** Pick the largest observed buying group in the first 25 slots, not a bundle verdict. */
export function launchBuyers(mint, launch, events) {
  if (!launch || launch.mint!==mint || !Number.isSafeInteger(launch.slot)) return null;
  const groups=new Map();
  for(const r of events) {
    if(r.mint!==mint||r.side!=='buy'||r.status!=='observed'||!Number.isSafeInteger(r.slot)
      ||r.slot<launch.slot||r.slot>=launch.slot+25||!r.wallet||!r.signature) continue;
    const buyers=groups.get(r.slot)||new Map();
    if(!buyers.has(r.wallet))buyers.set(r.wallet,r.signature);
    groups.set(r.slot,buyers);
  }
  const strongest=[...groups].sort((a,b)=>b[1].size-a[1].size||a[0]-b[0])[0];
  if(!strongest||strongest[1].size<2)return null;
  const exits=new Map();
  for(const r of events) {
    if(r.mint!==mint||r.side!=='sell'||r.status!=='observed'||!r.signature||
      !Number.isSafeInteger(r.slot)||r.slot<=strongest[0]||!strongest[1].has(r.wallet))continue;
    const old=exits.get(r.wallet);
    if(!old||r.slot<old.slot)exits.set(r.wallet,r);
  }
  return {offset:strongest[0]-launch.slot, wallets:strongest[1].size, signatures:[...new Set(strongest[1].values())],
    sellingWallets:exits.size, saleSignatures:[...new Set([...exits.values()].map(row=>row.signature))]};
}

/** Pair individual witnessed buys with separate later movements, without attributing their lots. */
export function launchBuyerRows(mint, launch, events, transfers=[]) {
  const cluster=launchBuyers(mint,launch,events);
  if(!cluster)return null;
  const slot=launch.slot+cluster.offset;
  const byWallet=new Map();
  const compare=(a,b)=>a.slot-b.slot||(a.index??Infinity)-(b.index??Infinity)||a.signature.localeCompare(b.signature);
  const sorted=events.filter(r=>r.mint===mint&&r.status==='observed'&&r.wallet&&r.signature&&Number.isSafeInteger(r.slot)).sort(compare);
  for(const r of sorted){
    if(r.side==='buy'&&r.slot===slot&&!byWallet.has(r.wallet))byWallet.set(r.wallet,{wallet:r.wallet,buy:r});
    if(r.side==='sell'&&r.slot>slot){
      const row=byWallet.get(r.wallet);
      if(row&&!row.sale)row.sale=r;
    }
  }
  for(const t of transfers.filter(t=>t.mint===mint&&t.slot>slot&&Number.isSafeInteger(t.slot)&&t.signature&&t.recipient&&t.source!==t.recipient).sort(compare)){
    const row=byWallet.get(t.source);
    if(row&&!row.transfer)row.transfer=t;
  }
  const rows=[...byWallet.values()];
  return {slot,offset:cluster.offset,sellingWallets:rows.filter(r=>r.sale).length,
    transferWallets:rows.filter(r=>r.transfer).length,
    rows:rows.sort((a,b)=>Number(!!(b.sale||b.transfer))-Number(!!(a.sale||a.transfer)))};
}

/** Explicit payer and balance observations. Neither is evidence of common ownership. */
export function launchObservations(rows, positions, mint) {
  const balances=new Map(positions.filter(p=>p.mint===mint && Number.isFinite(p.holding)&&p.holding>=0&&p.balanceAt).map(p=>[p.wallet,{amount:p.holding,at:p.balanceAt}]));
  const payers=new Map();
  let observedBuy=0, holdings=0, balanceCount=0;
  for(const row of rows){
    const r=row.buy;
    if(Number.isFinite(r.amount)&&r.amount>0)observedBuy+=r.amount;
    const balance=balances.get(row.wallet);
    if(balance){holdings+=balance.amount;balanceCount++;}
    if(typeof r.payer==='string'&&r.payer&&r.signature){
      const group=payers.get(r.payer)||new Map();
      group.set(row.wallet,r.signature);
      payers.set(r.payer,group);
    }
  }
  const shared=[...payers].filter(([,wallets])=>wallets.size>=2).map(([payer,wallets])=>({payer,wallets:wallets.size,signatures:[...new Set(wallets.values())]})).sort((a,b)=>b.wallets-a.wallets);
  return {balances,observedBuy,holdings,balanceCount,shared};
}

export function earlySlotRows(mint, launch, events){
  if(!Number.isSafeInteger(launch?.slot)||launch.mint!==mint)return [];
  const slots=new Map();
  for(const r of events){
    if(r.side!=='buy'||r.status!=='observed'||r.mint!==mint||!r.signature||!r.wallet||!Number.isSafeInteger(r.slot)||r.slot<launch.slot||r.slot>=launch.slot+25)continue;
    const offset=r.slot-launch.slot, wallets=slots.get(offset)||new Set();
    wallets.add(r.wallet);slots.set(offset,wallets);
  }
  return [...slots].sort((a,b)=>a[0]-b[0]).map(([offset,wallets])=>({offset,wallets:wallets.size}));
}
