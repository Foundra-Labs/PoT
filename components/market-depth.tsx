'use client';

import { useEffect, useRef, useState } from 'react';
import { candleChart } from '@/lib/proof/feed-chart.mjs';
import { chartAxisLabel, chartUnavailableLine, priceChangeClass, sellSummary } from '@/lib/proof/market-depth.mjs';
import { formatCompactUsd, formatTokenPrice } from '@/lib/proof/readout.mjs';
import { ApiCaption, providerFromCredit } from '@/lib/proof/api-sources.mjs';
import { DATA_VIA_COINGECKO_GT, POWERED_BY_COINGECKO } from '@/lib/proof/token-info.mjs';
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

const windows = ['1m', '15m', '1hr', '4hr', '24hr', 'w'] as const;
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

function CoinGeckoCite({ label }: { label?: string | null }) {
  const terminal = /GeckoTerminal/i.test(label || '');
  const dex = /\bDEX Screener\b/i.test(label || '');
  return <p className="pot-cg-cite"><a href="https://www.coingecko.com/en/api" {...external}>{POWERED_BY_COINGECKO}</a>{terminal ? <> · <a href="https://www.geckoterminal.com" {...external}>{DATA_VIA_COINGECKO_GT}</a></> : null}{dex ? <span> · Data by DEX Screener</span> : null}</p>;
}

export function useMarketDepth(mint: string | null, initialDepth: Depth | null = null) {
  const [windowKey, setWindowKey] = useState<(typeof windows)[number]>('24hr');
  const [depth, setDepth] = useState<Depth | null>(initialDepth);
  useEffect(() => {
    if (!mint) return undefined;
    const stop = new AbortController();
    const query = '/api/market-depth?mint=' + encodeURIComponent(mint) + '&window=' + windowKey;
    void fetch(query, { cache: 'no-store', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(6000)]) }).then(async response => {
      const data: unknown = await response.json();
      if (stop.signal.aborted) return;
      if (response.ok && data && typeof data === 'object' && (data as Depth).kind === 'depth') setDepth(data as Depth);
      else setDepth(null);
    }).catch(() => { if (!stop.signal.aborted) setDepth(null); });
    return () => stop.abort();
  }, [mint, windowKey]);
  return { windowKey, setWindowKey, depth };
}

