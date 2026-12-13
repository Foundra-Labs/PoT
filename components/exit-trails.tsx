'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, GitBranch, Loader2 } from 'lucide-react';
import ExitWeb from './exit-web';
import { EXIT_MANUAL_LIMIT, EXIT_PAGE_SIZE, EXIT_ROUTE_LIMIT } from '@/lib/proof/exit-trails.mjs';

type Transfer = { slot?: number; signature: string; source: string; amount: number; time: string; priorDestinationBalance?: number | null };
type Sale = {
  signature: string; slot?: number; amount: number; time: string; delay: number; venue: string; status: string;
  quote: { amount: number; asset: string } | null;
};
type Check = { status: string; decoded: number; capped: boolean; open: boolean;
  from: number; through: number; at: number; returned?: number; coverageNote?: string; historyScope?: string; historySignatures?: number | null; sampledThrough?: number | null };
type Anchor = { sales: Sale[]; hidden: number; check: Check | null; targetable: boolean };
export type ExitTrailRoute = Anchor & {
  id: string; mint: string; recipient: string; transfers: Transfer[]; preferred: string; anchors: Record<string, Anchor>;
};
type Scan = { at: string; from: number; batch?: boolean; manualChecks?: number; source: { description?: string; available: boolean; decoded: number; capped: boolean } };
type Props = {
  routes: ExitTrailRoute[]; scan?: Scan; historical?: boolean; individualOnly?: boolean; busy: boolean; checking: boolean; canCheck: boolean; filtersActive: boolean; error: string;
  symbol: (mint:string)=>string;
  wallet: (address: string) => ReactNode; token: (mint: string) => ReactNode;
  receipt: (signature: string, label: string) => ReactNode; formatAmount: (amount: number) => string;
  renderReceipt?: (route: ExitTrailRoute, selectedSignature: string) => ReactNode;
  onCheck: (routeId?: string, transferSignature?: string) => void; onIgnore: (signature: string) => void;
};

const timeLabel = (time: string) => new Date(time).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });

function delayLabel(seconds: number) {
  if (seconds === 0) return 'Same second';
  if (seconds < 60) return seconds + 's later';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm later';
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return hours + 'h' + (minutes ? ' ' + minutes + 'm' : '') + ' later';
}

function routeStatus(route: ExitTrailRoute, scan?: Scan) {
  if (route.sales.some(sale => sale.status === 'observed')) return { label: 'Sale observed', tone: 'observed' };
  if (route.sales.length) return { label: 'Swap inferred', tone: 'inferred' };
  if (route.hidden) return { label: 'Sale receipts hidden', tone: 'unknown' };
  if (route.check?.status === 'unavailable') return { label: 'Recipient history unavailable', tone: 'unknown' };
  if (route.check?.historyScope === 'destination-account' || route.check?.historyScope === 'recipient-address' || route.check?.capped || (route.check?.returned ?? 0) > (route.check?.decoded ?? 0)) return { label: 'Partial history · no match', tone: 'unknown' };
  if (route.check) return { label: 'No sale found in sample', tone: 'unknown' };
  if (scan && Date.parse(route.transfers[0].time) < scan.from * 1000) return { label: 'Older transfer', tone: 'unknown' };
  return { label: 'Recipient not checked', tone: 'unknown' };
}

