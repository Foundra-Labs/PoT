'use client';

import { useEffect, useState } from 'react';
import type { ReportChain } from '@/lib/proof/mint-reports';
import type { SocialEvidence } from '@/lib/proof/mint-investigation';
import type { GrokEvidenceSummary } from '@/lib/proof/x-evidence';
import { buyerMethodologyText, formatSpend } from '@/lib/proof/buyer-evidence.mjs';
import { ensureBuyerCoverage } from '@/lib/proof/buyer-coverage.mjs';
import BuyerCoverageNote from '@/components/buyer-coverage-note';
import { tokenXLinks } from '@/lib/proof/token-overview.mjs';
import XEvidenceTable from '@/components/x-evidence-table';
import { ClaimLine } from '@/components/cited-claim';
import { assessClaim, guardModelClaims } from '@/lib/proof/cited-claim.mjs';
import WalletTimelinePanel, { timelineAnchor } from './wallet-timelines';
import BuyerOverlapPanel, { WalletLink } from './buyer-overlap';
import styles from './report.module.css';

type Report = {chain:ReportChain; social?:SocialEvidence|null; grok?:{status:string;gap?:string;model?:string}|null; xSummary?:GrokEvidenceSummary|null; savedAt?:string};
type Reply = {report:Report; id?:string; services?:{x:boolean;grok:boolean}};
type Action = 'save' | 'investigate' | 'ticker';
const api = '/api/mint-investigation';

function utc(value: string) {
  return new Date(value).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}
const txLink = (signature: string) => 'https://solscan.io/tx/' + signature;
const mintLink = (mint: string) => 'https://solscan.io/token/' + mint;
const coverage = {complete:'Complete search window', limited:'Partial results', unavailable:'Unavailable', skipped:'Skipped'} as const;

async function getReply(request: Promise<Response>) {
  const response = await request;
  const data = await response.json() as Reply & {error?: string};
  if (!response.ok) throw Error(data.error ?? 'The evidence could not be opened.');
  return data;
}

