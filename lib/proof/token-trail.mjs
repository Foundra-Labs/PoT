import { citationTime, utcLabel } from './cited-claim.mjs';
import { highlightTokenMovements, orderTokenMovements } from './token-movements.mjs';
import { lookupHref } from './lookup-links.mjs';
import { tokenScanBuyerCoverage } from './buyer-coverage.mjs';
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;
const order = (a,b) => a.slot-b.slot || (a.index ?? Infinity)-(b.index ?? Infinity) || a.signature.localeCompare(b.signature);

/** Only sampled, observed swaps for the exact mint; one evidence row per buyer. */
export function tokenTrail(mint, events, transfers) {
  const buys = new Map(), receipts = new Set();
  const exact = events.filter(row=>row.mint===mint && Number.isSafeInteger(row.slot)
    && row.wallet && SIGNATURE.test(row.signature) && Number.isFinite(row.amount) && row.amount > 0 && row.status==='observed');
  for (const row of exact.filter(row=>row.side==='buy').sort(order)) {
    const key=row.wallet+':'+row.signature;
    if(receipts.has(key))continue;
    receipts.add(key);
    const buyer=buys.get(row.wallet);
    if(buyer){buyer.count++;buyer.quantity+=row.amount;}
    else buys.set(row.wallet,{first:row,count:1,quantity:row.amount});
  }
  const movements = orderTokenMovements(highlightTokenMovements((transfers ?? []).filter(row=>row.mint===mint
    && SIGNATURE.test(row.signature)), exact));
  return {buyers:[...buys.values()],buyCount:receipts.size,movements,
    matchedSaleCount:new Set(movements.flatMap(row=>row.sale?[row.sale.signature]:[])).size};
}

/** Share public receipts only. Never include a session ticket, posts, labels, or notes. */
export function tokenTrailText(mint, trail, decoded, checkedAt, coverageStatement) {
  const href=lookupHref({kind:'token',address:mint});
  if(!href)return '';
  const tx=sig=>'https://explorer.solana.com/tx/'+sig;
  const when=value=>{const iso=citationTime(value);return iso?utcLabel(iso):null;};
  const coverage=typeof coverageStatement==='string'&&coverageStatement.trim()?coverageStatement.trim()
    :tokenScanBuyerCoverage({decoded:Number.isSafeInteger(decoded)?decoded:null,generatedAt:checkedAt,observedBuyers:trail.buyers.length,
      window:'Partial mint history. Wallet addresses do not establish identity; a later sale does not prove the same units were sold.'}).statement;
  const lines=['Proof of Touch · Sampled token trail',mint,'Reopen live investigation: https://proofoftouch.com'+href,
    (Number.isFinite(decoded)?decoded+' decoded transactions. ':'')+(Number.isFinite(Date.parse(checkedAt))?'Sample captured '+new Date(checkedAt).toISOString()+'.':''),
    'Partial mint history. Wallet addresses do not establish identity; a later sale does not prove the same units were sold.',coverage];
  for(const {first} of trail.buyers.slice(0,3)) if(SIGNATURE.test(first.signature)) {
    const at=when(first.time);
    lines.push(at?'Observed buy: '+tx(first.signature)+' · '+at:'Unverified. Buy citation has no UTC time: '+tx(first.signature));
  }
  for(const {transfer,sale} of trail.movements.slice(0,3)) {
    if(!SIGNATURE.test(transfer.signature))continue;
    const transferAt=when(transfer.time);
    lines.push(transferAt?'Transfer: '+tx(transfer.signature)+' · '+transferAt:'Unverified. Transfer citation has no UTC time: '+tx(transfer.signature));
    if(sale && SIGNATURE.test(sale.signature)){
      const at=when(sale.time);
      lines.push(at?'Later recipient sale: '+tx(sale.signature)+' · '+at:'Unverified. Sale citation has no UTC time: '+tx(sale.signature));
    }
  }
  return [...new Set(lines.filter(Boolean))].join('\n');
}
