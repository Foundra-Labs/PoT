'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { highlightTokenMovements, movementDelay, orderTokenMovements } from '@/lib/proof/token-movements.mjs';

type Transfer = {
  id: string; signature: string; slot: number; time: string; source: string; recipient: string;
  mint: string; amount: number; index: number | null;
};
type Movement = { transfer: Transfer; sale: { signature: string; amount: number; venue?: string; delay: number } | null; salesCount: number };
type Props = {
  transfers?: Transfer[]; events: unknown[]; symbol: string; wallet: (address: string) => ReactNode;
  receipt: (signature: string, label: string) => ReactNode; formatAmount: (quantity: number) => string;
};

export default function TokenMovements({ transfers, events, symbol, wallet, receipt, formatAmount }: Props) {
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState('evidence');
  const [limit, setLimit] = useState(5);
  const highlights = useMemo<Movement[]>(() => highlightTokenMovements(transfers ?? [], events), [transfers, events]);
  const rows: Movement[] = orderTokenMovements(all ? highlights : highlights.filter(row=>row.sale), sort);
  const uniqueSales = new Set(highlights.flatMap(({ sale }) => sale ? [sale.signature] : [])).size;
  return <section className="term-panel" aria-labelledby="token-movements-title">
    <header className="term-panel-title"><div><h3 id="token-movements-title">Transfers followed by sales</h3>
      <p>{uniqueSales ? 'Recipients later sold this token in '+uniqueSales+' distinct sale transactions.' : 'No later recipient sale was observed in this sample.'} {highlights.length>0 && <button className="term-text" onClick={()=>{setAll(!all);setLimit(5)}}>{all?'Show matched sales':'Inspect all '+highlights.length+' transfers'}</button>}</p></div>
      {rows.length > 1 && <label className="flow-asset">Show first
        <select value={sort} onChange={e => { setSort(e.target.value); setLimit(5); }}>
          <option value="evidence">Later sales first</option><option value="recent">Newest transfers</option><option value="amount">Largest transfers</option>
        </select>
      </label>}</header>
    {rows.slice(0, limit).map(({ transfer: row, sale, salesCount }) =>
      <article className="movement-item" key={row.id}>
        <div className="movement-head"><strong>{formatAmount(row.amount)} {symbol} sent</strong>
          {sale && <span className="term-tag observed">Later sale observed</span>}</div>
        <div className="movement-path">{wallet(row.source)}<ArrowRight size={15} aria-label="sent to"/>{wallet(row.recipient)}</div>
        <time className="term-muted" dateTime={row.time}>{new Date(row.time).toLocaleString()} · slot {row.slot.toLocaleString()}</time>
        <div className="movement-evidence">{receipt(row.signature, 'Transfer receipt')}</div>
        {sale && <div className="movement-evidence movement-sale">
          <span>Recipient sold <strong>{formatAmount(sale.amount)} {symbol}</strong>{sale.venue ? ' on ' + sale.venue : ''} · {movementDelay(sale.delay)}.</span>
          {receipt(sale.signature, 'First sale receipt')}
          {salesCount > 1 && <span className="term-muted">{salesCount} observed sale receipts in this 24h sample.</span>}
        </div>}
      </article>)}
    {rows.length > limit && <button className="outline-button" onClick={() => setLimit(limit + 10)}>Show more transfers</button>}
    {!!rows.length && <p className="term-muted">This is sampled mint-address history, not a full wallet history. A sale receipt can match more than one prior transfer. It does not identify which units were sold or who controls either wallet.</p>}
  </section>;
}
