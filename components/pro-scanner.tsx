'use client';
import { useEffect, useState } from 'react';
import { asOfClock, scannerRowsHtml } from '@/lib/proof/pro-scanner-view.mjs';

type Row = { mint: string; href: string; symbol?: string; name?: string; price?: number; changeH1?: number; liquidity?: number; volume?: number; level?: string; green?: boolean; reasons?: string[] };
type Payload = { rows?: Row[]; attribution?: string; asOf?: number; error?: string };

export default function ProScanner() {
  const [tab, setTab] = useState<'movers' | 'early'>('movers');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [problem, setProblem] = useState('');
  const [attribution, setAttribution] = useState('');
  const [asOf, setAsOf] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    async function load() {
      try {
        const response = await fetch('/api/scanner?tab=' + tab, { cache: 'no-store', signal: controller.signal });
        const data = await response.json().catch(() => null) as Payload | null;
        if (!response.ok || !data || !Array.isArray(data.rows)) {
          const fallback = tab === 'early' ? 'Early tokens could not be read.' : 'Movers could not be read.';
          throw new Error(data && typeof data.error === 'string' && data.error ? data.error : fallback);
        }
        if (!stopped) {
          setRows(data.rows);
          setAttribution(typeof data.attribution === 'string' ? data.attribution : '');
          setAsOf(typeof data.asOf === 'number' ? data.asOf : null);
          setProblem('');
        }
      } catch (error) {
        if (!controller.signal.aborted && !stopped) {
          setRows(null);
          setAsOf(null);
          setProblem(error instanceof Error ? error.message : 'Scanner could not be read.');
        }
      }
    }
    setRows(null);
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => { stopped = true; controller.abort(); window.clearInterval(timer); };
  }, [tab]);
  return <section className="scan-card" aria-labelledby="scanner-title">
    <h1 id="scanner-title">Scanner</h1>
    <div className="scan-tabs" role="tablist" aria-label="Scanner">
      <button type="button" role="tab" aria-selected={tab === 'movers'} onClick={() => setTab('movers')}>Top movers</button>
      <button type="button" role="tab" aria-selected={tab === 'early'} onClick={() => setTab('early')}>Healthy early</button>
    </div>
    {rows === null && <p className={problem ? 'scan-empty' : 'scan-status'} role="status">{problem ? null : <span className="pot-live__dot" aria-hidden="true" />}{problem || 'Reading data…'}</p>}
    {rows && asOfClock(asOf) && <p className="scan-asof">As of {asOfClock(asOf)}</p>}
    {rows && <div dangerouslySetInnerHTML={{ __html: scannerRowsHtml(tab, rows) }} />}
    {rows && attribution && <p className="scan-credit">{attribution}</p>}
  </section>;
}
