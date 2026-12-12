'use client';

import { useEffect, useState } from 'react';
import { Activity, ArrowRight, ArrowUpRight, Bookmark, Coins, FileSearch, FolderOpen, Layers3, Radio, RefreshCw, Rocket, ScanLine, Users } from 'lucide-react';
import { setupNetworks, type SetupNetwork } from '@/lib/proof/newly-bonded';
import type { ScannerToken } from '@/lib/proof/token-scanner';
import { readLaunchReports, readTerminalCases } from '@/lib/proof/saved-research';
import { type useDesk } from './scanner-desk';
import TokenIcon from './token-icon';
import { tokenOverviewHref } from '@/lib/proof/token-overview.mjs';
import s from './workspace-hub.module.css';

const apps = [
  { view: 'tokens', label: 'Token scanner', hint: 'Top 20 · 5m / 1h / 24h', Icon: ScanLine },
  { view: 'bonded', label: 'Launch feed', hint: 'Newly bonded tokens', Icon: Rocket },
  { view: 'deployers', label: 'Deployers', hint: 'Wallet launch history', Icon: Layers3 },
  { view: 'kols', label: 'Wallets / KOLs', hint: 'Follow wallets & inspect trades', Icon: Users },
  { view: 'terminal', label: 'Wallet movements', hint: 'Trace transfers & later sales', Icon: FileSearch },
  { view: 'runners', label: 'Watchlist', hint: 'Saved pools', Icon: Bookmark },
  { view: 'daily', label: 'Daily Deep Scan', hint: 'New pairs, holders and market breadth', Icon: Activity },
  { view: 'saved', label: 'Saved cases', hint: 'Investigation receipts', Icon: FolderOpen },
  { view: 'credits', label: 'Scanner access', hint: '3 health checks a day.', Icon: Coins },
] as const;

export default function WorkspaceHub({ network, leaders, pools, status, message, observed, watchCount, fresh, onRefresh, loading, desk, tokens, preview = false, signedInPreview = false }: {
  network: SetupNetwork; leaders: ScannerToken[]; pools?: number; status: string; message?:string; observed?: number;
  watchCount?: number; fresh: boolean; onRefresh: () => void; loading: boolean; desk: ReturnType<typeof useDesk>;
  tokens?: readonly ScannerToken[]; preview?: boolean; signedInPreview?: boolean;
}) {
  const [caseCount, setCaseCount] = useState<number>();
  useEffect(() => {
    const sync = () => setCaseCount(readLaunchReports().length + readTerminalCases().length);
    sync();
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const date = observed ? new Date(observed * 1000) : null;
  return <div className={s.hub}>
    <header className={s.mast}>
      <div className={s.ridges} aria-hidden="true"/>
      <div className={s.heading}><h1>{preview?'Market preview':'Workspace hub'}</h1>{preview?
        <><p>{signedInPreview?'A sample of current movers. Unlock the workspace with Pro, or use scan credits for ranked reports.':'Preview market movers. Sign in with your Solana wallet to see access options for tracing token transfers.'}</p>
          {signedInPreview?<a href="/?view=credits">See access options</a>:<a href="/?view=account">Sign in with wallet</a>}
          {signedInPreview&&<p className={s.previewTools}><a href="/?view=tokens">Run or reopen a scan</a></p>}</>:
        <a href="/?view=terminal">Trace wallet movements <ArrowRight size={16}/></a>}</div>
      {!preview&&<dl className={s.totals}>
        {pools != null && <div><dt>{setupNetworks[network]} preview movers</dt><dd>{pools}</dd></div>}
        {watchCount != null && <div><dt>Watchlist</dt><dd>{watchCount}</dd></div>}
        {caseCount != null && <div><dt>Saved cases</dt><dd>{caseCount}</dd></div>}
      </dl>}
    </header>
    {!preview&&<nav className={s.apps} aria-label="Workspace apps">{apps.map(({ view, label, hint, Icon }) =>
      <a key={view} href={view==='daily'?'/daily-deep-scan':'/?view=' + view}><Icon size={20} aria-hidden="true"/><strong>{label}</strong><small>{hint}</small></a>
    )}</nav>}
    <section className={s.pulse} aria-labelledby="hub-momentum">
      <header><div><Activity size={18}/><h2 id="hub-momentum">24-hour movers</h2></div>
        <button type="button" aria-label="Refresh market overview" onClick={onRefresh} disabled={loading}><RefreshCw size={15}/></button></header>
      <div className={s.status}><Radio size={13}/>{setupNetworks[network]} · {status} · Preview sample{date && <> · <time dateTime={date.toISOString()}>{date.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'})}</time></>}</div>
      {leaders.length ? <ul>{leaders.map(token=>{
        const href=fresh?tokenOverviewHref(token):null,name=token.symbol||token.name||token.mint.slice(0,8);
        const content=<><TokenIcon size={25} mint={token.mint} url={token.icon} network={network} label={name}/>
          <strong>{name}</strong><span>+{token.change.h24?.toFixed(1)}% <small>24h</small></span></>;
        return <li key={token.pool}>{href?<a className={s.previewRow} href={href} aria-label={'Open '+name+' token overview'}>{content}</a>:<div className={s.previewRow}>{content}</div>}</li>;
      })}</ul> :
        <p role="status">{fresh ? 'No positive 24-hour movers with at least $25K liquidity in this sample.' : loading ? 'Checking the latest pool activity…' : message || 'Current market data is unavailable. This is not an empty-market result.'}</p>}
    </section>
    <p><a className="outline-button" href="/methodology">Sources &amp; scoring methodology</a></p>
    {!preview&&<p><a className="outline-button" href="/?view=tokens">Run or reopen a ranked scan</a></p>}
  </div>;
}
