'use client';

import { useEffect, useRef, useState } from 'react';
import { candleChart } from '@/lib/proof/feed-chart.mjs';
import { chartAxisLabel, chartUnavailableLine, priceChangeClass, sellSummary } from '@/lib/proof/market-depth.mjs';
import { formatCompactUsd, formatTokenPrice } from '@/lib/proof/readout.mjs';
import { ApiCaption, providerFromCredit } from '@/lib/proof/api-sources.mjs';
import styles from './mint-quick-check.module.css';

type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };
type Pool = { pool: string; name: string; liquidityUsd: number; fdvUsd: number | null; marketCapUsd: number | null; changes: Record<string, number>; buys: number | null; sells: number | null; href: string; flagged?: boolean; volumeUsd?: number | null };
type Trade = { kind: string; volumeUsd: number; at: string; href: string; wallet?: string };
type Depth = {
  kind: 'depth'; window: string; pools: Pool[]; trending: boolean | null; candles?: Candle[]; trades?: Trade[];
  chartEmpty?: boolean; chartSource?: string;
  ohlcvEndpoint?: string; ohlcvAttribution?: string; ohlcvSourceUrl?: string;
  poolsAttribution?: string; poolsSourceUrl?: string;
  tradesAttribution?: string; tradesSourceUrl?: string;
  trendingAttribution?: string; trendingSourceUrl?: string;
  attribution?: string; sourceUrl?: string; fetchedAt: string;
};

const windows = ['1h', '24h', '7d', '30d'] as const;
const up = <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 7-7 7 7" /><path d="M12 19V5" /></svg>;
const down = <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg>;

function ago(iso: string) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours + 'h ago';
  return Math.floor(hours / 24) + 'd ago';
}
const usd = { format: (value: number) => formatCompactUsd(value) || '' };

