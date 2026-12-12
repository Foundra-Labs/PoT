'use client';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ArrowUpRight, Loader2} from 'lucide-react';
import {movementGroups, tokenMovements} from '@/lib/proof/atlas-history.mjs';
import CashtagResults from './cashtag-results';
import TokenBadge, {type TokenInfo} from './token-badge';
import LookupLink, {type OpenLookup} from './lookup-link';

const short = (s: string) => s?.length > 16 ? s.slice(0, 6) + '…' + s.slice(-4) : s;
const sides = {buy: 'Bought', sell: 'Sold', send: 'Sent', receive: 'Received'};
const filters = {all: 'All activity', buy: 'Buys', sell: 'Sells', send: 'Sent', receive: 'Received'};
const formatAmount = (n: number) => new Intl.NumberFormat(undefined, {maximumSignificantDigits: 7}).format(n);
type Page = {transfers: any[]; events: any[]; mode: 'indexed' | 'address'; next: string | null; checked: number};

export default function AtlasMovements({address, sources, metadata, onLookup, allowLive,onHistoryPage}: {
  address: string; sources: any[]; metadata?: Record<string, TokenInfo>; onLookup?: OpenLookup; allowLive: boolean; onHistoryPage?:(page:Page)=>void;
}) {
  const [query,setQuery] = useState('');
  const [symbols,setSymbols] = useState<Record<string,string>>({});
  const rememberSymbol = useCallback((id:string,symbol:string)=>setSymbols(old=>old[id]===symbol?old:{...old,[id]:symbol}),[]);
  const [mint, setMint] = useState<string | null>(null), [tokenCount, setTokenCount] = useState(8);
  const [pages, setPages] = useState<Page[]>([]), [side, setSide] = useState<keyof typeof filters>('all');
  const [shown, setShown] = useState(25), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const groups = useMemo(() => movementGroups(address, [...sources, ...pages]), [address, sources, pages]);
  const assets = useMemo(() => tokenMovements(groups), [groups]);
  const context = assets.map(asset=>({mint:asset.mint,...metadata?.[asset.mint],symbol:metadata?.[asset.mint]?.symbol||symbols[asset.mint]}));
  const selectedAsset = (row: any) => !mint || row.asset === mint;
  const matches = (row: any) => selectedAsset(row) && (side === 'all' || row.side === side);
  const visible = groups.filter(group => group.rows.some(matches));
  const last = pages.at(-1);
  const token = (id: string) => {
    const badge = <TokenBadge mint={id} info={metadata?.[id]} onSymbol={rememberSymbol}/>;
    return id === 'SOL' ? badge : <LookupLink kind="token" address={id} onOpen={onLookup}>{badge}</LookupLink>;
  };
  async function more() {
    if (pending.current || (last && !last.next)) return;
    const ctl = new AbortController();
    pending.current = ctl;
    setBusy(true); setError('');
    try {
      const params = new URLSearchParams({address});
      if (last?.next) {params.set('mode', last.mode); params.set('cursor', last.next);}
      const response = await fetch('/api/atlas-history?' + params, {signal: ctl.signal, cache: 'no-store'});
      const data = await response.json() as Page & {error?: string};
      if (!response.ok) throw Error(data.error || 'History is unavailable.');
      if (data.next && pages.some(page => page.next === data.next)) throw Error('The history source returned a repeated page. Retry later.');
      setPages(previous => [...previous, data]);
      onHistoryPage?.(data);
      setShown(n => n + 25);
    } catch (e) {
      if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : 'History is unavailable.');
    } finally {
      pending.current = null;
      if (!ctl.signal.aborted) setBusy(false);
    }
  }
  function line(row: any, index: number) {
    return <div className="atlas-movement-row" key={index}>
      <b className={'atlas-side ' + row.side}>{sides[row.side as keyof typeof sides]}</b>
      <strong>{formatAmount(row.amount)} {token(row.asset)}</strong>
      <span>{row.peer ? <>{row.side === 'send' ? 'To' : 'From'} <LookupLink kind="wallet" address={row.peer} onOpen={onLookup}>{short(row.peer)}</LookupLink></> :
        row.quote ? <>{formatAmount(row.quote.amount)} {row.quote.asset} {row.quote.direction}</> : row.venue || 'Balance change'}
        {row.status === 'inferred' && ' · inferred swap'}</span>
    </div>;
  }
  return <div className="atlas-history">
    <div className="atlas-history-head"><div><h4>Activity by token</h4><code title={address}>{address}</code></div>
      <label>Movement<select value={side} onChange={e => {setSide(e.target.value as keyof typeof filters); setShown(25);}}>
        {Object.entries(filters).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label></div>
    <label className="atlas-cash-input"><span>Find token address</span><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="$cashtag" autoCapitalize="none" autoComplete="off" spellCheck={false}/></label>
    <CashtagResults query={query} context={context} focusToken={id=>{setMint(assets.some(asset=>asset.mint===id)?id:'SOL');setSide('all');setQuery('');setShown(25);}}/>
    {assets.length > 0 && <div className="atlas-assets">
      <div className="atlas-assets-title"><span>{assets.length} {assets.length === 1 ? 'token' : 'tokens'} · units moved per token</span>
        {mint && <button onClick={() => {setMint(null);setShown(25);}}>Show all tokens ×</button>}</div>
      <div className="atlas-token-grid">{assets.slice(0, tokenCount).map(asset => {
        const directions = ['buy', 'sell', 'receive', 'send'] as const;
        const total = directions.reduce((n, key) => n + asset[key], 0);
        return <button key={asset.mint} className="atlas-token-card" type="button" aria-pressed={mint === asset.mint}
          onClick={() => {setMint(mint === asset.mint ? null : asset.mint);setShown(25);}}>
          <span className="atlas-token-title"><TokenBadge mint={asset.mint} info={metadata?.[asset.mint]} size={30} showName onSymbol={rememberSymbol}/>
            <small>{asset.receipts} {asset.receipts === 1 ? 'tx' : 'txs'}</small></span>
          <span className="atlas-token-bar" aria-hidden="true">{directions.map(key => asset[key] > 0 && <i key={key} className={key} style={{flexGrow:asset[key]/total}}/>)}</span>
          <span className="atlas-token-amounts">{directions.map(key => <span key={key} className={key}><small>{sides[key]}</small><b title={String(asset[key])}>{asset[key] ? new Intl.NumberFormat(undefined,{notation:asset[key]>=10000?'compact':'standard',maximumSignificantDigits:4}).format(asset[key]) : '—'}</b></span>)}</span>
        </button>;
      })}</div>
      {assets.length > tokenCount && <button className="atlas-token-more" onClick={() => setTokenCount(n=>n+12)}>Show more tokens ({assets.length-tokenCount})</button>}
    </div>}
    <h4 className="atlas-tape-title">Transaction timeline {mint && token(mint)}</h4>
    <p className="atlas-history-coverage" aria-live="polite">{visible.length.toLocaleString()} matching transactions in the loaded evidence. {last &&
      (last.mode === 'indexed' ? 'History includes indexed token-account balance changes. ' : 'Address history can omit token-account activity. ')}
      {last && pages.reduce((sum, p) => sum + p.checked, 0) + ' history records checked.'}</p>
    {visible.slice(0, shown).map(tx => <article key={tx.signature} className="atlas-history-tx">
      <header>{tx.time ? <time dateTime={tx.time}>{new Date(tx.time).toLocaleString()}</time> : null}
        <a href={'https://solscan.io/tx/' + encodeURIComponent(tx.signature)} target="_blank" rel="noreferrer">Receipt <ArrowUpRight size={13}/></a></header>
      {tx.rows.filter(matches).map(line)}
      {!!tx.settlement.length && <details><summary>{tx.settlement.length} underlying transfer{tx.settlement.length === 1 ? '' : 's'}</summary>{tx.settlement.map(line)}</details>}
    </article>)}
    {!visible.length && <p>No matching movements in the loaded records.</p>}
    <div className="atlas-history-actions">
      {visible.length > shown && <button className="outline-button" onClick={() => setShown(n => n + 25)}>Show more loaded transactions</button>}
      {allowLive && (!last || last.next) && <button className="outline-button" disabled={busy} onClick={more}>
        {busy && <Loader2 size={15} className="spin"/>}{busy ? 'Reading history…' : error ? 'Retry history page' : last ? 'Load older history' : 'Read live wallet history'}</button>}
      {last && !last.next && <span>End of history returned by this source.</span>}
    </div>{error && <p className="atlas-error" role="alert">{error}</p>}
  </div>;
}
