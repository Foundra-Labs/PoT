'use client';
import { isLiveScanNetwork } from '@/lib/proof/live-networks.mjs';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Loader2, RefreshCw } from 'lucide-react';
import { chartEmbedUrl, chartHref, chartReturnHref, chartTargetFromSearch, chartWindows, loadPoolChart, loadTokenMarket, marketPoolAddress, type ChartCandle, type ChartSnapshot, type ChartWindow, type MarketChartTarget, type TokenMarketLookup } from '@/lib/proof/market-chart';
import styles from './pool-chart.module.css';
import TokenIcon from './token-icon';
const chartRanges = Object.keys(chartWindows) as ChartWindow[];
const networks = { solana: 'Solana', bsc: 'BNB Smart Chain', robinhood: 'Robinhood Chain' };
const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 6 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeStyle: 'short' });
const refreshInterval = 20_000;

function Candlesticks({ bars, label }: { bars: ChartCandle[]; label: string }) {
  const [active, setActive] = useState<number>();
  const selected = bars.find(bar => bar.time === active) ?? bars.at(-1)!;
  const width = 520, left = 10, right = 410, top = 13, bottom = 183, volumeBottom = 220;
  const low = Math.min(...bars.map(bar => bar.low)), high = Math.max(...bars.map(bar => bar.high));
  const pad = high === low ? high * .015 : (high - low) * .065;
  const floor = Math.max(0, low - pad), ceiling = high + pad;
  const first = bars[0].time, last = bars.at(-1)!.time;
  const x = (seconds: number) => first === last ? (left + right) / 2 :
    left + 9 + (seconds - first) / (last - first) * (right - left - 18);
  const y = (value: number) => bottom - ((value - floor) / (ceiling - floor)) * (bottom - top);
  const maxVolume = Math.max(...bars.map(bar => bar.volume), 1);
  const barWidth = Math.min(13, Math.max(2.4, (right - left) / (Math.max(bars.length, 12) * 1.65)));
  const axes = [1, 2 / 3, 1 / 3, 0].map(ratio => floor + ratio * (ceiling - floor));

  return <div className={styles.chart}>
    <div className={styles.summary} aria-label="Selected candle">
      <strong>{time.format(selected.time * 1000)}</strong>
      <span>O {price.format(selected.open)}</span>
      <span>H {price.format(selected.high)}</span>
      <span>L {price.format(selected.low)}</span>
      <span>C {price.format(selected.close)}</span>
      <span>Vol {usd.format(selected.volume)}</span>
    </div>
    <svg viewBox={'0 0 ' + width + ' 244'} role="img" aria-label={label + ' price and volume candlesticks in USD'}
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const hover = (event.clientX - rect.left) / rect.width * width;
        const nearest = bars.reduce((best, bar) => Math.abs(x(bar.time) - hover) < Math.abs(x(best.time) - hover) ? bar : best, bars[0]);
        setActive(nearest.time);
      }} onPointerLeave={() => setActive(undefined)}>
      {axes.map((value, index) => <g key={index} className={styles.grid}>
        <line x1={left} x2={right} y1={y(value)} y2={y(value)}/>
        <text x={right + 8} y={y(value) + 4}>{price.format(value)}</text>
      </g>)}
      <line className={styles.crosshair} x1={x(selected.time)} x2={x(selected.time)} y1={top} y2={volumeBottom}/>
      {bars.map(bar => {
        const color = bar.close >= bar.open ? 'var(--pot-gain)' : 'var(--pot-loss)';
        const point = x(bar.time);
        const volumeHeight = bar.volume / maxVolume * 27;
        return <g key={bar.time} fill={color}>
          <line x1={point} x2={point} y1={y(bar.high)} y2={y(bar.low)} stroke={color} strokeWidth="1.25"/>
          <rect x={point - barWidth / 2} y={Math.min(y(bar.open), y(bar.close))} width={barWidth}
            height={Math.max(1.4, Math.abs(y(bar.open) - y(bar.close)))} rx="1"/>
          <rect x={point - barWidth / 2} y={volumeBottom - volumeHeight} width={barWidth} height={volumeHeight} opacity=".48"/>
        </g>;
      })}
      <g className={styles.grid}>
        <text x={left} y="239">{time.format(first * 1000)}</text>
        {first !== last && <text x={right} textAnchor="end" y="239">{time.format(last * 1000)}</text>}
      </g>
    </svg>
  </div>;
}

