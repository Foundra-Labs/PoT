'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronDown, RefreshCw, Settings2 } from 'lucide-react';
type Ops = {
  counts?: { reports: number; launches: number; evidence: number; pending: number; failed: number };
  latestRun?: { started_at: string; status: string } | null;
  schedule?: { registered: boolean; currentStatus: 'unverified'; recordedEnabled: boolean | null; recordedAt: string | null } | null;
  budget?: { mode: string; reason: string } | null;
  tip?: { sequence: number; hash: string } | null;
  configuration?: { dedicatedRpc: boolean };
};
const date = (value: string) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 5 });

async function read<T>(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Data unavailable.');
  return response.json() as Promise<T>;
}

export default function Operations() {
  const [ops, setOps] = useState<Ops | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const inFlight = useRef<AbortController>(null);
  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    setError('');
    try {
      const status = await read<Ops>('/api/operations', AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
      if (controller.signal.aborted) return;
      if (!status?.configuration) throw new Error('Data unavailable.');
      setOps(status);
    } catch {
      if (controller.signal.aborted) return;
      setError('Operational status is unavailable. Refresh to try again.');
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh]);
  const counts = ops?.counts;
  return <section className='workspace-stack' aria-labelledby='settings-title'>
    <header className='workspace-heading'><div><h1 id='settings-title'>Data &amp; settings</h1><p>Solana connection and indexing coverage.</p></div>
      <button type='button' className='outline-button' onClick={() => void refresh()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Refresh</button>
    </header>
    {error && <p className='workspace-error' role='alert'>{error}{ops && ' Showing the last successful status.'}</p>}
    {loading && !ops && <p className='workspace-muted' role='status'>Checking the data connection…</p>}
    <section className='workspace-panel workspace-block'>
      <div className='workspace-block-heading'><div><h2>Solana connection</h2>
        <p>{ops ? ops.configuration?.dedicatedRpc ? 'Dedicated RPC configured.' : 'Public RPC in use.' : 'Connection status unavailable.'}</p>
      </div><a className='outline-button' href='/setup'><Settings2 size={15}/> Manage Helius</a></div>
    </section>
    {ops && <section className='workspace-panel workspace-block'>
      <div className='workspace-block-heading'><div><h2>Evidence index</h2>
        <p>{ops.latestRun ? 'Last recorded run ' + date(ops.latestRun.started_at) : 'No runs recorded yet.'}</p>
      </div>{ops.latestRun && <span className='evidence-chip'>{ops.latestRun.status.replace(/[_-]/g, ' ')}</span>}</div>
      {counts && <dl className='workspace-metrics'>
        <div><dt>Launches</dt><dd>{number.format(counts.launches)}</dd></div>
        <div><dt>Reports</dt><dd>{number.format(counts.reports)}</dd></div>
        <div><dt>Receipts</dt><dd>{number.format(counts.evidence)}</dd></div>
        <div><dt>Pending</dt><dd>{number.format(counts.pending)}</dd></div>
        <div><dt>Failed</dt><dd>{number.format(counts.failed)}</dd></div>
      </dl>}
      <details className='workspace-inline-disclosure'><summary>Index details<ChevronDown size={15}/></summary>
        <p>{ops.schedule?.registered ? 'A background schedule is registered. Its current enabled or paused state has not been verified.' : 'No background schedule registration is available.'}</p>
        {ops.schedule?.recordedAt && <p>Registration recorded {date(ops.schedule.recordedAt)}{ops.schedule.recordedEnabled === null ? '.' : ` as ${ops.schedule.recordedEnabled ? 'enabled' : 'paused'}.`}</p>}
        {ops.budget && <p>{ops.budget.reason}</p>}
        {ops.tip && <p className='address-line'>Evidence tip {ops.tip.sequence} <code>{ops.tip.hash}</code></p>}
        <div className='workspace-actions'>
          <a className='workspace-text-link' href='/api/ledger' target='_blank' rel='noreferrer'>Evidence JSON <ArrowUpRight size={14}/></a>
          <a className='workspace-text-link' href='/api/operations' target='_blank' rel='noreferrer'>Index status JSON <ArrowUpRight size={14}/></a>
        </div>
      </details>
    </section>}
    <section className='workspace-panel workspace-block'>
      <div className='workspace-block-heading'><div><h2>Methodology</h2>
      </div><a href='/?view=method' className='outline-button'>Methodology <ArrowUpRight size={15}/></a></div>
    </section>
    <details className='workspace-panel workspace-disclosure'>
      <summary>Developer details<ChevronDown size={16}/></summary>
      <p>Developed by foundra.</p>
    </details>
  </section>;
}

export function Methodology() {
  return <section className='workspace-stack' aria-labelledby='methodology-title'>
    <a href='/?view=operations' className='workspace-text-link'><ArrowLeft size={15}/> Data &amp; settings</a>
    <header className='workspace-heading'><div><h1 id='methodology-title'>Methodology</h1><p>How the site labels evidence, identity, and coverage.</p></div></header>
    <div className='workspace-panel workspace-block'>
      <h2>Evidence</h2>
      <ul className='workspace-rows'>
        <li><span><strong>Observed</strong><small>A source record supports the finding directly. The receipt links to that record when available.</small></span></li>
        <li><span><strong>Inferred</strong><small>Timing, repeated transfers, or shared funding suggest a connection. Common control and intent require separate evidence.</small></span></li>
        <li><span><strong>Unknown</strong><small>The returned sample or source could not establish the finding.</small></span></li>
      </ul>
    </div>
    <div className='workspace-panel workspace-block'>
      <h2>Identity and coverage</h2>
      <p>Wallet sign-in demonstrates control of an address. Directory and platform names remain attributed to their source. Each case lists the scope and gaps of the data it retrieved.</p>
      <div className='workspace-actions'>
        <a href='https://solana.com/docs/rpc/http' target='_blank' rel='noreferrer' className='workspace-text-link'>Solana RPC <ArrowUpRight size={14}/></a>
        <a href='https://github.com/pump-fun/pump-public-docs' target='_blank' rel='noreferrer' className='workspace-text-link'>Pump.fun programs <ArrowUpRight size={14}/></a>
        <a href='https://docs.dexscreener.com/api/reference' target='_blank' rel='noreferrer' className='workspace-text-link'>DEX Screener API <ArrowUpRight size={14}/></a>
      </div>
    </div>
  </section>;
}
