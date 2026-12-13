'use client';

import { useEffect, useState } from 'react';
import { formatTokenPrice } from '@/lib/proof/readout.mjs';
import { profaneTrendName } from '@/lib/proof/trending-example.mjs';

type Pick = {
  mint: string; pool: string; name: string; symbol: string;
  liquidityUsd: number; volume1hUsd: number; change1h: number | null;
  priceUsd?: number | null; imageUrl?: string; createdAt?: string;
  proof?: { id: string; buyers: number; checkedAt: string };
};
type Featured = {
  kind: 'featured'; source: 'CoinGecko' | 'GeckoTerminal'; observedAt: number; expiresAt: number; picks: Pick[];
};
export type TrendingSelection = Pick & {
  source: Featured['source']; observedAt: number;
};

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const compact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const up = <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 7-7 7 7" /><path d="M12 19V5" /></svg>;
const down = <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg>;

function ageOf(createdAt?: string) {
  const ms = Date.now() - Date.parse(createdAt || '');
  if (!Number.isFinite(ms) || ms < 0) return '';
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return Math.max(1, Math.floor(ms / 60_000)) + 'm';
  if (hours < 48) return hours + 'h';
  return Math.floor(hours / 24) + 'd';
}

function priceText(value?: number | null) {
  if (typeof value !== 'number') return '';
  return formatTokenPrice(value) || '';
}

function isFeatured(value: unknown): value is Featured {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<Featured>;
  const now = Date.now();
  return row.kind === 'featured' && (row.source === 'CoinGecko' || row.source === 'GeckoTerminal') &&
    typeof row.observedAt === 'number' && Number.isFinite(row.observedAt) &&
    typeof row.expiresAt === 'number' && Number.isFinite(row.expiresAt) &&
    row.observedAt <= now + 30000 && row.expiresAt > now && row.expiresAt - row.observedAt <= 900_000 &&
    Array.isArray(row.picks) && row.picks.length > 0 && row.picks.length <= 3 && row.picks.every(pick =>
      pick && typeof pick.mint === 'string' && address.test(pick.mint) && typeof pick.pool === 'string' && address.test(pick.pool) &&
      typeof pick.name === 'string' && typeof pick.symbol === 'string' &&
      Number.isFinite(pick.liquidityUsd) && Number.isFinite(pick.volume1hUsd) &&
      (pick.change1h === null || Number.isFinite(pick.change1h)));
}

export function TrendingSection({ snapshot, failed = false, disabled, onCheck }: {
  snapshot: Featured | null; failed?: boolean; disabled: boolean; onCheck: (selection: TrendingSelection) => void;
}) {
  if (failed) return null;
  return <section className="pot-card" aria-labelledby="trending-home-title">
    <div className="pot-card__head">
      <h2 id="trending-home-title" className="pot-card__title"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 7h6v6" /><path d="m22 7-8.5 8.5-5-5L2 17" /></svg>Trending on Solana</h2>
      <span className="pot-eyebrow">Past hour</span>
    </div>
    {snapshot ? <div className="pot-list pot-bento">{snapshot.picks.filter(pick => !profaneTrendName(pick.name, pick.symbol)).map(pick => {
      const age = ageOf(pick.createdAt);
      const meta = ['Pool reserve ' + compact.format(pick.liquidityUsd), age ? 'Age ' + age : ''].filter(Boolean).join(' · ');
      const price = priceText(pick.priceUsd);
      const symbol = pick.symbol || pick.name || '';
      const initials = (symbol || '?').slice(0, 2).toUpperCase();
      const named = pick.name && pick.symbol && pick.name !== pick.symbol ? pick.name : '';
      return <a className="pot-row pot-trend" href={'/t/' + pick.mint} key={pick.mint} onClick={event => {
        if (disabled || Date.now() >= snapshot.expiresAt) return;
        event.preventDefault();
        onCheck({ ...pick, source: snapshot.source, observedAt: snapshot.observedAt });
      }}>
        {pick.imageUrl ? <img className="pot-avatar pot-trend__mark" src={pick.imageUrl} alt="" width={44} height={44} /> : <span className="pot-avatar pot-trend__mark" aria-hidden="true">{initials}</span>}
        <span className="pot-trend__id"><b>{symbol || pick.name}</b>{named ? <small>{named}</small> : null}{meta ? <span className="pot-trend__meta">{meta}</span> : null}</span>
        <span className="pot-trend__px">
          {price ? <b className="num pot-trend__price">{price}</b> : null}
          {pick.change1h !== null && Number(pick.change1h.toFixed(1)) !== 0 ? <span className={pick.change1h < 0 ? 'pot-delta pot-down' : 'pot-delta pot-up'}>{pick.change1h < 0 ? down : up}{Math.abs(pick.change1h).toLocaleString('en-US', { maximumFractionDigits: 1 })}%</span> : pick.change1h !== null ? <span className="pot-delta">0%</span> : null}
          <span className="pot-trend__go">Check →</span>
        </span>
      </a>;
    })}</div> : null}
    {snapshot ? <div style={{ marginTop: 12 }}><span className="pot-credit"><time dateTime={new Date(snapshot.observedAt).toISOString()}>{'as of ' + new Date(snapshot.observedAt).toISOString().slice(11, 16) + ' UTC'}</time>{' · '}<a href={snapshot.source === 'CoinGecko' ? 'https://www.coingecko.com/en/api' : 'https://www.geckoterminal.com'} target="_blank" rel="noopener noreferrer">{snapshot.source === 'GeckoTerminal' ? 'Data by GeckoTerminal' : 'Data by CoinGecko API'}</a></span></div> : null}
  </section>;
}

export default function TrendingExample({ onCheck, onLead, onStatus, disabled }: {
  onCheck: (selection: TrendingSelection) => void; onLead?: (pick: { mint: string; symbol: string }) => void;
  onStatus?: (status: 'ready' | 'unavailable') => void; disabled: boolean;
}) {
  const [snapshot, setSnapshot] = useState<Featured | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const stop = new AbortController();
    let expiry: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const response = await fetch('/api/trending-example', { cache: 'no-store',
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]) });
        const data: unknown = await response.json();
        if (stop.signal.aborted) return;
        if (!response.ok || !isFeatured(data)) {
          setSnapshot(null);
          setFailed(true);
          onStatus?.('unavailable');
          return;
        }
        setFailed(false);
        setSnapshot(data);
        onStatus?.('ready');
        const lead = data.picks[0];
        if (lead) onLead?.({ mint: lead.mint, symbol: lead.symbol || lead.name });
        expiry = setTimeout(() => { setSnapshot(null); setFailed(true); onStatus?.('unavailable'); }, data.expiresAt - Date.now());
      } catch {
        if (!stop.signal.aborted) { setSnapshot(null); setFailed(true); onStatus?.('unavailable'); }
      }
    }
    const start = setTimeout(() => { void load(); }, 0);
    return () => { clearTimeout(start); stop.abort(); if (expiry !== undefined) clearTimeout(expiry); };
  }, []);

  return <TrendingSection snapshot={snapshot} failed={failed} disabled={disabled} onCheck={onCheck} />;
}