export default function ExitTrails({ routes, scan, historical, individualOnly, busy, checking, canCheck, filtersActive, error, symbol, wallet, token, receipt, formatAmount, onCheck, onIgnore, renderReceipt }: Props) {
  const [evidence, setEvidence] = useState('all');
  const [sort, setSort] = useState('case');
  const groups = [
    ['all', 'All trails'], ['observed', 'Observed sales'], ['inferred', 'Inferred swaps'], ['unchecked', 'Unchecked recipients']
  ];
  const [selected, setSelected] = useState<Record<string, string>>({});
  const selectedRoutes = routes.map(route => {
    const signature = selected[route.id];
    const active = route.anchors[signature] ? signature : route.preferred;
    const transfer = route.transfers.find(row => row.signature === active)!;
    return { ...route, ...route.anchors[active], transfers: [transfer, ...route.transfers.filter(row => row !== transfer)] };
  });
  const shown = selectedRoutes.filter(route => evidence === 'all' || (evidence === 'unchecked'
    ? !route.check && !route.sales.length && route.targetable : routeStatus(route, scan).tone === evidence));
  const fastest = (route: ExitTrailRoute) => route.sales.reduce((best, sale) => Math.min(best, sale.delay), Infinity);
  if (sort === 'speed') shown.sort((a, b) => fastest(a) - fastest(b));
  if (sort === 'receipts') shown.sort((a, b) => b.sales.length - a.sales.length);
  const [limit, setLimit] = useState(8);
  const [activeRoute, setActiveRoute] = useState('');
  const activeCard = useRef<HTMLElement>(null);
  const atLimit = (scan?.manualChecks || 0) >= EXIT_MANUAL_LIMIT;
  const matches = selectedRoutes.filter(route => route.sales.length).length;
  const checked = selectedRoutes.filter(route => route.check?.status === 'checked').length;
  const unavailable = selectedRoutes.filter(route => route.check?.status === 'unavailable').length;
  useEffect(() => {
    if (activeRoute && !checking) activeCard.current?.scrollIntoView({ block: 'nearest' });
  }, [activeRoute, checking]);

  function receiptActions(signature: string, label: string) {
    return <div className='exit-receipt'>
      {receipt(signature, label)}
      <button className='term-text' onClick={() => onIgnore(signature)} aria-label={'Ignore ' + label.toLowerCase() + ' ' + signature}>Ignore</button>
    </div>;
  }

  return <section className='term-panel exit-trails' aria-label='Exit trails'>
    <header className='term-panel-title'>
      <div>
        <span className='term-kicker'><GitBranch size={14}/> RECIPIENT ACTIVITY</span>
        <h3>Investigate side-wallet exits</h3>
        <p>See whether the receiving wallet sold the same token within 24 hours.</p>
      </div>
      {canCheck && !individualOnly && <button className='primary-button' onClick={() => { setActiveRoute(''); onCheck(); }} disabled={busy}>
        {checking && !activeRoute ? <><Loader2 className='spin' size={16}/> Checking recipients…</> : <>{scan && scan.batch !== false ? 'Check again' : 'Check recipients'}<ArrowRight size={16}/></>}
      </button>}
    </header>
    <ExitWeb routes={routes} symbol={symbol}/>
    {error && (!activeRoute || !routes.some(route => route.id === activeRoute)) && <p className='term-alert' role='alert'>{error}</p>}
    {canCheck && !individualOnly && <p className='term-muted'>The batch checks up to {EXIT_ROUTE_LIMIT} recipient-and-token pairs from the last 7 days. Each starts at the newest transfer for that pair. Select an earlier transfer for its own 24-hour check. Each check reads up to {EXIT_PAGE_SIZE} finalized recipient transactions.</p>}
    {scan && <div className='exit-scan-summary' aria-live='polite'>
      <span><strong>{matches}</strong> with later sells</span><span><strong>{checked}</strong> checked</span>
      {unavailable > 0 && <span><strong>{unavailable}</strong> unavailable</span>}
      <small>Transfer scan {timeLabel(scan.at)}</small>
    </div>}
    {scan?.source.description && <p className='term-muted'>{scan.source.description}</p>}
    {scan && !scan.source.description && !scan.source.available && <p className='term-muted'>The outgoing history read was unavailable. These transfers come from the wallet case’s existing receipts.</p>}
    {scan?.source.capped && !scan.source.description && <p className='term-muted'>The outgoing history reached its page limit at {scan.source.decoded} transactions. Older sends may be missing.</p>}
    {atLimit && <p className='term-muted'>This case has reached its individual check limit. Run a fresh wallet case to continue.</p>}
    {!canCheck && !historical && <p className='term-muted'>Reopen the live wallet case to check recipient history.</p>}
    {!routes.length && <div className='exit-empty'>
      <strong>{filtersActive ? 'No transfers match the current filters' : 'No direct token sends found in the sample'}</strong>
      <p className='term-muted'>{filtersActive ? 'Show sends and select all assets to broaden the view.' : scan ? 'This view uses signed token transfers with both wallet addresses resolved from the receipt.' : 'Check recipients to look for additional outgoing transfers.'}</p>
    </div>}
    {!historical && !!routes.length && <div className="trail-filters" role="group" aria-label="Filter exit evidence">{groups.map(([id,label]) =>
      <button key={id} className="outline-button" aria-pressed={id === evidence} onClick={() => { setEvidence(id); setLimit(8); }}>{label}</button>)}</div>}
    {!historical && !!routes.length && <label className="trail-sort">Sort trails <select value={sort} onChange={event => { setSort(event.target.value); setLimit(8); }}>
      <option value="case">Case order</option><option value="speed">Fastest later sale</option><option value="receipts">Most sale receipts</option></select></label>}
    {!historical && !!routes.length && <p className="term-muted" role="status">{shown.length} matching {shown.length === 1 ? 'trail' : 'trails'} of {routes.length}</p>}
    {shown.slice(0, limit).map(route => {
      const transfer = route.transfers[0], sale = route.sales[0];
      const status = routeStatus(route, scan);
      return <article className='exit-route' key={route.id} ref={route.id === activeRoute ? activeCard : undefined}>
        <div className='exit-route-head'><h4>{token(route.mint)}</h4><span className={'term-tag ' + status.tone}>{status.label}</span></div>
        {route.transfers.length > 1 && <label className='trail-sort'>Start at transfer
          <select value={transfer.signature} onChange={event => {
            setActiveRoute(''); setSelected({ ...selected, [route.id]: event.target.value });
          }}>
            {routes.find(original => original.id === route.id)!.transfers.map(row => <option key={row.signature} value={row.signature}>
              {timeLabel(row.time)} · {formatAmount(row.amount)} tokens · {row.signature.slice(0, 7)}
            </option>)}
          </select>
        </label>}
        {route.sales.length > 0 && <p className='exit-route-foot'>{route.transfers.length} transfer {route.transfers.length === 1 ? 'receipt' : 'receipts'} · {route.sales.length} later sale {route.sales.length === 1 ? 'receipt' : 'receipts'} · Fastest: {delayLabel(fastest(route))}</p>}
        <ol className='exit-steps'>
          <li className='exit-step'>
            <span className='exit-icon' aria-hidden='true'><ArrowDownToLine size={17}/></span>
            <div><span className='exit-step-label'>01 · Token transfer</span>
              <strong>{formatAmount(transfer.amount)} tokens sent</strong>
              <div className='exit-wallets'>{wallet(transfer.source)}<ArrowRight size={13} aria-label='sent to'/>{wallet(route.recipient)}</div>
              <time dateTime={transfer.time}>{timeLabel(transfer.time)}</time>{transfer.slot != null && <span className='term-muted'> · slot {transfer.slot.toLocaleString()}</span>}
              {receiptActions(transfer.signature, 'Transfer receipt')}
            </div>
          </li>
          <li className={'exit-step exit-sale' + (sale ? ' has-sale' : '')}>
            <span className='exit-icon' aria-hidden='true'><ArrowUpRight size={17}/></span>
            <div><span className='exit-step-label'>02 · {sale ? delayLabel(sale.delay) : 'Recipient history'}</span>
              {sale ? <>
                <strong>{formatAmount(sale.amount)} tokens sold{sale.status === 'inferred' ? ' · inferred' : ''}</strong>
                <div className='exit-wallets'>{sale.venue || 'Venue unresolved'}{sale.quote && <span>· {formatAmount(sale.quote.amount)} {sale.quote.asset} received</span>}</div>
                <time dateTime={sale.time}>{timeLabel(sale.time)}</time>{sale.slot != null && <span className='term-muted'> · slot {sale.slot.toLocaleString()}</span>}
                {receiptActions(sale.signature, 'Sale receipt')}
              </> : <strong className='exit-unresolved'>{status.label}</strong>}
            </div>
          </li>
        </ol>
        {transfer.priorDestinationBalance != null && transfer.priorDestinationBalance > 0 && <p className='exit-route-foot'>
          The destination token account already held {formatAmount(transfer.priorDestinationBalance)} tokens before this transaction. A later sale may include those units.
        </p>}
        {route.check && !historical && <p className='exit-route-foot'>
          Requested window {timeLabel(new Date(route.check.from * 1000).toISOString())} – {timeLabel(new Date(route.check.through * 1000).toISOString())}.
          {' '}{route.check.decoded} recipient transactions read{(route.check.returned ?? 0) > route.check.decoded && ' · some returned receipts unavailable'}
          {route.check.capped && ' · page limit reached'}{route.check.capped && route.check.sampledThrough != null &&
            ' · last sampled receipt ' + timeLabel(new Date(route.check.sampledThrough * 1000).toISOString())}
          {route.check.open && ' · 24-hour window still open at check time'}
          {route.check.historyScope && route.check.historyScope !== 'wallet-index' && route.check.status === 'checked' &&
            <><br/>Wallet-wide indexing was unavailable. Sampled the latest {route.check.historySignatures} signatures for the {route.check.historyScope === 'destination-account' ? 'destination token account' : 'recipient address'} and read up to five matching receipts. Other wallet activity may be missing.</>}
        </p>}
        {route.check?.coverageNote && <p className='exit-route-foot'>{route.check.coverageNote}</p>}
        {canCheck && route.targetable && !atLimit && <button className='outline-button exit-more-button' disabled={busy} onClick={() => { setActiveRoute(route.id); onCheck(route.id, transfer.signature); }}>
          {checking && route.id === activeRoute ? 'Checking…' : route.check ? 'Recheck this transfer' : 'Check from this transfer'}
        </button>}
        {renderReceipt?.(route, transfer.signature)}
        {error && route.id === activeRoute && <p className='term-alert' role='alert'>{error}</p>}
        {(route.transfers.length > 1 || route.sales.length > 1) && <details className='exit-more'>
          <summary>More receipts</summary>
          {route.sales.slice(1).map(row => <div key={row.signature}>
            <span>{formatAmount(row.amount)} sold · {delayLabel(row.delay)} · {row.venue} {row.status === 'inferred' && '· inferred'}</span>
            {receiptActions(row.signature, 'Sale receipt')}
          </div>)}
          {route.transfers.slice(1).map(row => <div key={row.signature}>
            <span>{formatAmount(row.amount)} sent · {timeLabel(row.time)}</span>
            {receiptActions(row.signature, 'Transfer receipt')}
          </div>)}
        </details>}
      </article>;
    })}
    {shown.length > limit && <button className='outline-button exit-more-button' onClick={() => setLimit(limit + 8)}>Show more trails</button>}
    <p className='term-muted'>The receipts establish the sequence of activity. Common control and the origin of the sold units remain unverified.</p>
  </section>;
}
