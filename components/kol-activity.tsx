'use client';

import { useEffect, useState } from 'react';
import { Activity, ArrowUpRight, RefreshCw } from 'lucide-react';
import { sortKnown } from '@/lib/proof/list-order.mjs';
import { decode58 } from '@/lib/proof/core.mjs';
import { assessClaim } from '@/lib/proof/cited-claim.mjs';
import type { ScannerToken } from '@/lib/proof/token-scanner';
import type { KolActivityFeed, KolActivityItem } from '@/lib/proof/token-row-evidence';
import TokenBadge from './token-badge';
import PoolChartButton from './pool-chart';
import { TableSizeScope } from './table-size';
import s from './kol-activity.module.css';

type Side = 'all' | 'buy' | 'sell';
type WindowSeconds = 900 | 3600;
type ActivityState = 'available' | 'partial' | 'stale' | 'unavailable';
export type KolActivityProps = {
  activity?: KolActivityFeed;
  tokens?: readonly Pick<ScannerToken, 'network' | 'mint' | 'name' | 'symbol' | 'icon'>[];
  loading?: boolean;
  error?: boolean;
  onRefresh?: () => void;
  compact?: boolean;
  activityHref?: string;
};

const short = (value: string) => value.slice(0, 5) + '…' + value.slice(-4);
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 8_640_000_000_000;
const fullTime = (value: number) => new Date(value * 1000).toISOString().replace('T', ' ').replace(/\.000Z$/, ' UTC').replace(/Z$/, ' UTC');
const https = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url.href;
  } catch { /* Unavailable evidence links remain plain text. */ }
};

/** Filter the provider's dated window. Stale data never fills a current activity feed. */
export function kolActivityView(activity: KolActivityFeed | undefined, side: Side, seconds: WindowSeconds, now: number) {
  const coverage = activity?.coverage;
  const asOf = coverage?.sourceAsOf;
  const checked = coverage?.checkedAt;
  const valid = timestamp(asOf) && timestamp(checked) && asOf <= now + 30 && checked <= now + 30 && asOf <= checked + 30;
  let state: ActivityState = !activity || !valid || coverage?.status === 'unavailable' ? 'unavailable'
    : coverage?.status === 'stale' || now - asOf > 180 || now - checked > 180 ? 'stale'
      : coverage?.status === 'partial' || coverage?.truncated || (coverage?.omitted ?? 0) > 0 || (coverage?.identityMissing ?? 0) > 0 ? 'partial' : 'available';
  const end = valid ? asOf : null;
  const start = end === null ? null : end - seconds;
  const seen = new Set<string>();
  const items = (activity?.items ?? []).filter(item => {
    if (state === 'unavailable' || state === 'stale' || start === null || end === null) return false;
    if (item.checkedAt !== checked || item.sourceAsOf !== asOf) { state = 'partial'; return false; }
    if (!item.id || item.network !== 'solana' || !['buy', 'sell'].includes(item.side) ||
      !timestamp(item.at) || item.at < start || item.at > end || item.at > now + 30) return false;
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return side === 'all' || item.side === side;
  }).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  // A dated but incomplete interval cannot support an unqualified empty result.
  if (state === 'available' && (!timestamp(coverage?.from) || coverage.from > (end! - 3600) || !coverage.cohortSize)) state = 'partial';
  return { items, state, start, end };
}

export function kolRelativeTime(at: number, now: number) {
  const elapsed = Math.floor(now - at);
  if (!timestamp(at)) return '';
  if (elapsed < 0) return 'Clock skew';
  if (elapsed < 60) return elapsed < 5 ? 'Just now' : `${elapsed}s ago`;
  if (elapsed < 3600) return `${Math.floor(elapsed / 60)}m ago`;
  if (elapsed < 86400) return `${Math.floor(elapsed / 3600)}h ago`;
  return `${Math.floor(elapsed / 86400)}d ago`;
}

