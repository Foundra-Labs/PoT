'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, Loader2, RefreshCw } from 'lucide-react';
import { dexPaymentLabel, loadDexPayments, loadDexTokenDetails, type DexPayments, type DexTokenDetails as Details } from '@/lib/proof/dex-token-details';
import type { TokenNetwork } from '@/lib/proof/token-metadata';
import PoolChartButton from './pool-chart';
import styles from './dex-token-details.module.css';

const units = new Intl.NumberFormat('en-US');
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const venue = (value: string) => ({ pumpswap: 'PumpSwap', pumpfun: 'Pump.fun', 'pump-fun': 'Pump.fun', raydium: 'Raydium', meteora: 'Meteora', pancakeswap: 'PancakeSwap' }[value] ?? value);
type Result<T> = { key: string; value: T | null };

export default function DexTokenDetails({ mint, network = 'solana', checkPayment = false, restrictBuying = false }: {
  mint: string;
  network?: TokenNetwork;
  checkPayment?: boolean;
  restrictBuying?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState(5);
  const [orderResult, setOrderResult] = useState<Result<DexPayments>>();
  const [detailResult, setDetailResult] = useState<Result<Details>>();
  const key = network + ':' + mint + ':' + attempt;
  const orders = orderResult?.key === key ? orderResult.value : undefined;
  const details = detailResult?.key === key ? detailResult.value : undefined;

  useEffect(() => {
    if (!(open || checkPayment) || orders !== undefined) return;
    let active = true;
    void loadDexPayments(network, mint, attempt > 0).catch(() => null).then(value => {
      if (active) setOrderResult({ key, value });
    });
    return () => { active = false; };
  }, [attempt, checkPayment, key, mint, network, open, orders]);

  useEffect(() => {
    if (!open || details !== undefined) return;
    let active = true;
    void loadDexTokenDetails(network, mint, attempt > 0).catch(() => null).then(value => {
      if (active) setDetailResult({ key, value });
    });
    return () => { active = false; };
  }, [attempt, details, key, mint, network, open]);

  const label = orders === undefined ? (open || checkPayment ? 'Checking payment…' : 'Check payment') : dexPaymentLabel(orders);
  const paid = label === 'Profile paid' || label === 'Paid promotion';
  const paidBoosts = orders?.paidBoosts ?? null;
  const showOrders = orders && orders.orders.length > 0;
  const hasBoostData = details && (details.activeBoosts !== null || details.latestBoost !== null || details.listedBoostTotal !== null);

  return <details className={styles.panel} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><strong>DEX Screener</strong><span className={styles.badge} data-paid={paid}>{label}</span><ChevronDown size={16} aria-hidden='true'/></summary>
    {open && <div className={styles.content}>
      {details === undefined && <p className={styles.loading} role='status'><Loader2 size={15} className='spin'/> Loading token details…</p>}
      {details === null && <p role='status'>Token details unavailable.</p>}
      {showOrders && <section>
        <h3>Orders</h3>
        <ul className={styles.orders}>{orders.orders.slice(0, 10).map((order, index) => <li key={index}>
          <div><strong>{order.label}</strong><small>{order.paidAt ? 'Paid ' + date.format(order.paidAt) : 'Payment time unavailable'}</small></div>
          <span>{order.status}</span>
        </li>)}</ul>
        {orders.orders.length > 10 && <p>Showing the 10 newest of {orders.orders.length} orders.</p>}
      </section>}
      {details && <>
        <section>
          <h3>About</h3>
          {details.about ? <>
            {details.about.description && <p className={styles.description}>{details.about.description}</p>}
            {details.about.links.length > 0 && <div className={styles.links}>{details.about.links.map(link =>
              <a key={link.url} href={link.url} target='_blank' rel='noopener noreferrer'>{link.label}<ArrowUpRight size={13} aria-hidden='true'/></a>)}</div>}
            <small>{details.about.source} profile</small>
          </> : <p>No matching description or links available.</p>}
        </section>
      </>}
      {(details || paidBoosts !== null) && <section>
        <h3>Boosts</h3>
        {hasBoostData || paidBoosts !== null ? <dl className={styles.boosts}>
          <div><dt>Active</dt><dd>{details?.activeBoosts != null ? units.format(details.activeBoosts) : 'Unavailable'}</dd></div>
          {details?.latestBoost != null && <div><dt>Latest batch</dt><dd>{units.format(details.latestBoost)}</dd></div>}
          {details?.listedBoostTotal != null && <div><dt>Total in feed</dt><dd>{units.format(details.listedBoostTotal)}</dd></div>}
          {paidBoosts !== null && <div><dt>Paid in order history</dt><dd>{units.format(paidBoosts)}</dd></div>}
        </dl> : <p>No boost count was returned.</p>}
      </section>}
      {details &&
        <section>
          <h3>Pairs {details.pairs !== null && <span>{details.pairs.length}</span>}</h3>
          {details.pairs?.length ? <>
            <ul className={styles.pairs}>{details.pairs.slice(0, limit).map(pair => <li key={pair.address}>
              <PoolChartButton className={styles.pairLink}
                target={{ network, mint, pool: pair.address, name: pair.name, restrictBuying }}>
                <span><strong>{pair.name}</strong><small>{venue(pair.venue)}</small></span>
                <span className={styles.quote}>
                  {pair.liquidity !== null && <small>{usd.format(pair.liquidity)} pool reserve</small>}
                  {pair.volume !== null && <small>{usd.format(pair.volume)} 24h volume</small>}
                </span>
                <ArrowUpRight size={15} aria-hidden='true'/>
              </PoolChartButton>
            </li>)}</ul>
            <small>{details.pairSource} · {date.format(details.checkedAt)}</small>
            {details.pairs.length > limit && <button type='button' className={styles.more} onClick={() => setLimit(value => value + 10)}>
              Show more pairs <ChevronDown size={14}/>
            </button>}
          </> : <p>{details.pairs === null ? 'Pair data unavailable.' : 'No indexed pairs returned.'}</p>}
        </section>}
      {(orders === null || details === null || details?.pairs === null) &&
        <button type='button' className={styles.more} onClick={() => setAttempt(value => value + 1)}><RefreshCw size={14}/> Retry lookup</button>}
    </div>}
  </details>;
}