export function DepthChart({ depth, windowKey, setWindowKey, pool, wsol = false, labelsOn = false }: {
  depth: Depth | null; windowKey: (typeof windows)[number]; setWindowKey: (value: (typeof windows)[number]) => void;
  pool?: string; wsol?: boolean; labelsOn?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState({ w: 320, h: 160 });
  useEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver !== 'function') return undefined;
    const measure = () => {
      const width = Math.max(280, Math.round(node.clientWidth || 320));
      const height = Math.max(160, Math.round(node.clientHeight || 160));
      setPlot(current => current.w === width && current.h === height ? current : { w: width, h: height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [depth, windowKey]);
  const chart = candleChart(depth?.candles || [], plot.w, plot.h);
  const unavailable = !chart && depth?.chartSource ? chartUnavailableLine(depth.chartSource) : null;
  const lead = depth?.pools?.find(row => row.pool === pool) || depth?.pools?.find(row => !row.flagged) || null;
  const picked = active != null && chart ? chart.candles[active] : null;
  const priceLabel = wsol ? 'wSOL pool price' : 'Price';
  const last = chart?.candles[chart.candles.length - 1];
  const first = chart?.candles[0];
  const lastPrice = last?.close ?? null;
  const openPrice = first?.open ?? null;
  const change = lastPrice != null && openPrice != null && openPrice > 0 ? ((lastPrice - openPrice) / openPrice) * 100 : null;
  if (!depth || (!chart && !unavailable)) return unavailable && depth ? <div><p className="pot-hero__sub">{unavailable}</p><ApiCaption on={labelsOn} figureKey="ohlcv" provider={depth.chartSource} asOf={depth.fetchedAt} status="unavailable" /></div> : null;
  if (!chart || !depth) return null;
  const stroke = change != null && change < 0 ? 'var(--pot-risk)' : 'var(--pot-safe)';
  return <section className="pot-card pot-chartcard" data-depth="chart" aria-label={priceLabel}>
      <div className="pot-chartbar">
        <b className="num">{lastPrice != null ? formatTokenPrice(lastPrice) : priceLabel}</b>
        {priceChangeClass(change) === 'up' || priceChangeClass(change) === 'down' ? <span className={priceChangeClass(change) === 'down' ? 'pot-delta pot-down' : 'pot-delta pot-up'}>{priceChangeClass(change) === 'down' ? down : up}{change! > 0 ? '+' : ''}{change!.toFixed(1)}%</span> : null}
        <span className="pot-cell__note">High {formatTokenPrice(chart.high)} · Low {formatTokenPrice(chart.low)}</span>
        <ApiCaption on={labelsOn} figureKey="ohlcv" provider={providerFromCredit(depth.ohlcvAttribution) || depth.chartSource} asOf={depth.fetchedAt} />
        <div className="pot-seg" role="group" aria-label="Timeframe">
          {windows.map(item => <button key={item} type="button" aria-pressed={item === windowKey} onClick={() => setWindowKey(item)}>{item}</button>)}
        </div>
      </div>
      <div ref={frame} className={styles.chartWrap + ' pot-chart'}>
        <svg className="pot-chart__svg" viewBox={'0 0 ' + chart.width + ' ' + chart.height} preserveAspectRatio="none" role="img" aria-label={priceLabel + '. Times in UTC.'}>
          <rect width={chart.width} height={chart.height} fill="#090D0C" />
          <defs>
            <linearGradient id={'pot-area-' + windowKey} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.3" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0" />
            </linearGradient>
          </defs>
          {chart.yLabels.map(label => <line key={'g' + label.y} x1={chart.plotLeft} x2={chart.plotRight} y1={label.y} y2={label.y} stroke="rgba(236,244,238,.06)" strokeDasharray="4 4" />)}
          {chart.yLabels.map(label => <text key={label.text + label.y} x={chart.width - 4} y={label.y} textAnchor="end" fontSize="11" fill="var(--pot-text-3)" fontFamily="var(--pot-font-mono)">{label.text}</text>)}
          {chart.xLabels.map(label => <text key={label.text + label.x} x={label.x} y={chart.height - 6} textAnchor="middle" fontSize="11" fill="var(--pot-text-3)" fontFamily="var(--pot-font-mono)">{chartAxisLabel(label.text, windowKey)}</text>)}
          <path d={linePath(chart) + ' L' + chart.plotRight.toFixed(1) + ' ' + chart.areaBase.toFixed(1) + ' L' + chart.plotLeft.toFixed(1) + ' ' + chart.areaBase.toFixed(1) + ' Z'} fill={'url(#pot-area-' + windowKey + ')'} />
          <path d={linePath(chart)} fill="none" stroke={stroke} strokeWidth="1.5" strokeLinejoin="round" />
          {chart.candles.map((candle, index) => {
            const span = chart.plotRight - chart.plotLeft;
            const wide = chart.candles.length < 8;
            const slot = span / chart.candles.length;
            const x = wide ? chart.plotLeft + index * slot + slot * 0.15 : candle.x;
            const w = wide ? Math.max(1, slot * 0.55) : Math.max(1, candle.w);
            const ink = candle.up ? 'var(--pot-safe)' : 'var(--pot-risk)';
            return <g key={candle.time + ':' + index} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)} onClick={() => setActive(index)}>
              <line x1={candle.cx} x2={candle.cx} y1={candle.yHigh} y2={candle.yLow} stroke={ink} strokeWidth="1" />
              {candle.volume > 0 ? <rect x={x} y={candle.volY} width={w} height={Math.min(22, candle.volH)} fill={ink} opacity="0.45" /> : null}
            </g>;
          })}
        </svg>
      </div>
      {picked ? <p className={styles.tooltip + ' pot-chart__tip'} role="status">{new Date(picked.time * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · O {formatTokenPrice(picked.open)} H {formatTokenPrice(picked.high)} L {formatTokenPrice(picked.low)} C {formatTokenPrice(picked.close)}{picked.volume > 0 ? ' · Vol ' + usd.format(picked.volume) : ''}</p> : null}
      {lead ? <p className={styles.chipRow}>
        {[['5m', lead.changes.m5], ['1h', lead.changes.h1], ['6h', lead.changes.h6], ['24h', lead.changes.h24]].filter(([, value]) => typeof value === 'number').map(([label, value]) =>
          <span key={String(label)} className="pot-pill" data-tone={Number(value) < 0 ? 'risk' : Number(value) > 0 ? 'safe' : 'idle'} style={{ height: 26 }}>{Number(value) < 0 ? down : up}{label} {Number(value) > 0 ? '+' : ''}{Number(value).toFixed(2)}%</span>)}
        <span className="pot-cell__note">Times in UTC</span>
      </p> : <p className="pot-cell__note">Times in UTC</p>}
      {depth.ohlcvEndpoint ? <p className="pot-credit"><a href={depth.ohlcvSourceUrl || depth.sourceUrl || 'https://www.coingecko.com/en/api'} {...external}>{depth.ohlcvAttribution || 'Data by CoinGecko API'}</a></p> : null}
      <CoinGeckoCite label={depth.ohlcvAttribution || depth.chartSource || 'CoinGecko'} />
    </section>;
}

function cappedRows<T>(rows: T[], open: boolean) {
  return open ? rows : rows.slice(0, 5);
}

export function DepthPools({ depth, pool, wsol = false, labelsOn = false }: { depth: Depth | null; pool?: string; wsol?: boolean; labelsOn?: boolean }) {
  const [more, setMore] = useState(false);
  const rows = depth?.pools || [];
  if (!rows.length || !depth) return null;
  const shown = cappedRows(rows, more);
  return <section className="pot-card" data-depth="pools">
    <div className="pot-card__head"><h2 className="pot-card__title">{wsol ? 'wSOL pools' : 'Top pools'}</h2>{depth.poolsAttribution ? <a className="pot-credit" href={depth.poolsSourceUrl || 'https://www.coingecko.com/en/api'} {...external}>{depth.poolsAttribution}</a> : null}</div>
    <CoinGeckoCite label={depth.poolsAttribution || 'CoinGecko'} />
    <ul className="pot-list">{shown.map(row => <li key={row.pool} className="pot-row" data-flagged={row.flagged ? '1' : undefined} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'center' }}>
      <span style={{ minWidth: 0 }}><a href={row.href} {...external}>{row.name || row.pool.slice(0, 4)}</a>{pool && row.pool === pool ? <> <span className="pot-tag">Used for verdict</span></> : null}{row.flagged ? <small> Pool reserve far above volume</small> : null}</span>
      <span className="num" style={{ textAlign: 'right', minWidth: 0 }}>{usd.format(row.liquidityUsd)}{row.volumeUsd != null ? <small style={{ display: 'block', color: 'var(--pot-text-3)' }}>Vol {usd.format(row.volumeUsd)}</small> : null}</span>
      <span style={{ gridColumn: '1 / -1', minWidth: 0 }}><ApiCaption on={labelsOn} figureKey="pools" provider={providerFromCredit(depth.poolsAttribution)} asOf={depth.fetchedAt} /></span>
    </li>)}</ul>
    {rows.length > 5 ? <button type="button" className="pot-btn pot-btn--sm" style={{ marginTop: 10 }} onClick={() => setMore(open => !open)}>{more ? 'Show less' : 'Show more'}</button> : null}
  </section>;
}

