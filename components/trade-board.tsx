'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, ChartNoAxesCombined } from 'lucide-react';
import { tradeFlowFor } from '@/lib/proof/terminal.mjs';

const QUOTES = ['SOL', 'USDC'] as const;
type Quote = typeof QUOTES[number];
type Scope = 'all' | 'early' | 'recent';
type Coverage = {
  decoded?: number;
  signedByWallet?: number;
  tradeSearch?: {
    status: 'available' | 'unavailable';
    from: number;
    matched: number;
    decoded?: number;
    through?: number | null;
    source?: string;
  };
};

type Props = {
  kind: 'wallet' | 'token';
  positions: any[];
  coverage: Coverage;
  splitHistory: boolean;
  hasTrades: boolean;
  hasFunds: boolean;
  wallet: (address: string) => ReactNode;
  token: (mint: string) => ReactNode;
  receipt: (signature: string) => ReactNode;
  formatAmount: (amount: number) => string;
  inspect: (position: string) => void;
  openEvidence: () => void;
  openFunds: () => void;
};

const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const day = (value: number | string) => {
  const time = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) ? date.format(time) : '';
};

export default function TradeBoard({ kind, positions, coverage, splitHistory, hasTrades, hasFunds, wallet, token, receipt, formatAmount, inspect, openEvidence, openFunds }: Props) {
  const [scope, setScope] = useState<Scope>('all');
  const [selected, setSelected] = useState<Quote>('SOL');
  const [limit, setLimit] = useState(5);
  const board = useMemo(() => tradeFlowFor(positions, scope), [positions, scope]);
  const available = QUOTES.filter(unit => board.totals[unit].buys + board.totals[unit].sells > 0);
  const quote = available.includes(selected) ? selected : available[0];
  const size = (row: typeof board.rows[number]) => quote ? row.quote[quote].out + row.quote[quote].in : 0;
  const rows = [...board.rows].sort((a, b) => size(b) - size(a) || b.buys + b.sells - a.buys - a.sells);
  const max = quote ? Math.max(...rows.flatMap(row => [row.quote[quote].out, row.quote[quote].in])) : 0;
  const totals = quote ? board.totals[quote] : null;
  const signed = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '') + formatAmount(Math.abs(value));
  const search = coverage.tradeSearch;

  return <section className='term-panel trade-board' aria-labelledby='trade-board-title'>
    <header className='trade-board-head'>
      <div>
        <span className='term-kicker'><ChartNoAxesCombined size={14}/> TRADE FLOW</span>
        <h3 id='trade-board-title'>{kind === 'wallet' ? 'What this wallet traded' : 'Who bought and sold'}</h3>
        <p>Compare trade size, direction, and balance by {kind === 'wallet' ? 'token' : 'wallet'}.</p>
      </div>
      {splitHistory && <label className='board-window'>History
        <select value={scope} onChange={event => { setScope(event.target.value as Scope); setLimit(5); }}>
          <option value='all'>Early + recent samples</option>
          <option value='early'>Early sample</option>
          <option value='recent'>Recent sample</option>
        </select>
      </label>}
    </header>
    {rows.length ? <>
      {totals && quote ? <>
        <div className='board-overview'>
          <div className='board-total'><span>Buy-side outflow</span><strong>{formatAmount(totals.out)} <small>{quote}</small></strong></div>
          <div className='board-total'><span>Sell-side inflow</span><strong>{formatAmount(totals.in)} <small>{quote}</small></strong></div>
          <div className='board-total'><span>Net quote flow</span><strong>{signed(totals.in - totals.out)} <small>{quote}</small></strong></div>
        </div>
        <div className='board-controls'>
          <p>{totals.buys + totals.sells} of {board.tradeCount} trades have {quote} amounts{board.inferred ? ' · ' + board.inferred + ' inferred trades in this view' : ''}.</p>
          {available.length > 1 && <div className='timeline-windows board-quotes' role='group' aria-label='Quote currency'>
            {available.map(unit => <button key={unit} aria-pressed={quote === unit} onClick={() => { setSelected(unit); setLimit(5); }}>{unit}</button>)}
          </div>}
        </div>
      </> : <p className='board-coverage'>{board.tradeCount} classified trades with token quantities. Quote amounts are unresolved.</p>}
      <div className='board-rows'>
        {rows.slice(0, limit).map(row => {
          const values = quote ? row.quote[quote] : null;
          const latest = row.latest;
          return <article className='board-row' key={row.id}>
            <div className='board-row-head'>
              <div><h4>{kind === 'wallet' ? token(row.mint) : wallet(row.wallet)}</h4><span>{row.buys} buys · {row.sells} sells</span></div>
              <button className='outline-button' onClick={() => inspect(row.id)}>Position<ArrowRight size={14}/></button>
            </div>
            {values && quote && <div className='board-sizing'>
              <div><span>Buy-side outflow</span><strong>{values.buys ? formatAmount(values.out) + ' ' + quote : row.buys ? '—' : '0 ' + quote}</strong></div>
              <div className='board-bars' aria-hidden='true'>
                <span><i style={{ width: values.out / max * 100 + '%' }}/></span>
                <span><i style={{ width: values.in / max * 100 + '%' }}/></span>
              </div>
              <div><span>Sell-side inflow</span><strong>{values.sells ? formatAmount(values.in) + ' ' + quote : row.sells ? '—' : '0 ' + quote}</strong></div>
            </div>}
            <div className='board-position'>
              <span><strong>{signed(row.netTokens)}</strong> net units traded</span>
              <span><strong>{row.holding == null ? '—' : formatAmount(row.holding)}</strong> balance {row.balanceAt && <small title={row.balanceAt}>read {day(row.balanceAt)}</small>}</span>
            </div>
            <div className='board-receipt'>
              <span>Latest {latest.side === 'buy' ? 'buy' : 'sell'}{latest.time ? ' · ' + day(latest.time) : ''}{latest.venue ? ' · ' + latest.venue : ''}{latest.status === 'inferred' ? ' · Inferred' : ''}</span>
              {receipt(latest.signature)}
            </div>
          </article>;
        })}
      </div>
      {rows.length > limit && <button className='outline-button board-more' onClick={() => setLimit(limit + 8)}>Show more positions<ArrowRight size={14}/></button>}
      {totals && <p className='board-coverage'>Bars use a shared quote scale. Quote flow uses settlement transfers or wallet balance changes. SOL balance changes can include rent and tips.</p>}
    </> : <div className='board-empty'>
      <h4>{hasTrades ? 'Zero trades match this view' : 'Zero supported trades in the returned sample'}</h4>
      <p>{hasTrades ? 'Change the history selection or activity filters to see more trades.' : 'Review the search coverage or follow the wallet’s transfer evidence.'}</p>
      <div>
        <button className='outline-button' onClick={openEvidence}>Open evidence<ArrowUpRight size={14}/></button>
        {hasFunds && <button className='outline-button' onClick={openFunds}>Trace transfers<ArrowRight size={14}/></button>}
      </div>
    </div>}
    {search?.status === 'available' && <p className='board-coverage'>
      {search.source
        ? 'Outgoing history since ' + day(search.from * 1000) + ' UTC · ' + search.matched + ' candidates · ' + search.decoded + ' additional signed transactions'
        : 'Swap search · ' + search.matched + ' instruction matches'}
      {search.through ? ' · oldest decoded ' + day(search.through * 1000) + ' UTC' : ''}.
    </p>}
    {search?.status === 'unavailable' && <p className='board-coverage'>The additional history read was unavailable. The board uses the direct address sample.</p>}
    {!rows.length && coverage.signedByWallet != null && <p className='board-coverage'>{coverage.signedByWallet} of {coverage.decoded} decoded transactions list the wallet as a signer.</p>}
  </section>;
}
