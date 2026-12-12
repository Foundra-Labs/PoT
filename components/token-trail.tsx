'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Search, Copy, ChevronDown, CheckCircle2, Fingerprint, GitBranch, Network } from 'lucide-react';
import { tokenTrail, tokenTrailText } from '@/lib/proof/token-trail.mjs';
import { assessClaim } from '@/lib/proof/cited-claim.mjs';
import { ClaimLine } from './cited-claim';
import { tokenScanBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import BuyerCoverageNote from './buyer-coverage-note';
import { movementDelay, orderTokenMovements } from '@/lib/proof/token-movements.mjs';

import { earlySlotRows, launchBuyerRows, launchObservations } from '@/lib/proof/launch-buyers.mjs';

type Sale = {signature: string; slot: number; delay: number; amount: number; status: string};
type Check = {status: string; open: boolean; capped: boolean; decoded: number; sales: Sale[]};
type Proof = {status:'unknown';reason:string}|{status:'verified';minRaw:string;maxRaw:string;saleRaw:string;account:string;decimals:number;intervening:number};
type Trace = {accounts:number;read:number;capped:number;indexed?:number;fallback?:number;followAccounts?:number;followRead?:number;followCapped?:number;followRecent?:number;candidates:number;decoded:number;transfers:any[];directSales?:any[]};
type Props = {
  deepPanel?:ReactNode;
  checkRecipient?: (transferId:string)=>Promise<Check>;
  checkAmount?: (transferId:string, saleSignature:string)=>Promise<Proof>;
  traceSources?: ()=>Promise<Trace>;
  trace?: Trace;
  ignored:string[]; salesVisible:boolean; mint:string; events:any[]; transfers?:any[]; symbol:string;
  decoded?:number; generatedAt:string; early?:number; recent?:number; filtersActive:boolean;
  opening?:import('@/lib/proof/token-row-evidence').TokenOpeningEvidence|null; launch?:any; positions?:any[]; launchPages?:number;
  funding?:{groups:any[];wallets:string[];unavailable:string[]};
  traceFunding?:()=>Promise<unknown>; fundingAccess?:'checking'|'signin'|'pass'|'allowed'; signIn?:()=>void;
  wallet:(address:string)=>ReactNode; receipt:(signature:string,label:string)=>ReactNode;
  details:(view:'Entries & exits'|'Evidence')=>void; formatAmount:(quantity:number)=>string;
};

function exact(raw:string, decimals:number){
  const full=raw.padStart(decimals+1,'0');
  const whole=(decimals?full.slice(0,-decimals):full).replace(/\B(?=(\d{3})+(?!\d))/g,',');
  const part=decimals?full.slice(-decimals).replace(/0+$/,''):'';
  return whole+(part?'.'+part:'');
}
function proofTitle(proof:Extract<Proof,{status:'verified'}>,symbol:string){
  const lo=exact(proof.minRaw,proof.decimals),hi=exact(proof.maxRaw,proof.decimals);
  if(proof.minRaw===proof.saleRaw&&proof.maxRaw===proof.saleRaw)return 'All '+lo+' '+symbol+' sold came from this transfer.';
  return lo+' to '+hi+' '+symbol+' of the sale can be attributed to this transfer.';
}
const proofKey=(id:string,sig:string)=>id+'|'+sig;

export default function TokenTrail({deepPanel,mint,events,transfers,symbol,decoded,generatedAt,early,recent,filtersActive,ignored,salesVisible,
  checkRecipient,checkAmount,traceSources,trace,opening,launch,positions,launchPages,funding,traceFunding,fundingAccess,signIn,wallet,receipt,details,formatAmount}:Props) {
  const [checks,setChecks]=useState<Record<string,Check>>({}),[proofs,setProofs]=useState<Record<string,Proof>>({});
  const [pending,setPending]=useState(''),[status,setStatus]=useState(''),[fundingStatus,setFundingStatus]=useState(''),[manual,setManual]=useState('');
  const [moreTransfers,setMoreTransfers]=useState(false),[allBuyers,setAllBuyers]=useState(false);
  const result=useMemo(()=>tokenTrail(mint,events,transfers),[mint,events,transfers]);
  const buyerCoverage=useMemo(()=>{
    const times=events.map(event=>Date.parse(event?.time)).filter(time=>Number.isFinite(time));
    return tokenScanBuyerCoverage({
      decoded, generatedAt, eventStart:times.length?Math.min(...times):null, eventEnd:times.length?Math.max(...times):null,
      filtersActive, observedBuyers:result.buyers.length,
      window:'Sampled mint-address transactions. Neither the early nor the recent read is a full mint history.'
        +(early!=null&&recent!=null?' Early reads: '+early+'. Recent reads: '+recent+'.':''),
    });
  },[decoded,generatedAt,filtersActive,early,recent,events,result.buyers.length]);
  const trail=useMemo(()=>{
    const rows=result.movements.map(row=>{
      const extra=salesVisible&&checks[row.transfer.id]?.sales.find(sale=>sale.status==='observed'&&!ignored.includes(sale.signature));
      if(!extra || (row.sale&&row.sale.slot<=extra.slot))return row;
      return {...row,sale:extra};
    });
    return {...result,movements:orderTokenMovements(rows),
      matchedSaleCount:new Set(rows.flatMap(row=>row.sale?[row.sale.signature]:[])).size};
  },[result,checks,salesVisible,ignored]);

  async function run(key:string,fn:()=>Promise<void>){
    if(pending)return;
    setPending(key);const show=key==='funding'?setFundingStatus:setStatus;show('');
    try {await fn();}
    catch(e){show(e instanceof Error?e.message:'The history lookup did not complete.');}
    finally{setPending('');}
  }

  const cluster=useMemo(()=>launchBuyerRows(mint,launch,[...events,...(trace?.directSales||[]).filter(r=>salesVisible&&!ignored.includes(r.signature))],transfers?.filter(r=>!ignored.includes(r.signature))),[mint,launch,events,trace,transfers,salesVisible,ignored]);
  const stats=useMemo(()=>launchObservations(cluster?.rows||[],positions||[],mint),[cluster,positions,mint]);
  const slots=useMemo(()=>earlySlotRows(mint,launch,events),[mint,launch,events]);
  const biggest=Math.max(1,...slots.map(s=>s.wallets));
  const visibleDirect=(trace?.directSales||[]).filter(r=>salesVisible&&!ignored.includes(r.signature));
  const saleReceipts=new Set([...trail.movements.flatMap(r=>r.sale?[r.sale.signature]:[]),...visibleDirect.map(r=>r.signature)]).size;
  const slotCitations=(cluster?.rows||[]).slice(0,3).map(row=>({signature:row.buy?.signature,at:row.buy?.time}));
  const slotClaim=cluster?assessClaim({kind:'trading',subject:'trade',text:cluster.rows.length+' wallets bought in '+(cluster.offset===0?'the creation slot':'slot +'+cluster.offset)+' in this sample.',requestedStatus:'observed',citations:slotCitations}):null;
  const coordinationClaim=cluster?assessClaim({kind:'relationship',subject:'coordination',text:'These wallets coordinated the buys.',citations:slotCitations}):null;
  const openingClaim=opening?assessClaim({kind:'trading',subject:'trade',text:'Supply held by '+opening.buyersFirst10s+' early buyers at ten seconds.',requestedStatus:'observed',citations:[]}):null;
  async function copyEvidence() {
    const excerpts=trail.movements.slice(0,3).flatMap(r=>{
      if(!r.sale)return [];
      const p=proofs[proofKey(r.transfer.id,r.sale.signature)];
      return p?.status==='verified'?[proofTitle(p,symbol)+' Sale receipt: https://explorer.solana.com/tx/'+r.sale.signature]:[];
    });
    const direct=visibleDirect.slice(0,3).map(r=>'Direct holder sale: https://explorer.solana.com/tx/'+r.signature);
    const text=[tokenTrailText(mint,trail,decoded,generatedAt,buyerCoverage.statement),...excerpts,...direct].join('\n');
    try {await navigator.clipboard.writeText(text);setStatus('Evidence copied.');setManual('');}
    catch {setManual(text);setStatus('Select and copy the evidence below.');}
  }
  const headline = openingClaim?.text || slotClaim?.text || (saleReceipts ? 'Later sales appear in the sampled receipts.' : launch ? 'No same-slot group in the sampled buys.' : '');
  const buyTile = stats.observedBuy > 0 ? formatAmount(stats.observedBuy) + ' ' + symbol : '';
  const balanceTile = stats.balanceCount > 0 ? formatAmount(stats.holdings) + ' ' + symbol : '';
  const soldTile = cluster?.sellingWallets ? String(cluster.sellingWallets) : '';
  const showFingerprint = Boolean(headline || buyTile || balanceTile || soldTile || opening || cluster);
  const showTrail = trail.matchedSaleCount > 0 || visibleDirect.length > 0 || Boolean(trace);
  const showFunding = Boolean(funding || stats.shared.length);
  if (!showFingerprint && !showTrail && !showFunding && !deepPanel) return null;
  return <section className="term-panel token-trail trail-brief" aria-labelledby="touch-launch-title">
    {showFingerprint && <section className="touch-launch-hero" aria-labelledby="touch-launch-title">
      <div className="touch-kicker"><Fingerprint size={18} aria-hidden="true"/> Launch fingerprint</div>
      <div className="fingerprint-lead">{(opening||cluster||saleReceipts) ? <strong className="fingerprint-number">{opening?new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:2}).format(opening.supplyShareAt10s):cluster?cluster.rows.length:saleReceipts}</strong> : null}<div>
        {headline && <h3 id="touch-launch-title">{headline}</h3>}
        {opening?<p><a href={opening.sourceUrl} target="_blank" rel="noreferrer">Opening record ↗</a> · PumpData · {new Date(opening.checkedAt*1000).toISOString().slice(0,16).replace('T',' ')} UTC.</p>:null}
        {coordinationClaim&&<ClaimLine claim={coordinationClaim}/>}
      </div></div>
      {cluster&&<p className="cohort-scope">Same-slot sample · {cluster.rows.length} wallets in {cluster.offset===0?'the creation slot':'slot +'+cluster.offset}</p>}
      {(buyTile || balanceTile || soldTile) && <div className="touch-head-stats">
        {buyTile && <div><small>First buys in sampled group</small><strong>{buyTile}</strong></div>}
        {balanceTile && <div><small>Balance of sampled wallets</small><strong>{balanceTile}</strong></div>}
        {soldTile && <div><small>Sampled wallets later seen selling</small><strong>{soldTile}</strong></div>}
      </div>}
      {launch&&<div className="launch-plot"><header><strong>First 25 slots</strong><small>Distinct buyers observed per slot</small></header><div className="slot-bars" role="img" aria-label={'Sampled launch buyers by offset. '+slots.map(s=>'Slot +'+s.offset+': '+s.wallets).join(', ')}>
        {Array.from({length:25},(_,offset)=>{const count=slots.find(s=>s.offset===offset)?.wallets;return <div key={offset} title={'Slot +'+offset+' · '+(count?count+(count===1?' buyer observed':' buyers observed'):'no sampled buy')}><i style={{height:count?Math.max(5,count/biggest*40):2}} data-observed={!!count}/><small>{offset%4===0?'+'+offset:''}</small></div>;})}</div></div>}
      {(launch?.signature || (early!=null && recent!=null)) && <footer><small>{early!=null&&recent!=null ? early+' early + '+recent+' recent transactions sampled' : ''}{launchPages?' · '+launchPages+' early '+(launchPages===1?'page':'pages'):''}</small>{launch?.signature&&receipt(launch.signature,'Creation receipt')}</footer>}
    </section>}
    {deepPanel}
    <div id="touch-launch-wallets" className="touch-launch-anchor"/>
    {cluster&&<section className="launch-board" aria-labelledby="launch-board-title">
      <header><div><span>FIRST 25 SLOTS · SAMPLED RECEIPTS</span><h4 id="launch-board-title">Launch buyers</h4></div><div className="launch-slot">{cluster.offset===0?'Creation slot':'Slot +'+cluster.offset}</div></header>
      <div className="launch-stats"><div><strong>{cluster.rows.length}</strong><small>Same-slot buyers</small></div>{cluster.transferWallets ? <div><strong>{cluster.transferWallets}</strong><small>Later transfers seen</small></div> : null}{cluster.sellingWallets ? <div><strong>{cluster.sellingWallets}</strong><small>Later sellers seen</small></div> : null}</div>
      <p className="trail-coverage">Same-slot buys do not prove a bundle. Each row shows the first receipt found for each action, not totals. A later sale does not prove the wallet sold its launch purchase.</p>
      <ul aria-label="Launch buyer transaction receipts">
        {cluster.rows.slice(0,allBuyers?undefined:5).map(r=><li key={r.wallet}>
          <div className="launch-wallet">{wallet(r.wallet)}{stats.balances.has(r.wallet)&&<small title={'Observed '+stats.balances.get(r.wallet).at}>{formatAmount(stats.balances.get(r.wallet).amount)} {symbol} held at check</small>}</div>
          <div className="launch-cell"><small>Launch buy</small><strong>{formatAmount(r.buy.amount)} {symbol}</strong>{receipt(r.buy.signature,'Buy receipt')}</div>
          <div className="launch-cell"><small>Later transfer</small>{r.transfer?<><strong>{formatAmount(r.transfer.amount)} {symbol}</strong>{receipt(r.transfer.signature,'Transfer receipt')}</>:<span>Not seen</span>}</div>
          <div className="launch-cell"><small>Later sale</small>{r.sale?<><strong>{formatAmount(r.sale.amount)} {symbol}</strong>{receipt(r.sale.signature,'Sale receipt')}</>:<span>Not seen</span>}</div>
        </li>)}
      </ul>
      {cluster.rows.length>5&&<button type="button" className="trail-secondary" aria-expanded={allBuyers} onClick={()=>setAllBuyers(v=>!v)}>{allBuyers?'Show first 5 buyers':'Show all '+cluster.rows.length+' buyers'}</button>}
    </section>}
    {showFunding && <section id="touch-launch-funding" className="touch-funding" aria-labelledby="touch-funding-title">
      <header><div><span className="trail-eyebrow"><Network size={16}/> FUNDING EVIDENCE</span><h4 id="touch-funding-title">Who paid for these wallets?</h4></div>
        {traceFunding&&!funding&&<button type="button" className="trail-secondary" disabled={!!pending} onClick={()=>void run('funding',async()=>{await traceFunding();setFundingStatus('Funding sample checked.');})}>{pending==='funding'?'Checking funding…':'Check pre-buy funding'}</button>}</header>
      {fundingStatus&&<p className="trail-coverage" role="status">{fundingStatus}</p>}
      {stats.shared.slice(0,4).map(g=><div key={g.payer} className="touch-funder"><strong>{wallet(g.payer)} paid fees for buys by {g.wallets} sampled wallets</strong><div>{g.signatures.slice(0,3).map((sig,i)=><span key={sig}>{receipt(sig,'Buy receipt '+(i+1))}</span>)}</div></div>)}
      {funding&&<><p className="trail-coverage">{funding.wallets.length-funding.unavailable.length} of {funding.wallets.length} wallets checked for direct incoming SOL in the 24h before their observed buy. Up to 40 transfers per wallet.</p>
        {funding.groups.length?funding.groups.map(g=><div className="touch-funder" key={g.source}><strong>{wallet(g.source)} sent SOL to {g.wallets.length} sampled buyers</strong>{g.receipts.map((r:any)=><p key={r.id}>{formatAmount(r.amount)} SOL to {wallet(r.destination)} · {receipt(r.signature,'Funding receipt')}</p>)}</div>):<p className="trail-coverage">No shared SOL sender was verified in this sample.</p>}</>}
      <p className="trail-coverage">A shared fee payer can be an exchange. It does not prove common ownership.</p>
    </section>}
    {showTrail && <><div id="touch-recipient-sales" className="touch-launch-anchor"/>
    <header className="trail-brief-header">
      <div><span className="trail-eyebrow"><span/> FINALIZED SOLANA RECEIPTS</span><h3 id="token-trail-title">Token trail</h3>
        {trail.matchedSaleCount > 0 && <p><strong>{trail.matchedSaleCount} later {trail.matchedSaleCount===1?'sale':'sales'} found.</strong></p>}
      </div>
      <div className="token-trail-tools">
        {traceSources&&!trace&&<button type="button" className="trail-primary" disabled={!!pending}
          onClick={()=>void run('sources',async()=>{const r=await traceSources();const count=r.transfers.length+(r.directSales?.length||0);setStatus(count?count+' additional movements documented.':r.capped||r.followCapped||(r.followRead??0)<(r.followAccounts??0)||r.read<r.accounts||r.fallback||r.decoded<r.candidates||!r.accounts?'No additional movements verified. Coverage was limited.':'No additional movements in the scanned window.');})}>
          <Search size={15}/>{pending==='sources'?'Checking token accounts…':'Trace early holders'}</button>}
        {(trail.buyCount>0||trail.movements.length>0||!!trace?.directSales?.length)&&<button type="button" className="trail-secondary" onClick={()=>void copyEvidence()}><Copy size={15}/>Copy evidence</button>}
      </div>
    </header>
    <div className="trail-metrics" aria-label="Sample summary">
      <div><strong title={buyerCoverage.countLabel}>{trail.buyers.length}</strong><small>{buyerCoverage.complete?'Buying wallets':'Buying wallets in this sample'}</small></div>
      <div><strong>{trail.movements.length}</strong><small>Transfers</small></div>
      <div><strong>{saleReceipts}</strong><small>Sale receipts found</small></div>
    </div>
    <BuyerCoverageNote className="trail-coverage" coverage={buyerCoverage} status={decoded==null&&!events.length?'empty':'ready'} />
    {trace && <p className="trail-coverage"><strong>Early holder trace:</strong> {trace.indexed??0} of {trace.accounts} sampled accounts searched from launch or first buy · {trace.decoded} of {trace.candidates} new receipts decoded · {trace.transfers.length} transfers and {trace.directSales?.length||0} direct sales found.
      {typeof trace.followRead==='number'&&' After 3 minutes, '+trace.followRead+' of '+trace.followAccounts+' selected accounts sampled through the first 24h from their anchor.'}{!!trace.followRecent&&' Later receipts were also sampled for '+trace.followRecent+' accounts from recent signature pages.'}{!!trace.followCapped&&' Some 24h samples hit the scan limit.'}{!!trace.fallback&&' '+trace.fallback+' accounts had recent history only.'}{!!trace.capped&&' Some account histories hit the scan limit.'}{trace.read<trace.accounts&&' Some accounts could not be read.'}{!trace.accounts&&' No eligible holder anchors were found.'}</p>}
    {!!visibleDirect.length&&<details className="trail-drawer"><summary>Early holders who sold directly <ChevronDown size={15}/></summary>
      <p className="trail-coverage">These wallets sold directly into a trading venue. These are not wallet handoffs.</p>
      {visibleDirect.slice(0,12).map(r=><div className="trail-buyer" key={r.signature+':'+r.wallet}>
        {wallet(r.wallet)} <span>{formatAmount(r.amount)} {symbol} · {r.venue||'observed swap'}</span>{receipt(r.signature,'Sale receipt')}</div>)}</details>}
    <p role="status" className="trail-coverage">{status}</p>
    {manual&&<textarea className="token-trail-copy" aria-label="Evidence summary to copy" readOnly value={manual} onFocus={e=>e.currentTarget.select()}/>}
    {trail.movements.length>0&&<div className="trail-stack" aria-label="Transfer and sale evidence">
      {trail.movements.slice(0,moreTransfers?15:3).map(({transfer,sale}:any)=>{
        const check=checks[transfer.id],key=sale?proofKey(transfer.id,sale.signature):'';
        const proof=proofs[key],saleAmount=Boolean(sale&&checkAmount);
        return <article className="trail-receipt-card" key={transfer.id}>
          <header><span className="trail-chip"><GitBranch size={13}/>{sale?'Transfer followed by sale':'Transfer observed'}</span>
            {transfer.relayAccount?<small>Forwarded through a temporary token account</small>:transfer.discovery==='source-account'&&<small>Recovered from token account</small>}</header>
          <div className="trail-steps">
            <div><small>01 · TRANSFER</small><strong>{formatAmount(transfer.amount)} {symbol}</strong>
              <div className="movement-path">{wallet(transfer.source)}{transfer.relayAccount&&<><span>→</span><a href={'https://explorer.solana.com/address/'+transfer.relayAccount} target="_blank" rel="noreferrer" title={transfer.relayAccount}>Relay account</a></>}<span aria-label="sent to">→</span>{wallet(transfer.recipient)}</div>
              <span className="trail-link">{receipt(transfer.signature,'Transfer receipt')}</span></div>
            <div><small>02 · RECIPIENT SALE</small>
              {sale?<><strong>{formatAmount(sale.amount)} {symbol}</strong>
                <span>{movementDelay(sale.delay)}{sale.slot>transfer.slot?' · '+(sale.slot-transfer.slot)+' slots apart':''}</span>
                <span className="trail-link">{receipt(sale.signature,'Sale receipt')}</span></>:
                <span>{check?.status==='checked'?'No sale found in the checked sample.':'No sale in the first read.'}</span>}
            </div>
          </div>
          {proof?.status==='verified'&&<p className="trail-proof"><CheckCircle2 size={16}/><span><strong>{proofTitle(proof,symbol)}</strong>
            <small>{proof.minRaw==='0'?'The recipient could have sold entirely from other holdings. ':''}Account balances checked across {proof.intervening} intervening successful {proof.intervening===1?'transaction':'transactions'}.</small></span></p>}
          {proof?.status==='unknown'&&<p className="trail-coverage"><strong>Amount not verified.</strong> {proof.reason}</p>}
          {check&&<p className="trail-coverage">{check.status!=='checked'?'Recipient history unavailable.':check.decoded+' recipient transactions decoded'+(check.capped?' · capped sample':'')+(check.open?' · 24h window still open':'')+'.'}</p>}
          <div className="trail-card-actions">
            {saleAmount&&!proof&&<button className="trail-secondary" type="button" disabled={!!pending} onClick={()=>void run(key,async()=>{const p=await checkAmount!(transfer.id,sale.signature);setProofs(prev=>({...prev,[key]:p}));})}>{pending===key?'Reconciling balances…':'Verify sale amount'}</button>}
            {!sale&&salesVisible&&checkRecipient&&(!check||check.status!=='checked'||check.open)&&<button className="trail-secondary" type="button" disabled={!!pending}
              onClick={()=>void run(transfer.id,async()=>{const c=await checkRecipient(transfer.id);setChecks(prev=>({...prev,[transfer.id]:c}));})}>
                {pending===transfer.id?'Reading recipient history…':check?'Recheck recipient':'Check recipient'}</button>}
          </div>
        </article>})}
      {trail.movements.length>3&&<button type="button" className="trail-secondary trail-more" aria-expanded={moreTransfers} onClick={()=>setMoreTransfers(!moreTransfers)}>
        {moreTransfers?'Show fewer transfers':'Show up to 15 transfers'}<ChevronDown size={15}/></button>}
    </div>}
    <details className="trail-drawer"><summary>Buyers and scan coverage <ChevronDown size={15}/></summary>
      <p className="trail-coverage">{decoded==null?'Main transactions were not counted':decoded+' main transactions decoded'}{early!=null&&recent!=null?' · '+early+' early / '+recent+' recent window reads':''}{filtersActive?' · filters applied':''}. Neither sample is a full mint history.</p>
      {trail.buyers.slice(0,5).map(({first,count,quantity})=><div className="trail-buyer" key={first.wallet}>
        {wallet(first.wallet)} <span>{formatAmount(quantity)} {symbol} · {count} {count===1?'buy':'buys'}</span>{receipt(first.signature,'Buy receipt')}</div>)}
      {!trail.buyers.length&&<p className="trail-coverage">No observed buys in this sample.</p>}
      {trail.buyers.length>5&&<button type="button" className="term-text" onClick={()=>details('Entries & exits')}>See all sampled positions</button>}
    </details></>}
  </section>;
}