export function kolTradeSize(sol: unknown) {
  if (typeof sol !== 'number' || !Number.isFinite(sol) || sol <= 0) return 'Size unavailable';
  return `${sol < 0.000001 ? sol.toExponential(2) : sol.toLocaleString('en-US', { maximumFractionDigits: 6 })} SOL`;
}

export function kolTransactionHref(item: Pick<KolActivityItem, 'signature' | 'transactionUrl'>) {
  if (typeof item.signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(item.signature)) return;
  try {
    const decoded = decode58(item.signature);
    if (decoded.length !== 64 || !decoded.some(byte => byte !== 0)) return;
    const canonical = 'https://solscan.io/tx/' + item.signature;
    if (https(item.transactionUrl) === canonical) return canonical;
  } catch { /* A slot/index locator alone is not a transaction signature. */ }
}

function ActivityRow({ item, token, now, compact }: {
  item: KolActivityItem; token?: NonNullable<KolActivityProps['tokens']>[number]; now: number; compact: boolean;
}) {
  const name = token?.symbol || token?.name || short(item.mint);
  const chart = { network: item.network, mint: item.mint, name, icon: token?.icon, restrictBuying: true };
  const tx = kolTransactionHref(item), source = https(item.sourceUrl), labelSource = https(item.kolSourceUrl);
  const claim = assessClaim({
    kind: 'trading', subject: 'trade', text: item.side === 'buy' ? 'Buy reported for this wallet.' : 'Sell reported for this wallet.',
    requestedStatus: 'observed', citations: item.signature ? [{ signature: item.signature, at: item.at }] : [],
  });
  const knownUsd = typeof item.usd === 'number' && Number.isFinite(item.usd) && item.usd > 0;
  return <tr>
    <th scope="row" className={s.walletCell}>
      <a className={s.walletName} href={'/?case=wallet&address=' + encodeURIComponent(item.wallet) + '&review=1'} title={`${item.kolName} · ${item.wallet}`}>
        <span>{item.kolName || short(item.wallet)}</span><ArrowUpRight size={12} aria-hidden="true"/>
      </a>
      <small title={item.wallet}>{short(item.wallet)}{labelSource && <a href={labelSource} target="_blank" rel="noreferrer" aria-label={`Label source for ${item.kolName || item.wallet}`}>Label ↗</a>}</small>
    </th>
    <td><span className={s.side} data-side={claim.asserted ? item.side : 'unverified'} data-claim-status={claim.status}>{claim.asserted ? claim.label + ' · ' + (item.side === 'buy' ? 'Buy' : 'Sell') : 'Unverified'}</span><small>{item.venue === 'curve' ? 'Pump.fun curve' : 'PumpSwap'}</small></td>
    <td><div className={s.token}>
      <div><PoolChartButton target={chart} aria-label={`Open chart for ${name}`}><TokenBadge mint={item.mint} info={{symbol:token?.symbol,name:token?.name,iconUrl:token?.icon}} size={26}/></PoolChartButton>
        <small><a href={'https://solscan.io/token/' + encodeURIComponent(item.mint)} target="_blank" rel="noreferrer" title={item.mint} aria-label={`Exact token contract ${item.mint}`}>{short(item.mint)}</a></small>
      </div>
    </div></td>
    <td className={s.numeric}><strong title={typeof item.sol === 'number' ? `${item.sol} SOL reported by source` : undefined}>{kolTradeSize(item.sol)}</strong>
      {knownUsd && <small title={`${item.usd} USD reported for this trade`}>${item.usd! < 0.01 ? '<0.01' : item.usd!.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })} USD</small>}
    </td>
    <td className={s.numeric}><time dateTime={new Date(item.at * 1000).toISOString()} title={fullTime(item.at)}>{kolRelativeTime(item.at, now)}<small>{compact ? fullTime(item.at).slice(11) : fullTime(item.at)}</small></time></td>
    <td className={s.evidence}>
      <div>{tx && <a href={tx} target="_blank" rel="noreferrer" aria-label={`Transaction for ${item.kolName} ${item.side} of ${name}`}>Tx ↗</a>}{source && <a href={source} target="_blank" rel="noreferrer" aria-label={`Source trade for ${item.kolName} ${item.side} of ${name}`}>Source ↗</a>}</div>
      {!tx && item.slot !== null && item.transactionIndex !== null && <small title={`Slot ${item.slot}, transaction index ${item.transactionIndex}`}>Slot {item.slot} / {item.transactionIndex}</small>}
      {!tx && (item.slot === null || item.transactionIndex === null) && <small>Tx link unavailable</small>}
    </td>
  </tr>;
}