function LiveChart({ target }: { target: MarketChartTarget }) {
  const loadNow = useRef<() => void>(() => {});
  const heading = useId();
  const [range, setRange] = useState<ChartWindow>('1H');
  const [data, setData] = useState<{ range: ChartWindow; snapshot: ChartSnapshot }>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [providerChart, setProviderChart] = useState(false);
  const snapshot = data?.range === range ? data.snapshot : undefined;
  const pool = marketPoolAddress(target.network, target.pool);

  useEffect(() => {
    if (providerChart) return;
    const controller = new AbortController();
    let working = false;
    let lastAttempt = 0;
    async function refresh() {
      if (working || controller.signal.aborted || document.hidden) return;
      working = true;
      lastAttempt = Date.now();
      setLoading(true);
      try {
        const snapshot = await loadPoolChart(target, range, controller.signal);
        if (!controller.signal.aborted) { setData({ range, snapshot }); setFailed(false); }
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
          setData(undefined);
          setProviderChart(true);
        }
      }
      finally {
        working = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    const onVisible = () => { if (Date.now() - lastAttempt >= refreshInterval) void refresh(); };
    loadNow.current = () => { if (Date.now() - lastAttempt >= 3000) void refresh(); };
    void refresh();
    const timer = window.setInterval(onVisible, refreshInterval);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [range, target, providerChart]);

  const last = snapshot?.bars.at(-1);
  const first = snapshot?.bars[0];
  const change = first && last ? (last.close - first.open) / first.open * 100 : undefined;
  const name = snapshot?.token?.name || target.name;
  return <section className={styles.panel} aria-labelledby={heading}>
    <div className={styles.content}>
      <header className={styles.header}>
        <TokenIcon url={target.icon} mint={target.mint} network={target.network} label={name} size={48}/>
        <div><span>{networks[target.network]} · Pool chart</span><h2 id={heading}>{name}</h2>{snapshot?.pair && <small>{snapshot.pair}</small>}</div>
      </header>
      {!providerChart && <div className={styles.toolbar}>
        <div className={styles.price}>
          {last && <><strong>{price.format(last.close)}</strong>
            {change !== undefined && Number.isFinite(change) && <span data-down={change < 0}>{change >= 0 ? '+' : ''}{change.toFixed(2)}%</span>}</>}
        </div>
        <div className={styles.controls}>
          <div className={styles.ranges} role="group" aria-label="Chart range">
            {chartRanges.map(option => <button key={option} type="button" aria-pressed={range === option} onClick={() => {
              if (range !== option) { setRange(option); setLoading(true); setFailed(false); }
            }}>{option}</button>)}
          </div>
          <button type="button" aria-label="Refresh chart" title="Refresh chart" className="workspace-icon-button" disabled={loading}
            onClick={() => loadNow.current()}><RefreshCw size={16} className={loading ? 'spin' : ''}/></button>
        </div>
      </div>}
      {providerChart ? <iframe className={styles.providerChart} title={name + ' live GeckoTerminal chart'}
        src={chartEmbedUrl(target)} allow="clipboard-write" allowFullScreen referrerPolicy="no-referrer"/> :
      snapshot?.bars.length ? <Candlesticks key={range} bars={snapshot.bars} label={name}/> :
        <div className={styles.empty} role="status">{loading ? <><Loader2 size={19} className="spin"/> Loading pool prices…</> :
          failed ? 'Price history is temporarily unavailable.' : 'No trades were reported in this window.'}</div>}
      <div className={styles.feed}>
        {providerChart ? <><span role="status">The price service is unavailable. Showing the GeckoTerminal chart.</span><button type="button" className="workspace-text-link" onClick={() => { setProviderChart(false); setFailed(false); setLoading(true); }}>Retry price service<RefreshCw size={13}/></button></> : <>
          {failed && <span role="status">Refresh failed. A current price snapshot is unavailable.</span>}
          {last && <span>Last candle {dateTime.format(last.time * 1000)}</span>}
          {snapshot && <span>GeckoTerminal · checked {time.format(snapshot.checkedAt)}</span>}
        </>}
      </div>
      {pool && <footer className={styles.links}>
        <a href={'https://www.geckoterminal.com/' + target.network + '/pools/' + pool} target="_blank" rel="noreferrer">GeckoTerminal <ArrowUpRight size={14}/></a>
        {target.network !== 'robinhood' && <a href={'https://dexscreener.com/' + target.network + '/' + pool} target="_blank" rel="noreferrer">DEX Screener <ArrowUpRight size={14}/></a>}
      </footer>}
    </div>
  </section>;
}

function TokenMarketPage({ target }: { target: MarketChartTarget }) {
  const [lookup, setLookup] = useState<TokenMarketLookup>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    void loadTokenMarket(target, controller.signal).then(result => {
      if (!controller.signal.aborted) setLookup(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Token market data is unavailable.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [target, attempt]);
  const resolved = useMemo(() => lookup?.pool ? { ...target, pool: lookup.pool,
    name: lookup.symbol || lookup.name || target.name, icon: lookup.icon || target.icon } : null, [target, lookup]);
  const retry = () => { setLoading(true); setLookup(undefined); setError(''); setAttempt(value => value + 1); };
  return <>
    {resolved && lookup ? <><div className={styles.resolution}>Selected active pool · {lookup.source} · liquidity {usd.format(lookup.liquidityUsd!)} · 1h volume {usd.format(lookup.volume1hUsd!)} · checked {dateTime.format(lookup.checkedAt)}. Highest observed liquidity among eligible returned pools.{lookup.partial ? ' Some market sources were unavailable.' : ''}<br/><code>{lookup.pool}</code></div><LiveChart key={resolved.network + ':' + resolved.mint + ':' + resolved.pool} target={resolved}/></> :
      <section className={styles.panel} aria-label="Token market lookup"><div className={styles.content}>
        <header className={styles.header}><TokenIcon url={target.icon} mint={target.mint} network={target.network} label={target.name} size={42}/><div><span>{networks[target.network]} · Exact token</span><h2>{target.name}</h2></div></header>
        <div className={styles.empty} role="status">{loading ? <><Loader2 size={18} className="spin"/>Finding an active pool for this contract…</> :
          error || (lookup?.reason === 'source-unavailable' ? 'The market providers are unavailable. A current pool could not be verified.' : 'No matching pool with positive liquidity and trading volume in the last hour was returned. No chart has been substituted.')}</div>
        {!loading && <div className={styles.lookupActions}><button type="button" onClick={retry}><RefreshCw size={14}/>Retry market lookup</button>{lookup?.partial && <small>Some market sources were unavailable.</small>}</div>}
      </div></section>}
  </>;
}

export function PoolChartPage() {
  const [target, setTarget] = useState<MarketChartTarget | null>();
  const [returnHref, setReturnHref] = useState('/?view=tokens');
  useEffect(() => {
    const sync = () => {
      setTarget(chartTargetFromSearch(window.location.search));
      const explicit = chartReturnHref(new URLSearchParams(window.location.search).get('returnTo'));
      let previous: string | undefined;
      try {
        const from = new URL(document.referrer);
        if (from.origin === window.location.origin) previous = chartReturnHref(from.pathname + from.search);
      } catch { /* A direct token link has no previous workspace. */ }
      setReturnHref(explicit || previous || '/?view=tokens');
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const explorer = target?.mint ? target.network === 'solana' ? 'https://solscan.io/token/' + target.mint
    : target.network === 'bsc' ? 'https://bscscan.com/token/' + target.mint
      : 'https://robinhoodchain.blockscout.com/token/' + target.mint : null;

  return <div className={styles.page}>
    <a className={styles.back} href={returnHref}><ArrowLeft size={17}/>Back</a>
    <header className="workspace-heading"><div><h1>Token market</h1><p>Exact contract, active pool and price history.</p></div></header>
    {target?.mint && <div className={styles.identity}><span>{networks[target.network]} contract</span><code>{target.mint}</code>{explorer && <a href={explorer} target="_blank" rel="noreferrer">Explorer <ArrowUpRight size={12}/></a>}{target.pool && <small>Selected pool <code>{target.pool}</code></small>}</div>}
    {target ? !isLiveScanNetwork(target.network) ? <p role="status">Live charts for this network are retired. The original snapshot is still in Saved Scans.</p> : target.pool ? <LiveChart key={target.network + ':' + target.pool + ':' + target.mint} target={target}/> : <TokenMarketPage key={target.network + ':' + target.mint} target={target}/> : <p role="status">
      {target === undefined ? 'Opening token…' : 'This token link is invalid. Open a token from the scanner.'}
    </p>}
  </div>;
}

export default function PoolChartButton({ target, className, children, title, 'aria-label': ariaLabel }: {
  target: MarketChartTarget; className?: string; children: ReactNode; title?: string; 'aria-label'?: string;
}) {
  const href = chartHref(target);
  const rememberSource = (event: MouseEvent<HTMLAnchorElement>) => {
    const returnTo = chartReturnHref(window.location.pathname + window.location.search + window.location.hash);
    const withReturn = chartHref(target, returnTo);
    if (withReturn) event.currentTarget.href = withReturn;
  };
  return href ? <a className={className} href={href} title={title} aria-label={ariaLabel} onClick={rememberSource} onAuxClick={rememberSource} onContextMenu={rememberSource}>{children}</a> : <span className={className}>{children}</span>;
}