export default function MintInvestigation({ mint, sample, reportId }: {mint?:string;sample?:string;reportId?:string}) {
  const [data, setData] = useState<Reply>();
  const [busy, setBusy] = useState<Action>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [paywall, setPaywall] = useState(false);
  useEffect(() => {
    if (!mint && !reportId) return;
    const controller = new AbortController();
    const params: Record<string,string> = reportId ? {report:reportId} : {mint:mint ?? '', sample:sample ?? ''};
    getReply(fetch(api + '?' + new URLSearchParams(params), {signal:controller.signal}))
      .then(reply => {setData(reply); if(reply.id)setShareUrl(location.origin + '/mint-investigation?report=' + reply.id);})
      .catch(cause => {if (!controller.signal.aborted) setError(cause.message);});
    return () => controller.abort();
  }, [mint, sample, reportId]);

  if (!mint && !reportId) return <main className={styles.report}>
    <nav aria-label="Investigation navigation"><a href="/">Home</a><a href="/?view=terminal">Token report</a></nav>
    <header className={styles.panel}>
      <h1>Buyer overlap</h1>
      <p>Paste a mint in the search. Shared buyers and each wallet timeline appear on that report.</p>
      <p><a href="/mint-investigation?report=abr">Open the ABR sample</a></p>
    </header>
  </main>;

  async function act(action: Action) {
    setBusy(action); setError(''); setCopied(false); setPaywall(false);
    try {
      const response = await fetch(api, {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action, mint, sample:Number(sample)}), signal:AbortSignal.timeout(48000)});
      if (response.status === 401 || response.status === 402) setPaywall(true);
      const result = await getReply(Promise.resolve(response));
      setData(current => ({ ...result, services:current?.services }));
      setShareUrl(location.origin + '/mint-investigation?report=' + result.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The report could not be prepared.'); }
    finally { setBusy(undefined); }
  }

  const report = data?.report;
  const chain = report?.chain;
  const social = report?.social;
  const xLink = chain && tokenXLinks(chain.mint, chain.symbol)?.mint;
  return <main className={styles.report}>
    <nav aria-label="Investigation navigation"><a href="/">Home</a><a href="/?view=rankings">Holders</a><a href="#buyer-overlap">Buyer overlap</a><a href="#wallet-timelines">Wallet timeline</a></nav>
    {error && <p className={styles.alert} role="alert">{error} {paywall && <a href="/?view=account">Open account</a>}</p>}
    {!chain ? (!error && <p role="status">Opening finalized buyer evidence…</p>) : <>
      <header className={styles.panel}>
        <p className={styles.meta}>Solana · {reportId==='abr'?'ABR benchmark':'Buyer sample'} · {utc(chain.observedAt)}</p>
        <h1>{chain.name || chain.symbol || 'Mint investigation'}</h1>
        <a className={styles.address} href={mintLink(chain.mint)} target="_blank" rel="noreferrer">{chain.mint}</a>
        <p><strong>{chain.buyers} {ensureBuyerCoverage(chain).countLabel.toLowerCase()}</strong> · {chain.buys} {chain.buys===1?'buy':'buys'} · {chain.sells} {chain.sells===1?'sell':'sells'}</p>
        <BuyerCoverageNote className={styles.meta} coverage={ensureBuyerCoverage(chain)} />
        <h2>Observed quote spend</h2>
        {chain.spend.amounts.length ? <dl className={styles.spend}>{chain.spend.amounts.map(value=><div key={value.asset}>
          <dt>{value.asset}</dt><dd><strong>{formatSpend(value.total)} {value.asset}</strong></dd>
          <dd>Median {formatSpend(value.median)} per covered buyer · Largest buyer {(value.biggestShare * 100).toFixed(1)}% of observed {value.asset}</dd>
          <dd>{value.buys} of {chain.buys} buys · {value.buyers} of {chain.buyers} buyers</dd>
        </div>)}</dl> : <p>Spend unknown.</p>}
        {chain.spend.unknown > 0 && <p>{chain.spend.unknown} of {chain.buys} buys have unknown spend.</p>}
        <details><summary>Sample slots, methodology and buyer receipts</summary>
          <p>{chain.slots.length} of {chain.requested} returned slots sampled · {chain.methodology}</p>
          <p className={styles.address}>{chain.slots.join(', ')}</p><p>{buyerMethodologyText}</p>
          <ul>{chain.trades.map(trade=><li key={trade.signature + trade.wallet}>
            <a href={txLink(trade.signature)} target="_blank" rel="noreferrer">Buy transaction · slot {trade.slot}</a>
            <small><WalletLink wallet={trade.wallet}/>{chain.timelines && <> · <a href={'#' + timelineAnchor(trade.wallet)}>Wallet timeline</a></>}</small>
            <small>{trade.quote ? formatSpend(trade.quote.amount) + ' ' + trade.quote.asset : 'Spend unknown'}</small>
          </li>)}</ul>
        </details>
      </header>
      <WalletTimelinePanel history={chain.timelines}/>
      <BuyerOverlapPanel overlap={chain.overlap} slots={chain.slots.length}/>
      <section className={styles.panel}>
        <h2>Post claims and chain evidence</h2>
        {!reportId && data?.services?.x && <div className={styles.actions}>
          {!social && <button disabled={!!busy} onClick={()=>void act('investigate')}>Investigate this mint</button>}
          {social && chain.symbol && social.summary.tickerCoverage === 'skipped' &&
            <button disabled={!!busy} onClick={()=>void act('ticker')}>Check ticker collisions</button>}
        </div>}
        {!social && <p>{reportId ? 'This link contains the saved buyer sample.' :
          data?.services?.x ? 'An active Pro pass includes recent posts, mint matching and linked transaction checks.' :
          'Live X research is disconnected.'} {xLink && <a href={xLink} target="_blank" rel="noreferrer">Search exact mint on X</a>}</p>}
        {social && <>
          <p><strong>{social.summary.exactCount === null ? 'Exact count unknown' : social.summary.exactCount + (social.summary.exactCoverage === 'complete' ? '' : '+') + ' exact-mint posts'}</strong>
            {' · '}{coverage[social.summary.exactCoverage]}{social.summary.stale ? ' · Last saved search' : ''}</p>
          {social.evidence ? <XEvidenceTable table={social.evidence} summary={report?.xSummary}/> : <>
            {social.from && social.to && <p>{utc(social.from)} to {utc(social.to)}</p>}
            {social.summary.latestExactAt && <p>Last exact match <a href={social.summary.latestExactUrl ?? undefined} target="_blank" rel="noreferrer">{utc(social.summary.latestExactAt)}</a></p>}
            <EvidenceRows rows={social.rows.filter(row=>row.match==='address')}/>
            {social.cashtag && <details>
              <summary>{social.cashtag} ticker collisions · {coverage[social.summary.tickerCoverage]}</summary>
              {social.tickerFrom && social.tickerTo && <p>{utc(social.tickerFrom)} to {utc(social.tickerTo)}{social.tickerStale ? ' · Last saved search' : ''}</p>}
              <p>{social.collisions === null ? 'Other Solana mints could not be checked.' :
                social.collisions.length ? 'Other mints with this ticker in the market search:' : 'No other exact ticker matches returned in the market search.'}</p>
              {!!social.collisions?.length && <ul>{social.collisions.map(address=><li key={address}><a className={styles.address} href={mintLink(address)} target="_blank" rel="noreferrer">{address}</a></li>)}</ul>}
              <EvidenceRows rows={social.rows.filter(row=>row.match==='cashtag')}/>
            </details>}
          </>}
          {report?.grok?.gap && <p><strong>Grok follow-up</strong> · {report.grok.gap}</p>}
          {report?.grok && !report.grok.gap && <p>Grok follow-up unavailable.</p>}
        </>}
      </section>
      <footer className={styles.panel}>
        {busy && <p role="status">{busy==='save'?'Saving report…':'Checking sources…'}</p>}
        {report?.savedAt && <p className={styles.meta}>Report saved {utc(report.savedAt)}</p>}
        {shareUrl ? <div className={styles.actions}>
          <a href={shareUrl}>Open shareable report</a>
          <button onClick={async()=>{try{await navigator.clipboard.writeText(shareUrl);setCopied(true);}catch{setError('Open the shareable report and copy its address.');}}}>{copied?'Copied':'Copy report link'}</button>
          <button type="button" onClick={() => { if (report) downloadReport(report); }}>Download JSON</button>
        </div> : <button disabled={!!busy} onClick={()=>void act('save')}>Save buyer snapshot</button>}
      </footer>
    </>}
  </main>;
}