function linePath(chart: NonNullable<ReturnType<typeof candleChart>>) {
  return chart.candles.map((candle, index) => {
    const x = chart.candles.length < 8
      ? (chart.candles.length === 1 ? chart.plotLeft : chart.plotLeft + index / (chart.candles.length - 1) * (chart.plotRight - chart.plotLeft))
      : candle.cx;
    const y = candle.up ? candle.y : candle.y + candle.h;
    return (index === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
  }).join(' ');
}
const external = { target: '_blank', rel: 'noopener noreferrer' } as const;

export default function MarketDepth({ mint, pool, wsol = false, labelsOn = false, initialDepth = null }: { mint: string; pool?: string; wsol?: boolean; labelsOn?: boolean; initialDepth?: Depth | null }) {
  const [windowKey, setWindowKey] = useState<(typeof windows)[number]>('24h');
  const [depth, setDepth] = useState<Depth | null>(initialDepth);
  const [active, setActive] = useState<number | null>(null);
  const [moreTrades, setMoreTrades] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState({ w: 320, h: 200 });
  useEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver !== 'function') return undefined;
    const measure = () => {
      const w = Math.max(280, Math.round(node.clientWidth || 320));
      const wide = typeof matchMedia === 'function' && matchMedia('(min-width:1024px)').matches;
      setPlot({ w, h: wide ? 240 : 200 });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const media = typeof matchMedia === 'function' ? matchMedia('(min-width:1024px)') : null;
    media?.addEventListener('change', measure);
    return () => {
      observer.disconnect();
      media?.removeEventListener('change', measure);
    };
  }, [depth, windowKey]);
  useEffect(() => {
    const stop = new AbortController();
    const query = '/api/market-depth?mint=' + encodeURIComponent(mint) + '&window=' + windowKey;
    void fetch(query, { cache: 'no-store', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(6000)]) }).then(async response => {
      const data: unknown = await response.json();
      if (stop.signal.aborted) return;
      if (response.ok && data && typeof data === 'object' && (data as Depth).kind === 'depth') {
        setDepth(data as Depth);
      } else setDepth(null);
    }).catch(() => { if (!stop.signal.aborted) setDepth(null); });
    return () => stop.abort();
  }, [mint, windowKey]);
  const chart = candleChart(depth?.candles || [], plot.w, plot.h);
  const unavailable = !chart && depth?.chartSource ? chartUnavailableLine(depth.chartSource) : null;
  const lead = depth?.pools?.find(row => row.pool === pool) || depth?.pools?.find(row => !row.flagged) || null;
  const picked = active != null && chart ? chart.candles[active] : null;
  const priceLabel = wsol ? 'wSOL pool price' : 'Price';
  const trades = depth?.trades || [];
  const sellTrades = trades.filter(trade => trade.kind === 'sell');
  const shownTrades = moreTrades ? trades : trades.slice(0, 4);
  const tradeSummary = sellSummary(trades, (value: number) => formatCompactUsd(value) || '');
  const last = chart?.candles[chart.candles.length - 1];
  const first = chart?.candles[0];
  const lastPrice = last?.close ?? null;
  const openPrice = first?.open ?? null;
  const change = lastPrice != null && openPrice != null && openPrice > 0 ? ((lastPrice - openPrice) / openPrice) * 100 : null;
  if (!depth || (!chart && !unavailable && !depth.pools?.length && !trades.length)) return null;
  return <div className="pot-stack" aria-label={wsol ? 'wSOL pools' : 'Market depth'}>
    {chart ? <section className="pot-card">
      <div className="pot-card__head" style={{ alignItems: 'flex-start' }}>
        <div>
          <div className="pot-price" style={{ margin: 0 }}>
            {lastPrice != null ? <b className="num" style={{ fontSize: '1.5rem' }}>{formatTokenPrice(lastPrice)}</b> : <h2 className="pot-card__title">{priceLabel}</h2>}
            {priceChangeClass(change) === 'up' || priceChangeClass(change) === 'down' ? <span className={priceChangeClass(change) === 'down' ? 'pot-delta pot-down' : 'pot-delta pot-up'}>{priceChangeClass(change) === 'down' ? down : up}{change! > 0 ? '+' : ''}{change!.toFixed(1)}%</span> : priceChangeClass(change) === 'neutral' ? <span className="pot-cell__note">0%</span> : null}
          </div>
          <span className="pot-cell__note">High {formatTokenPrice(chart.high)} · Low {formatTokenPrice(chart.low)}</span>
          <ApiCaption on={labelsOn} figureKey="ohlcv" provider={providerFromCredit(depth.ohlcvAttribution) || depth.chartSource} asOf={depth.fetchedAt} />
        </div>
        <div className="pot-seg" role="group" aria-label="Timeframe">
          {windows.map(item => <button key={item} type="button" aria-pressed={item === windowKey} onClick={() => setWindowKey(item)}>{item.toUpperCase()}</button>)}
        </div>
      </div>
      <div ref={frame} className={styles.chartWrap + ' pot-chart'}>
        <svg viewBox={'0 0 ' + chart.width + ' ' + chart.height} preserveAspectRatio="xMidYMid meet" role="img" aria-label={priceLabel + '. Times in UTC.'} style={{ width: '100%', height: 'auto', display: 'block' }}>
          <defs>
            <linearGradient id={'pot-area-' + windowKey} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={change != null && change < 0 ? 'var(--pot-risk)' : 'var(--pot-safe)'} stopOpacity="0.3" />
              <stop offset="100%" stopColor={change != null && change < 0 ? 'var(--pot-risk)' : 'var(--pot-safe)'} stopOpacity="0" />
            </linearGradient>
          </defs>
          {chart.yLabels.map(label => <line key={'g' + label.y} x1={chart.plotLeft} x2={chart.plotRight} y1={label.y} y2={label.y} stroke="rgba(236,244,238,.06)" strokeDasharray="4 4" />)}
          {chart.yLabels.map(label => <text key={label.text + label.y} x={chart.width - 4} y={label.y} textAnchor="end" fontSize="11" fill="var(--pot-text-3)" fontFamily="var(--pot-font-mono)">{label.text}</text>)}
          {chart.xLabels.map(label => <text key={label.text + label.x} x={label.x} y={chart.height - 6} textAnchor="middle" fontSize="11" fill="var(--pot-text-3)" fontFamily="var(--pot-font-mono)">{chartAxisLabel(label.text, windowKey)}</text>)}
          <path d={linePath(chart) + ' L' + chart.plotRight.toFixed(1) + ' ' + (chart.height - 22 - Math.round(chart.height * 0.22)).toFixed(1) + ' L' + chart.plotLeft.toFixed(1) + ' ' + (chart.height - 22 - Math.round(chart.height * 0.22)).toFixed(1) + ' Z'} fill={'url(#pot-area-' + windowKey + ')'} />
          <path d={linePath(chart)} fill="none" stroke={change != null && change < 0 ? 'var(--pot-risk)' : 'var(--pot-safe)'} strokeWidth="2.2" strokeLinejoin="round" />
          {chart.candles.map((candle, index) => {
            const span = chart.plotRight - chart.plotLeft;
            const wide = chart.candles.length < 8;
            const slot = span / chart.candles.length;
            const x = wide ? chart.plotLeft + index * slot + slot * 0.15 : candle.x;
            const w = wide ? Math.max(2, slot * 0.7) : candle.w;
            return <g key={candle.time + ':' + index} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)} onClick={() => setActive(index)}>
              {candle.volume > 0 ? <rect x={x} y={candle.volY} width={w} height={candle.volH} fill={candle.up ? 'var(--pot-safe)' : 'var(--pot-risk)'} opacity="0.45" /> : null}
            </g>;
          })}
        </svg>
        {picked ? <p className={styles.tooltip} role="status">{new Date(picked.time * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · O {formatTokenPrice(picked.open)} H {formatTokenPrice(picked.high)} L {formatTokenPrice(picked.low)} C {formatTokenPrice(picked.close)}{picked.volume > 0 ? ' · Vol ' + usd.format(picked.volume) : ''}</p> : null}
      </div>
      {lead ? <p className={styles.chipRow}>
        {[['5m', lead.changes.m5], ['1h', lead.changes.h1], ['6h', lead.changes.h6], ['24h', lead.changes.h24]].filter(([, value]) => typeof value === 'number').map(([label, value]) =>
          <span key={String(label)} className="pot-pill" data-tone={Number(value) < 0 ? 'risk' : Number(value) > 0 ? 'safe' : 'idle'} style={{ height: 26 }}>{Number(value) < 0 ? down : up}{label} {Number(value) > 0 ? '+' : ''}{Number(value).toFixed(2)}%</span>)}
        <span className="pot-cell__note">Times in UTC</span>
      </p> : <p className="pot-cell__note">Times in UTC</p>}
      {depth.ohlcvEndpoint ? <p className="pot-credit"><a href={depth.ohlcvSourceUrl || depth.sourceUrl || 'https://www.coingecko.com/en/api'} {...external}>{depth.ohlcvAttribution || 'Data by CoinGecko API'}</a></p> : null}
    </section> : unavailable ? <div><p className="pot-hero__sub">{unavailable}</p><ApiCaption on={labelsOn} figureKey="ohlcv" provider={depth.chartSource} asOf={depth.fetchedAt} status="unavailable" /></div> : null}
    {depth.pools?.length ? <section className="pot-card">
      <div className="pot-card__head"><h2 className="pot-card__title">{wsol ? 'wSOL pools' : 'Top pools'}</h2>{depth.poolsAttribution ? <a className="pot-credit" href={depth.poolsSourceUrl || 'https://www.coingecko.com/en/api'} {...external}>{depth.poolsAttribution}</a> : null}</div>
      <ul className="pot-list">{depth.pools.map(row => <li key={row.pool} className="pot-row" data-flagged={row.flagged ? '1' : undefined} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'center' }}>
        <span style={{ minWidth: 0 }}><a href={row.href} {...external}>{row.name || row.pool.slice(0, 4)}</a>{pool && row.pool === pool ? <> <span className="pot-tag">Used for verdict</span></> : null}{row.flagged ? <small> Pool reserve far above volume</small> : null}</span>
        <span className="num" style={{ textAlign: 'right', minWidth: 0 }}>{usd.format(row.liquidityUsd)}{row.volumeUsd != null ? <small style={{ display: 'block', color: 'var(--pot-text-3)' }}>Vol {usd.format(row.volumeUsd)}</small> : null}</span>
        <span style={{ gridColumn: '1 / -1', minWidth: 0 }}><ApiCaption on={labelsOn} figureKey="pools" provider={providerFromCredit(depth.poolsAttribution)} asOf={depth.fetchedAt} /></span>
      </li>)}</ul>
    </section> : null}
    {trades.length ? <section className="pot-card">
      <div className="pot-card__head"><h2 className="pot-card__title">Recent trades</h2></div>
      {tradeSummary ? <p className="pot-hero__sub" style={{ marginBottom: 12 }}>{tradeSummary.text}</p> : null}
      <div className="pot-split" role="img" aria-label={trades.length - sellTrades.length + ' buys and ' + sellTrades.length + ' sells'} style={{ marginBottom: 14 }}>
        <i className="pot-buy" style={{ flex: trades.length - sellTrades.length, background: 'currentColor', minWidth: trades.length - sellTrades.length ? 4 : 0 }} />
        <i className="pot-sell" style={{ flex: sellTrades.length, background: 'currentColor', minWidth: sellTrades.length ? 4 : 0 }} />
      </div>
      <div className="pot-list">{shownTrades.map(trade => {
        const side = trade.kind === 'sell' ? 'Sell' : trade.kind === 'buy' ? 'Buy' : trade.kind;
        const who = trade.wallet ? trade.wallet.slice(0, 3) + '…' + trade.wallet.slice(-3) : '';
        const when = ago(trade.at);
        return <a key={trade.href} className="pot-row" href={trade.href} {...external} style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr) auto', alignItems: 'center', gap: 8, textDecoration: 'none', color: 'inherit' }}>
          <span className={trade.kind === 'sell' ? 'pot-sell' : 'pot-buy'} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600, fontSize: 13 }}>{trade.kind === 'sell' ? down : up}{side}</span>
          <span className="pot-mono" style={{ color: 'var(--pot-text-3)', fontSize: 12, minWidth: 0 }}>{who ? <span>{who}</span> : null}{who && when ? ' · ' : null}{when ? <time dateTime={trade.at}>{'trade time ' + when}</time> : null}</span>
          <b className="num">{usd.format(trade.volumeUsd)}</b>
          <span style={{ gridColumn: '1 / -1', minWidth: 0 }}><ApiCaption on={labelsOn} figureKey="trades" provider={providerFromCredit(depth.tradesAttribution || depth.attribution)} asOf={depth.fetchedAt} /></span>
        </a>;
      })}</div>
      {trades.length > 4 ? <button type="button" className="pot-btn pot-btn--sm" style={{ marginTop: 10 }} onClick={() => setMoreTrades(open => !open)}>{moreTrades ? 'Show less' : 'Show more'}</button> : null}
    </section> : null}
  </div>;
}
