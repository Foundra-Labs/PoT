'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { demoCapacityMessage } from '@/lib/proof/scanner-summary.mjs';
import { shownPoolLiquidity } from '@/lib/proof/shown-pool-liquidity.mjs';
import { formatTokenPrice } from '@/lib/proof/readout.mjs';
import styles from './mint-quick-check.module.css';

export type Snapshot = {
  kind: 'market';
  mint: string;
  pool: string;
  source: 'CoinGecko' | 'GeckoTerminal' | 'DEX Screener';
  checkedAt: string;
  priceUsd: number | null;
  liquidityUsd?: number | null;
  liquiditySource?: 'vaults' | 'warning' | 'unknown';
  vaultLiquidityUsd?: number | null;
  vaultObservedAt?: string | null;
  vaultWarnings?: { status?: string }[];
  volume24hUsd: number | null;
  change24h: number | null;
  marketCapUsd?: number;
  lp?: {
    status: 'burned' | 'locked' | 'withdrawn' | 'withdrawable' | 'not-verified';
    reason: string;
    href?: string;
    slot?: number | null;
    unavailable?: 'source unavailable';
    poolSupply?: string;
    ladder?: { burned: string; locked: string; wallets: string; largest: string; walletCount: number };
    bars?: { pct: number; emphasis?: boolean; label?: string }[];
  };
  identity?: PoolIdentity | null;
};

export type PoolPartial = { provider: 'GeckoTerminal' | 'DEX Screener'; label: string; asOf?: string };

export type PoolIdentity = {
  source: 'CoinGecko' | 'GeckoTerminal';
  checkedAt: string;
  pool: string;
  priceUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  change24h: number | null;
  marketCapUsd: number | null;
};

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2,
});
const WSOL = 'So11111111111111111111111111111111111111112';
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const optionalNumber = (value: unknown) => value === null || number(value);

function isIdentity(value: unknown): value is PoolIdentity {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<PoolIdentity>;
  return (data.source === 'CoinGecko' || data.source === 'GeckoTerminal') &&
    typeof data.checkedAt === 'string' && Number.isFinite(Date.parse(data.checkedAt)) &&
    typeof data.pool === 'string' && address.test(data.pool) &&
    (data.liquidityUsd == null || number(data.liquidityUsd)) &&
    optionalNumber(data.priceUsd) && optionalNumber(data.volume24hUsd) && optionalNumber(data.change24h) &&
    (data.marketCapUsd == null || number(data.marketCapUsd));
}

function partialsOf(value: unknown): PoolPartial[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { partials?: unknown }).partials)) return [];
  return (value as { partials: unknown[] }).partials.flatMap(row => {
    if (!row || typeof row !== 'object') return [];
    const data = row as Partial<PoolPartial>;
    if ((data.provider !== 'GeckoTerminal' && data.provider !== 'DEX Screener') || typeof data.label !== 'string' || !data.label) return [];
    return [{ provider: data.provider, label: data.label, asOf: typeof data.asOf === 'string' ? data.asOf : '' }];
  });
}

function isSnapshot(value: unknown, mint: string, pool?: string): value is Snapshot {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<Snapshot>;
  return data.kind === 'market' && data.mint === mint && typeof data.pool === 'string' && address.test(data.pool) && (!pool || data.pool === pool) &&
    (data.source === 'CoinGecko' || data.source === 'GeckoTerminal' || data.source === 'DEX Screener') &&
    typeof data.checkedAt === 'string' && Number.isFinite(Date.parse(data.checkedAt)) &&
    (data.liquidityUsd == null || number(data.liquidityUsd)) && optionalNumber(data.priceUsd) &&
    optionalNumber(data.volume24hUsd) && optionalNumber(data.change24h);
}