function downloadReport(report: Report) {
  const buyerCoverage = ensureBuyerCoverage(report.chain);
  const rows = report.social?.evidence?.rows || [];
  const times = Object.fromEntries(rows.flatMap(row => [[row.url, row.createdAt], ...(row.link?.signature ? [[row.link.signature, row.createdAt] as const] : [])]));
  const xSummary = report.xSummary?.status === 'available' ? { ...report.xSummary, summary: guardModelClaims(report.xSummary.summary, {
    allowedPosts: rows.map(row => row.url), allowedSignatures: rows.flatMap(row => row.link?.signature ? [row.link.signature] : []), citationTimes: times,
  }).text } : report.xSummary;
  const payload = { format: 'proof-of-touch-mint-investigation/1', note: 'Buyer sample and X post evidence. Unverified rows have no on-chain link. Cashtag collisions are not identity claims. Unique-buyer counts include the sample size, covered window, and partial-coverage flag. Trading and social sentences without a post or transaction citation are omitted from the summary.', report: { ...report, xSummary, chain: { ...report.chain, buyerCoverage } } };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'POT-mint-' + report.chain.mint.slice(0, 8) + '.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function EvidenceRows({rows}:{rows:SocialEvidence['rows']}) {
  if (!rows.length) return null;
  return <ul className={styles.evidence}>{rows.map(row=>{
    const matched = row.verification.startsWith('Finalized trade matches');
    const claim = assessClaim({
      kind: matched ? 'trading' : 'social', subject: matched ? 'trade' : 'post',
      text: matched ? row.claim : row.verification, requestedStatus: matched ? 'observed' : 'unknown',
      citations: [{ postUrl: 'https://x.com/i/web/status/' + row.id, signature: row.signature || null, at: row.at }],
    });
    return <li key={row.id}>
      <ClaimLine claim={claim}/>
      <a href={'https://x.com/i/web/status/' + row.id} target="_blank" rel="noreferrer">X · {utc(row.at)}</a>
      <p>{row.verification} {row.signature && <a href={txLink(row.signature)} target="_blank" rel="noreferrer">Open transaction</a>}</p>
    </li>;
  })}</ul>;
}