export default function KolActivity({ activity, tokens = [], loading = false, error = false, onRefresh, compact = false, activityHref = '/?view=kols' }: KolActivityProps) {
  const [side, setSide] = useState<Side>('all');
  const [seconds, setSeconds] = useState<WindowSeconds>(3600);
  const [visible,setVisible]=useState(25),[order,setOrder]=useState<'newest'|'oldest'|'size'>('newest');
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const update = () => { if (!document.hidden) setNow(Math.floor(Date.now() / 1000)); };
    const timer = window.setInterval(update, 15000);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, []);
  const view = kolActivityView(activity, compact ? 'all' : side, compact ? 3600 : seconds, now);
  const metadata = new Map(tokens.filter(token => token.network === 'solana').map(token => [token.mint, token]));
  const ordered=compact||order==='newest'?view.items:order==='oldest'?sortKnown(view.items,item=>item.at,'asc'):
    sortKnown(view.items,item=>typeof item.sol==='number'&&item.sol>0?item.sol:null);
  const shown = error ? [] : ordered.slice(0, compact ? 5 : visible), coverage = activity?.coverage;
  const orderLabel=compact||order==='newest'?'newest first':order==='oldest'?'oldest first':'largest SOL trade first';
  const stateLabel = loading ? 'Refreshing' : error ? 'Unavailable' : view.state === 'available' ? 'Current sample' : view.state === 'partial' ? 'Partial sample' : view.state === 'stale' ? 'Stale sample' : 'Unavailable';
  const sample = coverage?.cohortSize ? `${coverage.cohortSize} labelled wallets` : 'Wallet sample unavailable';
  const source = activity?.items.map(item => https(item.sourceUrl)).find(Boolean) || 'https://pumpdata.fun/';
  const empty = loading ? 'Loading recent trades…' : view.state === 'unavailable' || error ? 'Recent trade data is unavailable. Refresh to check the source again.'
    : view.state === 'stale' ? 'Fresh trade data is unavailable. Refresh to load a current source sample.'
      : view.state === 'partial' ? 'No matching trades were returned in this partial sample.' : 'No matching trades observed in this sample window.';
  return <TableSizeScope tableId={compact ? 'kol-activity-compact' : 'kol-activity'}><section className={s.panel} data-compact={compact} aria-labelledby="recent-kol-activity" aria-busy={loading}>
    <header className={s.heading}><div><h2 id="recent-kol-activity"><Activity size={17} aria-hidden="true"/>Recent KOL activity</h2><p>Observed buys and sells · Solana · {sample}</p></div>
      <div className={s.headingActions}>{onRefresh && <button type="button" className={s.refresh} onClick={onRefresh} disabled={loading} aria-label="Refresh recent KOL activity"><RefreshCw size={14} className={loading ? s.spinning : undefined} aria-hidden="true"/>{compact ? <span className={s.srOnly}>Refresh</span> : loading ? 'Refreshing…' : 'Refresh'}</button>}</div>
    </header>
    <div className={s.controls}>
      <span className={s.state} data-state={error ? 'unavailable' : view.state}><i aria-hidden="true"/>{stateLabel}</span>
      {!compact && <><div className={s.segmented} role="group" aria-label="Trade side">{([['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={side === value} onClick={() => { setSide(value); setVisible(25); }}>{label}</button>)}</div>
        <div className={s.segmented} role="group" aria-label="Source window duration">{([900, 3600] as const).map(value => <button key={value} type="button" aria-pressed={seconds === value} onClick={() => { setSeconds(value); setVisible(25); }}>{value === 900 ? '15m' : '1h'}</button>)}</div>
        <label className={s.listSort}>Sort trades <select value={order} onChange={event=>{setOrder(event.target.value as typeof order);setVisible(25);}}>
          <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="size">Largest SOL trade</option>
        </select></label></>}
      <small className={s.order}>Latest source window · {orderLabel}</small>
    </div>
    {(error || view.state === 'stale' || view.state === 'partial') && <p className={s.notice} role="status">{error ? 'The latest refresh failed. Activity rows will return after a successful source check.' : view.state === 'stale' ? 'This sample is more than 3 minutes old or the provider marks it stale. Activity rows are hidden until a fresh check succeeds.' : 'Some trades were not in this sample.'}</p>}
    {shown.length ? <div className={s.scroll} role="region" aria-label="Recent KOL trades. Scroll horizontally for all columns." tabIndex={0}>
      <table className={s.table}><caption className={s.srOnly}>Source-reported trades from a labelled wallet sample, {orderLabel}. Trades do not establish current holdings or profit.</caption>
        <thead><tr><th scope="col" className={s.walletCell}>KOL / wallet</th><th scope="col">Action / venue</th><th scope="col">Token / exact CA</th><th scope="col" className={s.numeric}>Trade size</th><th scope="col" className={s.numeric}>Time</th><th scope="col" className={s.evidence}>Evidence</th></tr></thead>
        <tbody>{shown.map(item => <ActivityRow key={item.id} item={item} token={metadata.get(item.mint)} now={now} compact={compact}/>)}</tbody>
      </table>
    </div> : <p className={s.empty} role="status">{empty}</p>}
    {(!compact && !error && view.items.length > visible) && <div className={s.more}><span>Showing {shown.length} of {view.items.length} matching trades</span><button type="button" onClick={() => setVisible(value => value + 25)}>Show {Math.min(25, view.items.length - visible)} more</button></div>}
    <footer className={s.footer}>
      <div className={s.sourceLine}><a href={source} target="_blank" rel="noreferrer">PumpData trades ↗</a><span>Pump.fun curve + PumpSwap</span>
        {compact && <a className={s.viewAll} href={activityHref}>View activity <ArrowUpRight size={12} aria-hidden="true"/></a>}
      </div>
      <div className={s.clocks}><span>Source as of {timestamp(coverage?.sourceAsOf) ? <time dateTime={new Date(coverage.sourceAsOf * 1000).toISOString()}>{fullTime(coverage.sourceAsOf)}</time> : 'unavailable'}</span><span>Checked {timestamp(coverage?.checkedAt) ? <time dateTime={new Date(coverage.checkedAt * 1000).toISOString()}>{fullTime(coverage.checkedAt)}</time> : 'unavailable'}</span></div>
      {!compact && <details className={s.details}><summary>Coverage &amp; interpretation</summary>
        <p>{sample}. This is a sample of labelled wallets, covering only the indexed Pump.fun curve and PumpSwap venues. A name is a source label, not verified identity. A trade does not establish present holdings, profit or intent.</p>
        {view.start !== null && view.end !== null && <p>Selected source window: {fullTime(view.start)} to {fullTime(view.end)}.</p>}
        {coverage && <p>{coverage.returned} trades returned · {coverage.omitted} omitted · {coverage.identityMissing} missing transaction identity · {coverage.duplicates} duplicate records removed{coverage.truncated ? ' · truncated source sample' : ''}.</p>}
        {coverage?.cohortAsOf && <p>Wallet labels sampled at {coverage.cohortAsOf}. The feed does not cover all KOLs or all trades.</p>}
      </details>}
    </footer>
  </section></TableSizeScope>;
}
