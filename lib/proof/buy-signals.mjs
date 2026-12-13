// Only classify witnessed swaps. Slot proximity is a lead for investigating coordination.
export function buySignals(events, mint, launches = [], labels = []) {
  const seen = new Set();
  const rows = events.filter(e => {
    if(e.mint!==mint || e.status!=='observed' || !['buy','sell'].includes(e.side) || !Number.isInteger(e.slot))return false;
    const id=[e.wallet,e.signature,e.side].join(':');
    if(seen.has(id))return false;
    seen.add(id);return true;
  }).sort((a,b)=>a.slot-b.slot || (a.index??0)-(b.index??0));
  const launch=launches.find(l=>l.mint===mint && Number.isInteger(l.slot));
  const buys=rows.filter(e=>e.side==='buy'), sales=new Map(), rebuys=[], early=[], kol=[];
  let cluster=[], start=0;
  for(let i=0;i<buys.length;i++){
    const buy=buys[i];
    while(buy.slot-buys[start].slot>4)start++;
    const wallets=new Map(buys.slice(start,i+1).map(e=>[e.wallet,e]));
    if(wallets.size>=2 && wallets.size>cluster.length)cluster=[...wallets.values()];
    if(launch && buy.slot>=launch.slot && buy.slot-launch.slot<=150)early.push(buy);
    const label=labels.find(l=>l.address===buy.wallet && l.kind==='KOL / trader' && !l.requiresConfirmation);
    if(label)kol.push({buy,label});
  }
  for(const row of rows){
    if(row.side==='sell'){sales.set(row.wallet,row);continue;}
    const sale=sales.get(row.wallet);
    if(sale && (row.slot>sale.slot || (row.slot===sale.slot && Number.isInteger(row.index)&&Number.isInteger(sale.index)&&row.index>sale.index)))rebuys.push({sale,buy:row});
    sales.delete(row.wallet);
  }
  return {cluster,launch,early,rebuys,kol};
}
