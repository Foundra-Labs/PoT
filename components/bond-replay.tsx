'use client';

import { useState } from 'react';
import { ArrowUpRight, Eye } from 'lucide-react';
import LookupLink from '@/components/lookup-link';
import PoolChartButton from './pool-chart';
import TokenIcon from '@/components/token-icon';
import replay from '@/lib/proof/bond-replay.json';
import styles from './bond-replay.module.css';

const bands = ['Below $100K', '$100K–<$150K', '$150K–$250K'];
const compact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const integers = new Intl.NumberFormat('en-US');
const money = (value: number | null) => value === null ? 'Unavailable' : compact.format(value);
const time = (seconds: number) => {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm' : minutes + 'm ' + (total % 60) + 's';
};
const rate = (hits: number, count: number) => (100 * hits / count).toFixed(1) + '%';
const total = replay.bands.reduce((a, b) => ({ hits: a.hits + b.hits, count: a.count + b.count }), { hits: 0, count: 0 });

export default function BondReplay() {
  const [band, setBand] = useState(2);
  const [minute, setMinute] = useState(5);
  const [revealed, setRevealed] = useState(false);
  const cases = replay.cases.filter(token => token.band === band);
  const plot = cases.map(token => token.points.filter(point => point[0]! <= minute * 60));
  const maxFdv = Math.max(1000, ...plot.flatMap(points => points.map(point => point[1] ?? 0)));
  const ceiling = Math.ceil(maxFdv / 25000) * 25000;
  const chartPoints = (points: number[][]) => points.map(([age, fdv]) => `${age / (minute * 60) * 100},${100 - fdv / ceiling * 100}`).join(' ');

  return <section className={styles.workspace} aria-labelledby='bond-title'>
    <header className={styles.heading}>
      <div>
        <h2 id='bond-title'>Historical pools</h2>
        <p>Compare two launches in the same valuation band. Inspect their early activity, then reveal which reached $1M FDV.</p>
      </div>
    </header>
    <div className={styles.bands} aria-label='Five-minute FDV bands'>
      {replay.bands.map(({ count, hits }, index) => <button type='button' key={bands[index]}
        aria-pressed={index === band}
        onClick={() => { setBand(index); setRevealed(false); setMinute(5); }}>
        <span>{bands[index]}</span><strong>{rate(hits, count)}</strong>
        <small>{hits} of {integers.format(count)} touched $1M</small>
      </button>)}
    </div>
    <div className={styles.chart}>
      <div className={styles.chartHeader}>
        <div><h2>FDV after migration</h2><p>Last reading before the selected cutoff</p></div>
        <div className={styles.toggle} aria-label='Replay window'>
          {[5, 15].map(value => <button key={value} type='button' aria-pressed={value === minute} onClick={() => setMinute(value)}>{value} min</button>)}
        </div>
      </div>
      <div className={styles.plot}>
        <div className={styles.axis}><span>{money(ceiling)}</span><span>{money(ceiling / 2)}</span><span>$0</span></div>
        <svg viewBox='0 0 100 100' preserveAspectRatio='none' aria-label={`FDV paths for ${cases.map(token => token.name || token.symbol).join(' and ')} in the first ${minute} minutes`} role='img'>
          <path d='M0 1H100 M0 50H100 M0 99H100' className={styles.gridLines} vectorEffect='non-scaling-stroke'/>
          {plot.map((points, index) => <polyline key={cases[index].mint} className={index === 0 ? styles.lineA : styles.lineB}
            points={chartPoints(points as number[][])} fill='none' vectorEffect='non-scaling-stroke'/>)}
        </svg>
      </div>
      <div className={styles.timeAxis}><span>Migration</span><span>{minute} min</span></div>
    </div>
    <div className={styles.tokens}>
      {cases.map((token, index) => {
        const reading = plot[index].at(-1);
        return <article key={token.mint} className={styles.token}>
          <div className={styles.tokenHeader}>
            <i className={index === 0 ? styles.dotA : styles.dotB}/>
            <TokenIcon url={'icon' in token && typeof token.icon === 'string' ? token.icon : undefined}
              mint={token.mint} label={token.symbol} size={36}/>
            <div><h3><LookupLink kind='token' address={token.mint}>{token.name || token.symbol || token.mint}</LookupLink></h3>
              <small>{token.symbol ? '$' + token.symbol + ' · ' : ''}{token.mint.slice(0, 5)}…{token.mint.slice(-5)}</small></div>
          </div>
          {reading && <><p className={styles.reading}>Snapshot at {time(reading[0]!)}</p>
            <dl className={styles.metrics}>
              <div><dt>FDV</dt><dd>{money(reading[1] ?? null)}</dd></div>
              <div><dt>Liquidity</dt><dd>{money(reading[2] ?? null)}</dd></div>
              <div><dt>5m volume</dt><dd>{money(reading[3] ?? null)}</dd></div>
              <div><dt>5m buys / sells</dt><dd>{reading[4] ?? '—'} / {reading[5] ?? '—'}</dd></div>
            </dl>
          </>}
          {revealed && <div className={styles.outcome}><strong>{token.firstHit === null ? 'No $1M reading observed' : 'Reached $1M at ' + time(token.firstHit) + ' after migration'}</strong><span>{money(token.peak)} observed peak · {time(token.coverage)} of coverage</span></div>}
          <PoolChartButton className={styles.poolButton}
            target={{ network: 'solana', pool: token.pool, mint: token.mint, name: token.name || token.symbol || token.mint }}>
            View pool <ArrowUpRight size={14}/>
          </PoolChartButton>
        </article>;
      })}
    </div>
    <button className={styles.reveal} type='button' aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
      <Eye size={18}/>{revealed ? 'Hide outcomes' : 'Reveal outcomes'}
    </button>
    <details className={styles.method}>
      <summary>How the historical rates were measured</summary>
      <p>{total.hits} of {integers.format(total.count)} eligible launches touched $1M FDV after minute 5 within the first 24 hours ({rate(total.hits, total.count)}). Rates come from the full filtered sample. Each replay pair was selected retrospectively and contains one hit and one comparison.</p>
      <p>June 23–July 10, 2026 UTC. The cohort uses matching PumpSwap pools, a first snapshot within 2 minutes, a reading between minute 4 and minute 5, and coverage into hour 23. The first and five-minute readings were at or below $250K FDV. July 2–3 migrations were excluded because of a collection outage and overlapping outcome windows. Snapshot gaps can miss brief spikes. Buys and sells are trades, and the counts can include repeat wallets. FDV means fully diluted valuation.</p>
      <a href='https://huggingface.co/datasets/Slinky21/Pumpfun_Memecoin_Corpus' target='_blank' rel='noreferrer'>Data source · Slink Dev’s PumpFun Launch-to-Graduation Corpus <ArrowUpRight size={14}/></a>
    </details>
  </section>;
}
