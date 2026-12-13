'use client';

import { useEffect, useState } from 'react';
import { Activity, ChevronDown, Flag } from 'lucide-react';
import TokenIcon from './token-icon';
import { lookupHref } from '@/lib/proof/lookup-links.mjs';

type FlagRow = {
  token?: { name?: string; symbol?: string; icon?: string };
  transfer: { signature: string; mint: string; source: string; recipient: string; amount: number; priorDestinationBalance: number | null };
  sale: { id: string; signature: string; amount: number; time: string; delay: number; venue: string; after?: number };
};
type Feed = { latestAttempt: number | null; latestDataAt: number | null; status: string; refreshing: boolean;
  receipts: number; checked: number; sales: number; fast: number; emptied: number; recipients: number; pairs: number; flags: FlagRow[] };
const short = (address: string) => address.slice(0, 5) + '…' + address.slice(-4);
const clock = (value: number | string) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const quantity = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 });
function delay(seconds: number) {
  if (!seconds) return 'in the same recorded second';
  if (seconds < 60) return seconds + 's after transfer';
  return (seconds < 3600 ? Math.floor(seconds / 60) + 'm' : (seconds / 3600).toFixed(1) + 'h') + ' after transfer';
}

export default function LiveExitFlags() {
  const [data, setData] = useState<Feed>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true, loading = false;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!active || loading || document.hidden) return;
      clearTimeout(timer);
      loading = true;
      let retry = 60000;
      try {
        const response = await fetch('/api/exit-flags', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw Error();
        const next: Feed = await response.json();
        if (next.refreshing) retry = 10000;
        if (active) { setData(next); setError(false); }
      } catch { if (active) setError(true); }
      finally { loading = false; if (active) timer = setTimeout(refresh, retry); }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => { active = false; clearTimeout(timer); controller.abort(); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  const usable = !!data?.latestDataAt;
  const status = error || data?.status === 'unavailable' ? 'Feed unavailable' : !data || data.status === 'starting' ? 'Checking Solana…' :
    data.refreshing ? 'Updating sample…' : data.status === 'partial' ? 'Partial sample' : 'Live sample';
  return <section className='term-panel live-exits' aria-labelledby='live-exits-title'>
    <header className='term-panel-title'><div><h2 id='live-exits-title'>Recipient exit alerts</h2>
      <p className='term-muted'>Solana · Transfers followed by a recipient sale in the past hour</p></div>
      <span className='evidence-chip' role='status'><Activity size={14}/> {status}</span></header>
    <dl className='exit-live-metrics'>{[
      ['Flagged sales', data?.sales], ['Recipient wallets flagged', data?.recipients],
      ['Sold within 60 seconds', data?.fast], ['Balance reached zero', data?.emptied],
    ].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{usable ? value : '—'}</dd></div>)}</dl>
    {usable && data && <p className='term-muted'>{data.receipts} market receipts sampled · {data.checked} sales checked for a preceding transfer</p>}
    {!!data?.flags.length && <div className='exit-live-list'>{data.flags.map(({ token, transfer, sale }) => {
      const label = token?.name || token?.symbol || short(transfer.mint);
      return <details key={transfer.signature + sale.id}>
        <summary><Flag size={15}/><TokenIcon mint={transfer.mint} label={label} url={token?.icon} size={24}/>
          <strong>{label}{token?.symbol && token.symbol !== label ? ' (' + token.symbol + ')' : ''}</strong>
          <span className="movement-route" title={transfer.source + ' → ' + transfer.recipient}>{short(transfer.source)} → {short(transfer.recipient)}</span>
          <span>{quantity.format(transfer.amount)} sent · Sold {delay(sale.delay).toLowerCase()}</span><time dateTime={sale.time}>{clock(sale.time)}</time><ChevronDown size={15}/></summary>
        <p><a href={lookupHref({ kind: 'wallet', address: transfer.source }) ?? undefined}>Sender {short(transfer.source)}</a> sent {quantity.format(transfer.amount)} tokens to <a href={lookupHref({ kind: 'wallet', address: transfer.recipient }) ?? undefined}>recipient {short(transfer.recipient)}</a>.
          {' '}The recipient sold {quantity.format(sale.amount)} on {sale.venue}.</p>
        <p className='term-muted'>{transfer.priorDestinationBalance == null ? 'Prior token-account balance unknown.' :
          'Prior token-account balance: ' + quantity.format(transfer.priorDestinationBalance) + '.'} {sale.after === 0 && 'The observed recipient token balance reached zero.'}</p>
        <div className='workspace-actions'><a href={'https://explorer.solana.com/tx/' + transfer.signature} target='_blank' rel='noreferrer'>Transfer transaction ↗</a>
          <a href={'https://explorer.solana.com/tx/' + sale.signature} target='_blank' rel='noreferrer'>Sale transaction ↗</a>
          <a href={lookupHref({ kind: 'token', address: transfer.mint }) ?? undefined}>Investigate token</a></div>
      </details>;
    })}</div>}
    {usable && data && !data.flags.length && <p className='term-muted'>{data.checked ?
      'No matching transfer appeared in the recipient histories sampled.' : 'No recipient sale histories have been checked in this window.'}</p>}
    {!usable && (error || data?.status === 'unavailable') && <p className='term-muted'>Waiting for a usable finalized sample. Totals are unavailable.</p>}
    {data?.latestDataAt && <p className='term-muted'>Last usable sample {clock(data.latestDataAt)}{data.pairs > data.flags.length && ' · Showing the newest ' + data.flags.length + ' of ' + data.pairs + ' matches'}.</p>}
    <details className='exit-more'><summary>What gets flagged</summary><p>While this panel is open, Proof of Touch samples up to four recent finalized transactions from each of Pump.fun and PumpSwap per minute. For up to three observed sells, it checks up to four previous transactions on a selling token account for a direct transfer in the preceding 24 hours.</p>
      <p>Each sale counts once per recipient and token, even if several transfers precede it. Transaction order establishes the sequence. Wallet ownership and the origin of the units sold require separate evidence.</p></details>
  </section>;
}
