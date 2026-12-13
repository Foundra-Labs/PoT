'use client';
import { useEffect, useState } from 'react';
import { earlyList } from '@/lib/proof/early-scanner.mjs';

type Pick = { mint: string; pool: string; symbol: string; name: string; reason: string; reasons?: string[]; chip?: 'revoked' | 'active' | null; price?: number | null; changeH1?: number | null; slot: number | null; href: string };

function priced(value: number) {
  const abs = Math.abs(value);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 2;
  const text = abs >= 0.01 ? value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits }) : value.toPrecision(digits);
  return '$' + text;
}
type Result = { picks: Pick[]; sentence: string | null; attribution?: string | null };

export default function EarlyScanner() {
  const [result, setResult] = useState<Result | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/early-scanner', { signal: controller.signal })
      .then(async response => {
        const data = await response.json().catch(() => null) as Result | null;
        if (!response.ok || !data || !Array.isArray(data.picks)) throw new Error('Early pools could not be read.');
        setResult(data);
      })
      .catch(error => { if (!controller.signal.aborted) setProblem(error.message || 'Early pools could not be read.'); });
    return () => controller.abort();
  }, []);
  const list = earlyList(result);
  return <section className="early-scanner" aria-labelledby="early-scanner-title">
    <header className="scan-heading"><h1 id="early-scanner-title">Early pools</h1></header>
    <p>Pools from 15 minutes to 48 hours old that passed the mint and freeze check. This is cached, and not a holder scan.</p>
    {!result && <p role="status">{problem || 'Reading pools…'}</p>}
    {result && !list.showTable && <p>{list.sentence}</p>}
    {result && list.showTable && <ol className="early-picks">{result.picks.map(pick => <li key={pick.pool}>
      <span className="early-title"><strong>{pick.symbol || pick.name || 'Token'}</strong><small>{pick.mint.slice(0, 4)}…{pick.mint.slice(-4)}</small>
        {pick.price != null && <span>{priced(pick.price)}</span>}
        {pick.changeH1 != null && <span className={pick.changeH1 < 0 ? 'early-down' : 'early-up'}>{(pick.changeH1 > 0 ? '+' : '') + pick.changeH1.toFixed(1) + '% 1h'}</span>}
        {pick.chip === 'revoked' && <span className="early-chip">Authorities revoked ✓</span>}
        {pick.chip === 'active' && <span className="early-chip">Mint authority active</span>}
      </span>
      {(pick.reasons?.length ? pick.reasons : [pick.reason]).map(line => <span key={line}>{line}</span>)}
      <a href={pick.href} title={pick.slot != null ? 'Slot ' + pick.slot : undefined} target="_blank" rel="noreferrer">Mint on Solscan</a>
    </li>)}</ol>}
    {result?.attribution && <p className="source-attribution">{result.attribution}</p>}
  </section>;
}
