import type {ReactNode} from 'react';
import {buySignals} from '@/lib/proof/buy-signals.mjs';
import {referenceWallets} from '@/lib/proof/identity-reference';
type Event={signature:string;slot:number;wallet:string};
export default function Buying({events,mint,launches,receipt}:{events:unknown[];mint:string;launches:unknown[];receipt:(signature:string,text:string)=>ReactNode}){
 const s=buySignals(events,mint,launches,referenceWallets);
 const show=(row:Event)=><span key={row.signature}>{receipt(row.signature,row.wallet.slice(0,6)+'… · slot '+row.slot)}{' '}</span>;
 return <section className="term-panel"><h3>Buying patterns</h3><p className="term-muted">Observed swaps in this sample. Each link opens a trade receipt.</p>
 <h4>Clustered buying</h4><p>{s.cluster.length?s.cluster.length+' wallets bought within four slots. Timing alone leaves coordination open.':'No two distinct buyers within four slots.'}</p>{s.cluster.map(show)}
 <h4>Early buying</h4><p>{s.launch?s.early.length+' buys within 150 slots of the witnessed launch.':'Launch transaction unavailable in this sample.'}</p>{s.early.slice(0,5).map(show)}
 <h4>Rebuying</h4><p>{s.rebuys.length} observed sale-to-buy sequences.</p>{s.rebuys.slice(0,5).map(({sale,buy}:{sale:Event;buy:Event})=><p key={buy.signature}>{receipt(sale.signature,'Sale')} → {receipt(buy.signature,'Rebuy')}</p>)}
 <h4>KOL buying</h4><p>{s.kol.length} buys matched the sourced trader directory.</p>{s.kol.slice(0,5).map(({label,buy}:{label:{name:string;sourceUrl:string};buy:Event})=><p key={buy.signature}><a href={label.sourceUrl} target="_blank" rel="noreferrer">{label.name} · directory label</a> · {show(buy)}</p>)}</section>;
}