export function DepthTrades({ depth, labelsOn = false }: { depth: Depth | null; labelsOn?: boolean }) {
  const [more, setMore] = useState(false);
  const trades = depth?.trades || [];
  if (!trades.length || !depth) return null;
  const sellTrades = trades.filter(trade => trade.kind === 'sell');
  const shown = cappedRows(trades, more);
  const tradeSummary = sellSummary(trades, (value: number) => formatCompactUsd(value) || '');
  return <section className="pot-card" data-depth="trades">
    <div className="pot-card__head"><h2 className="pot-card__title">Recent trades</h2></div>
    <CoinGeckoCite label={depth.tradesAttribution || depth.attribution || 'CoinGecko'} />
    {tradeSummary ? <p className="pot-hero__sub" style={{ marginBottom: 12 }}>{tradeSummary.text}</p> : null}
    <div className="pot-split" role="img" aria-label={trades.length - sellTrades.length + ' buys and ' + sellTrades.length + ' sells'} style={{ marginBottom: 14 }}>
      <i className="pot-buy" style={{ flex: trades.length - sellTrades.length, background: 'currentColor', minWidth: trades.length - sellTrades.length ? 4 : 0 }} />
      <i className="pot-sell" style={{ flex: sellTrades.length, background: 'currentColor', minWidth: sellTrades.length ? 4 : 0 }} />
    </div>
    <div className="pot-list">{shown.map(trade => {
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
    {trades.length > 5 ? <button type="button" className="pot-btn pot-btn--sm" style={{ marginTop: 10 }} onClick={() => setMore(open => !open)}>{more ? 'Show less' : 'Show more'}</button> : null}
  </section>;
}

export default function MarketDepth({ mint, pool, wsol = false, labelsOn = false, initialDepth = null }: { mint: string; pool?: string; wsol?: boolean; labelsOn?: boolean; initialDepth?: Depth | null }) {
  const { windowKey, setWindowKey, depth } = useMarketDepth(mint, initialDepth);
  if (!depth) return null;
  return <div className="pot-stack" aria-label={wsol ? 'wSOL pools' : 'Market depth'}>
    <DepthChart depth={depth} windowKey={windowKey} setWindowKey={setWindowKey} pool={pool} wsol={wsol} labelsOn={labelsOn} />
    <DepthPools depth={depth} pool={pool} wsol={wsol} labelsOn={labelsOn} />
    <DepthTrades depth={depth} labelsOn={labelsOn} />
  </div>;
}
