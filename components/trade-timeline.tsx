'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDownLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { tradeTimeline } from '@/lib/proof/case-signals.mjs';

type PositionEvent = {
  id: string;
  signature: string;
  wallet: string;
  mint: string;
  side: 'buy' | 'sell' | 'receive' | 'send';
  amount: number;
  time: string | null;
  status: 'observed' | 'inferred';
};

type Props = {
  sample: PositionEvent[];
  events: PositionEvent[];
  wallet: (address: string) => ReactNode;
  token: (mint: string) => ReactNode;
  receipt: (signature: string) => ReactNode;
  formatAmount: (value: number) => string;
  inspect: (position: string) => void;
  openEvidence: () => void;
  openFunds: () => void;
};

const axisDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
});
const preciseDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  second: '2-digit', timeZone: 'UTC',
});
const windowNames: Record<string, string> = { early: 'Early sample', recent: 'Recent sample' };

export default function TradeTimeline({ sample, events, wallet, token, receipt, formatAmount, inspect, openEvidence, openFunds }: Props) {
  const [windowKey, setWindowKey] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const { samples, undated } = useMemo(() => tradeTimeline(sample, events), [sample, events]);
  const active = samples.find(row => row.key === windowKey) || samples.findLast(row => row.buys + row.sells > 0) || samples.at(-1);
  const focus = active?.bins.find(bin => bin.from === selected) || active?.bins.findLast(bin => bin.events.length) || active?.bins.at(-1);
  const peak = Math.max(1, ...samples.flatMap(row => row.bins.flatMap(bin => [bin.buys, bin.sells])));
  const rows: PositionEvent[] = focus?.events.slice(-4).reverse() || [];

  return <section className='term-panel trade-timeline' aria-labelledby='trade-timeline-title'>
    <div className='trade-timeline-head'>
      <div>
        <span className='term-kicker'>CASE ACTIVITY</span>
        <h3 id='trade-timeline-title'>Trade timeline</h3>
        <p>Pick a period to see who traded and open the receipts.</p>
      </div>
      {samples.length > 1 && <div className='timeline-windows' role='group' aria-label='History sample'>
        {['early', 'recent'].map(key => <button
          key={key}
          aria-pressed={active?.key === key}
          onClick={() => { setWindowKey(key); setSelected(null); }}
        >{windowNames[key]}</button>)}
      </div>}
    </div>
    {active && focus ? <div className='timeline-layout'>
      <div className='timeline-chart'>
        <div className='timeline-counts'>
          <span className='timeline-buy'><strong>{active.buys}</strong> buys</span>
          <span className='timeline-sell'><strong>{active.sells}</strong> sells</span>
          <span><strong>{active.wallets}</strong> trading wallets</span>
        </div>
        <div
          className='timeline-plot'
          role='group'
          aria-label={'Trade periods in the ' + windowNames[active.key].toLowerCase()}
          style={{ gridTemplateColumns: 'repeat(' + active.bins.length + ', minmax(0, 1fr))' }}
        >
          {active.bins.map(bin => <button
            className='timeline-period'
            key={bin.from}
            aria-pressed={bin.from === focus.from}
            aria-label={preciseDate.formatRange(bin.from, bin.to) + ' UTC, ' + bin.buys + ' buys, ' + bin.sells + ' sells'}
            onClick={() => setSelected(bin.from)}
          >
            <span className='timeline-track timeline-track-buy' aria-hidden='true'>
              {bin.buys > 0 && <i style={{ height: bin.buys / peak * 100 + '%' }} />}
            </span>
            <span className='timeline-track timeline-track-sell' aria-hidden='true'>
              {bin.sells > 0 && <i style={{ height: bin.sells / peak * 100 + '%' }} />}
            </span>
          </button>)}
        </div>
        <div className='timeline-axis'>
          <span>{axisDate.format(active.first)}</span>
          {active.last !== active.first && <span>{axisDate.format(active.last)}</span>}
          <span>UTC</span>
        </div>
        <p className='timeline-note'>Buys above the line, sells below. {samples.length > 1 ? 'Early and recent reads sample separate parts of history.' : 'Counts reflect the decoded sample.'}</p>
      </div>
      <div className='timeline-receipts'>
        <div aria-live='polite'>
          <span className='term-kicker'>SELECTED PERIOD</span>
          <h4>{focus.buys} buys · {focus.sells} sells</h4>
          <p>{preciseDate.formatRange(focus.from, focus.to)} UTC</p>
        </div>
        {rows.map(row => <article className='timeline-receipt' key={row.id}>
          <span className={row.side === 'buy' ? 'timeline-buy' : 'timeline-sell'} aria-hidden='true'>
            {row.side === 'buy' ? <ArrowDownLeft size={16}/> : <ArrowUpRight size={16}/>}
          </span>
          <div>
            <strong>{row.side === 'buy' ? 'Buy' : 'Sell'} · {formatAmount(row.amount)} {token(row.mint)}</strong>
            <small>{wallet(row.wallet)} · {row.status === 'inferred' ? 'Inferred trade' : 'Decoded trade'}</small>
            <div className='timeline-receipt-actions'>{receipt(row.signature)}<button className='term-text' onClick={() => inspect(row.wallet + ':' + row.mint)}>Position<ArrowRight size={12}/></button></div>
          </div>
        </article>)}
        {rows.length === 0 && <p className='timeline-note'>This period has zero matching sampled trades.</p>}
        {focus.events.length > 4 && <p className='timeline-note'>Showing the four latest trade events in this period.</p>}
      </div>
    </div> : <p className='timeline-empty'>No timed trades match this case. Check the evidence for balance changes, or trace explicit transfers in Funds.</p>}
    <div className='timeline-footer'>
      {undated > 0 && <p className='timeline-note'>{undated} trade {undated === 1 ? 'event has' : 'events have'} an unresolved timestamp.</p>}
      <button className='term-text' onClick={openEvidence}>Open evidence<ArrowRight size={14}/></button>
      <button className='term-text' onClick={openFunds}>Trace funds<ArrowRight size={14}/></button>
    </div>
  </section>;
}
