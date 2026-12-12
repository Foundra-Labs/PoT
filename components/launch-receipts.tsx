'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ArrowUpRight, Bookmark, ChevronDown, Copy, Download, FileSearch, Loader2, Search } from 'lucide-react';
import LookupLink from './lookup-link';
import TokenIcon from './token-icon';
import DexTokenDetails from './dex-token-details';
import { parseInput } from '@/lib/proof/core.mjs';
import { LAUNCH_REPORTS_KEY, readLaunchReports } from '@/lib/proof/saved-research';
import type { Receipt, Report } from '@/lib/proof/types';
import { claimFromReceipt } from '@/lib/proof/cited-claim.mjs';
import { ClaimLine } from './cited-claim';

const short = (value: string) => value.slice(0, 6) + '…' + value.slice(-5);
const date = (value: string) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export default function LaunchReceipts({ copyAddress }: { copyAddress: (address: string) => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);
  const result = useRef<HTMLElement>(null);
  useEffect(() => {
    const address = new URLSearchParams(window.location.search).get('snapshot');
    if (address) {
      const saved = readLaunchReports().find(row => row.address === address);
      if (saved) { setReport(saved); setQuery(saved.address); }
      else setError('This saved launch is unavailable on this device.');
    }
    return () => request.current?.abort();
  }, []);

  async function scan(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setFeedback('');
    try { parseInput(query.trim()); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Enter a Solana mint or transaction signature.'); return; }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const response = await fetch('/api/investigate?q=' + encodeURIComponent(query.trim()), { signal: controller.signal });
      const data = await response.json().catch(() => null) as (Report & { error?: string }) | null;
      if (!response.ok || data?.mode !== 'live' || !Array.isArray(data.receipts)) {
        throw new Error(data?.error || 'Launch evidence is unavailable. Try again shortly.');
      }
      if (controller.signal.aborted) return;
      setReport(data);
      requestAnimationFrame(() => result.current?.scrollIntoView({ block: 'start' }));
    } catch (issue) {
      if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : 'Launch evidence is unavailable.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function save() {
    if (!report) return;
    try {
      const next = [report, ...readLaunchReports().filter(row => row.address !== report.address)].slice(0, 20);
      localStorage.setItem(LAUNCH_REPORTS_KEY, JSON.stringify(next));
      setFeedback('Saved to this device.');
    } catch { setError('Browser storage is unavailable. You can export this report.'); }
  }

  async function exportReport() {
    if (!report) return;
    try {
      const canonicalJson = JSON.stringify(report);
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson));
      const sha256 = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
      const claims = report.receipts.map(claimFromReceipt);
      const payload = { format: 'proof-of-touch-receipt/0.1', attestation: 'Unsigned research snapshot. The claims array is the cited reading; canonicalJson remains the source snapshot.', sha256, canonicalJson, report, claims };
      const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'proof-of-touch-' + short(report.address) + '.json';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback('Report exported with its SHA-256 hash.');
    } catch { setError('The report could not be exported on this browser.'); }
  }

  return <section className='workspace-stack' aria-labelledby='launch-receipts-title'>
    <header className='workspace-heading'><div><h1 id='launch-receipts-title'>Launch receipts</h1>
      <p>Find the creation transaction, decoded roles, and indexed wallet history.</p></div></header>
    <form className='workspace-panel workspace-search' onSubmit={scan}>
      <label htmlFor='launch-query'>Solana mint or creation signature</label>
      <div><Search size={18} aria-hidden='true'/><input id='launch-query' value={query} onChange={event => setQuery(event.target.value)}
        autoCapitalize='none' autoComplete='off' spellCheck={false} placeholder='Paste a mint, transaction signature, or Pump.fun link'/>
        <button type='submit' className='primary-button' disabled={busy || !query.trim()}>
          {busy ? <Loader2 size={16} className='spin'/> : <FileSearch size={16}/>} {busy ? 'Reading…' : 'Find receipts'}
        </button></div>
    </form>
    {error && <p className='workspace-error' role='alert'>{error}</p>}
    {busy && <p className='workspace-muted' role='status'>Reading the transaction sample…</p>}
    {report && <section className='workspace-stack' ref={result} aria-label='Launch evidence'>
      <header className='workspace-panel address-summary'>
        <div className='address-identity'><TokenIcon url={report.iconUrl} mint={report.address} label={report.symbol} size={42}/>
          <div><h2>{report.name} {report.symbol && <small>{report.symbol}</small>}</h2><time dateTime={report.generatedAt}>{date(report.generatedAt)}</time>
            <div className='address-line'><code>{report.address}</code><button type='button' className='workspace-icon-button' aria-label='Copy mint' onClick={() => void copyAddress(report.address)}><Copy size={15}/></button></div>
          </div>
        </div>
        <div className='workspace-actions'>
          <button type='button' className='outline-button' onClick={save}><Bookmark size={15}/> Save</button>
          <button type='button' className='outline-button' onClick={() => void exportReport()}><Download size={15}/> Export</button>
          <LookupLink kind='token' address={report.address} className='outline-button'>Investigate token <ArrowRight size={15}/></LookupLink>
        </div>
        {feedback && <p className='workspace-muted' role='status'>{feedback}</p>}
      </header>
      <DexTokenDetails key={report.address} mint={report.address} checkPayment/>
      {report.actors.length > 0 && <section className='workspace-panel workspace-block'>
        <h3>Wallet roles</h3><ul className='workspace-rows'>{report.actors.map(actor => <li key={actor.id}>
          <span><strong>{actor.label}</strong><small>{actor.role}</small></span>
          <LookupLink kind='wallet' address={actor.address}><code>{short(actor.address)}</code><ArrowUpRight size={13}/></LookupLink>
          <span className='evidence-chip' data-status={actor.status}>{actor.status}</span>
        </li>)}</ul>
      </section>}
      <section className='workspace-panel workspace-block'>
        <h3>Evidence receipts</h3>
        {report.receipts.length ? report.receipts.map(receipt =>
          <Evidence key={receipt.id} receipt={receipt} mint={report.address} copyAddress={copyAddress}/>) :
          <p className='workspace-muted'>No evidence receipts were returned for this sample.</p>}
      </section>
      {((report.history?.length ?? 0) > 0 || report.holders.length > 0) && <details className='workspace-panel workspace-disclosure'>
        <summary>Indexed history and token accounts<ChevronDown size={16}/></summary>
        {!!report.history?.length && <ul className='workspace-rows'>{report.history.map(row => <li key={row.mint + row.wallet + row.role}>
          <span><strong>{row.name}</strong><small>{row.role} · {short(row.wallet)}</small></span>
          <a className='workspace-text-link' href={'https://solscan.io/tx/' + row.signature} target='_blank' rel='noreferrer'>Receipt <ArrowUpRight size={14}/></a>
        </li>)}</ul>}
        {report.holders.length > 0 && <ul className='workspace-rows'>{report.holders.map(row => <li key={row.address}>
          <a className='workspace-text-link' href={'https://solscan.io/account/' + row.address} target='_blank' rel='noreferrer'>{short(row.address)} <ArrowUpRight size={14}/></a>
          <span>{row.percentage == null ? 'Supply share unavailable' : row.percentage.toFixed(2) + '% of supply'}</span>
        </li>)}</ul>}
      </details>}
      <details className='workspace-panel workspace-disclosure'>
        <summary>Scan coverage<ChevronDown size={16}/></summary>
        <p>{report.scannedSignatures} address signatures returned.</p>
        <ul className='workspace-rows'>{report.coverage.map(row => <li key={row.label}>
          <span><strong>{row.label}</strong><small>{row.note}</small></span><span>{row.available ? 'Available' : 'Unknown'}</span>
        </li>)}</ul>
        {report.warnings.map(warning => <p className='workspace-muted' key={warning}>{warning}</p>)}
      </details>
    </section>}
  </section>;
}

function Evidence({ receipt, mint, copyAddress }: { receipt: Receipt; mint: string; copyAddress: (address: string) => Promise<void> }) {
  const claim = claimFromReceipt(receipt);
  return <details className='workspace-evidence'>
    <summary><span><strong>{receipt.title}</strong><small>{claim.text}</small></span>
      <span className='evidence-chip' data-status={claim.status}>{claim.label}</span><ChevronDown size={15}/></summary>
    <div><ClaimLine claim={claim}/><p>{receipt.detail}</p>
      {receipt.addresses.map(address => <div className='address-line' key={address}>
        <LookupLink kind={address === mint ? 'token' : 'wallet'} address={address}><code>{address}</code></LookupLink>
        <button type='button' className='workspace-icon-button' aria-label={'Copy ' + address} onClick={() => void copyAddress(address)}><Copy size={14}/></button>
      </div>)}
      <p className='workspace-muted'>{receipt.limitation}</p>
      <p className='workspace-muted'>{receipt.source}{receipt.time && ' · ' + date(receipt.time)}</p>
      {receipt.sourceUrl && <a className='workspace-text-link' href={receipt.sourceUrl} target='_blank' rel='noreferrer'>View source <ArrowUpRight size={14}/></a>}
    </div>
  </details>;
}