export default function MintMarketSnapshot({ mint, pool, auto = false, onComplete }: { mint: string; pool?: string; auto?: boolean; onComplete?: (value: Snapshot | null, identity?: PoolIdentity | null, partials?: PoolPartial[]) => void }) {
  const [market, setMarket] = useState<Snapshot | null>(null);
  const [identity, setIdentity] = useState<PoolIdentity | null>(null);
  const [partials, setPartials] = useState<PoolPartial[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const load = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNote('');
    setMarket(null);
    setIdentity(null);
    setPartials([]);
    try {
      const response = await fetch('/api/mint-market-snapshot?mint=' + encodeURIComponent(mint) + (pool ? '&pool=' + encodeURIComponent(pool) : ''), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]), cache: 'no-store',
      });
      const data: unknown = await response.json();
      if (controller.signal.aborted) return;
      const nextIdentity = data && typeof data === 'object' && 'identity' in data && isIdentity(data.identity) ? data.identity : null;
      const nextPartials = partialsOf(data);
      setPartials(nextPartials);
      if (response.ok && isSnapshot(data, mint, pool)) {
        setMarket(data);
        setIdentity(nextIdentity);
      } else if (response.ok && data && typeof data === 'object' && 'kind' in data && (data.kind === 'no-pool' || data.kind === 'partial')) {
        setIdentity(nextIdentity);
        setNote(nextPartials.length ? '' : data.kind === 'partial' ? '' : pool ? 'No fresh snapshot was returned for the selected pool.' : nextIdentity ? '' : 'No pool with usable data was found for this exact mint.');
      } else {
        const minutes = data && typeof data === 'object' && 'retryMinutes' in data ? Number(data.retryMinutes) : 1;
        setNote(response.status === 429 ? demoCapacityMessage(minutes) : 'Market source unavailable');
      }
    } catch {
      if (!controller.signal.aborted) setNote('Market source unavailable');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  }, [mint, pool]);

  useEffect(() => {
    if (!auto) return;
    void load();
  }, [auto, load]);

  useEffect(() => { if (market || note || identity || partials.length) onComplete?.(market, identity, partials); }, [market, note, identity, partials, onComplete]);

  return <section className={styles.market} aria-label="Market snapshot">
    <h3>Market snapshot</h3>
    {!auto && !market && <button type="button" className={styles.marketButton} onClick={load} disabled={busy}>
      {busy ? 'Checking market…' : note ? 'Try market again' : 'Load market data'}
    </button>}
    <div aria-live="polite">
      {auto && busy && <p className={styles.meta}>Reading source…</p>}
      {note && <p>{note}</p>}
      {partials.map(row => <p key={row.provider}>{row.label}{row.asOf ? <> <time dateTime={row.asOf}>{'as of ' + row.asOf.slice(11, 16) + ' UTC'}</time></> : null}</p>)}
      {market && <>
        <dl>
          {market.priceUsd !== null && <div><dt>{mint === WSOL ? 'wSOL pool price' : 'Price'}</dt><dd>{formatTokenPrice(market.priceUsd)}</dd></div>}
          {shownPoolLiquidity(market) ? <div><dt>Liquidity</dt><dd>{shownPoolLiquidity(market)}</dd></div> : null}
          {market.volume24hUsd !== null && <div><dt>24h volume</dt><dd>{dollars.format(market.volume24hUsd)}</dd></div>}
          {market.change24h !== null && <div><dt>24h change</dt><dd>{market.change24h > 0 ? '+' : ''}{market.change24h.toLocaleString('en-US', { maximumFractionDigits: 2 })}%</dd></div>}
        </dl>
        <p className={styles.meta}>
          <a href={(market.source !== 'DEX Screener' ? 'https://www.geckoterminal.com/solana/pools/' : 'https://dexscreener.com/solana/') + market.pool}
            target="_blank" rel="noreferrer">View pool ↗</a>
          {' · '}{market.source === 'DEX Screener' ? 'Source: DEX Screener' : market.source === 'GeckoTerminal'
            ? <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">Data by GeckoTerminal</a>
            : <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data by CoinGecko API</a>}
          {' · Checked '}<time dateTime={market.checkedAt}>{new Date(market.checkedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</time>
          {' · One pool, not total market liquidity.'}
        </p>
        {market.lp?.reason === 'Liquidity positions are NFTs; not checked' ? <p>{market.lp.reason}{market.lp.href ? <> <a href={market.lp.href} target="_blank" rel="noreferrer">Pool ↗</a></> : null}</p>
          : market.lp?.unavailable ? <p>LP lock: source unavailable. {market.lp.reason}</p>
          : market.lp?.status === 'withdrawn' ? <p>Liquidity withdrawn. {market.lp.reason}{market.lp.href ? <> <a href={market.lp.href} target="_blank" rel="noreferrer">Evidence ↗</a></> : null}</p>
          : market.lp?.status === 'not-verified' ? <p>{market.lp.reason}{market.lp.href ? <> <a href={market.lp.href} target="_blank" rel="noreferrer">Pool ↗</a></> : null}</p>
          : market.lp ? <p>{market.lp.reason}{market.lp.href ? <> <a href={market.lp.href} target="_blank" rel="noreferrer">Evidence ↗</a></> : null}{market.lp.slot ? <small> · Finalized slot {market.lp.slot.toLocaleString('en-US')}</small> : null}</p>
          : null}
      </>}
    </div>
  </section>;
}
