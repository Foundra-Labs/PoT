'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, X } from 'lucide-react';
import { identityQuery } from '@/lib/proof/identity.mjs';
import styles from './wallet-name-matches.module.css';

export type PublishedWallet = {
  address: string; name: string; socialUrl?: string | null; source: string; sourceUrl: string;
  requiresConfirmation?: boolean; attributionNote?: string;
};
export type WalletChoices = { query: string; records: PublishedWallet[] };
type Results = { records: PublishedWallet[]; status: string; exact?: PublishedWallet[]; publicProfileStatus?: string };

function handle(wallet: PublishedWallet) {
  const value = wallet.socialUrl?.split('/').at(-1);
  return value ? '@' + value : '';
}

export default function WalletNameMatches({ query, choices, onChoose, onDismiss }: {
  query: string; choices?: WalletChoices; onChoose: (wallet: PublishedWallet) => void; onDismiss: () => void;
}) {
  const parsed = identityQuery(query);
  const key = parsed && parsed.type !== 'address' ? parsed.type + ':' + parsed.value : '';
  const supplied = choices?.query === query ? choices : undefined;
  const [result, setResult] = useState<{ key: string; data: Results }>();
  const [expandedKey, setExpandedKey] = useState('');
  const expanded = expandedKey === key;
  const resultKey = key + (expanded ? ':public' : '');

  useEffect(() => {
    if (!key || supplied) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch('/api/identities?q=' + encodeURIComponent(query.trim()) + (expanded ? '&expand=1' : ''), { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json() as Results;
        if (!controller.signal.aborted) setResult({ key: resultKey, data });
      } catch {
        if (!controller.signal.aborted) setResult({ key: resultKey, data: { records: [], status: 'unavailable' } });
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, query, supplied, expanded, resultKey]);

  if (!key) return null;
  const data: Results | undefined = supplied ? { records: supplied.records, status: 'available' } : result?.key === resultKey ? result.data : undefined;
  const records = data?.records ?? [];
  const status = data?.status === 'reference-only' ? 'Reference listings' :
    data?.status === 'cached-source-unavailable' ? 'Saved listings' : 'Public listings';
  return <section className={styles.results} aria-label="Wallet search results">
    <header>
      <div><strong>Named wallets</strong>{records.length > 0 && <small>{status}</small>}</div>
      <button type="button" className="workspace-icon-button" aria-label="Close name results" onClick={onDismiss}><X size={16}/></button>
    </header>
    {!data ? <p role="status">Searching wallet listings…</p> :
      data.status === 'unavailable' ? <p role="status">Wallet listings couldn’t load. Search by Solana address.</p> :
      records.length === 0 ? <p role="status">{data.publicProfileStatus === 'unavailable' ? 'Pump.fun profiles are temporarily unavailable. Try again later or use a wallet address.' : 'No matching wallet listing.'}</p> :
      records.map(wallet => <div className={styles.row} key={wallet.address}><button type="button" className={styles.result}
        onClick={() => onChoose(wallet)} aria-label={'Trace ' + wallet.name + ' ' + handle(wallet) + ' ' + wallet.address}>
        <span><strong>{wallet.name}</strong>{handle(wallet) && <span className={styles.handle}>{handle(wallet)}</span>}
          <small><code>{wallet.address.slice(0, 6)}…{wallet.address.slice(-6)}</code> · {wallet.source}</small>
          {wallet.requiresConfirmation && <small className={styles.caution}>Username match · person unverified</small>}
        </span>
        <ArrowRight size={17} aria-hidden="true"/>
      </button><a className={styles.source} href={wallet.sourceUrl} target='_blank' rel='noopener noreferrer'>View source<ArrowUpRight size={13}/></a></div>)}
    {data && records.length === 0 && !supplied && !expanded && <button type='button' className={styles.expand} onClick={() => setExpandedKey(key)}>Search public Pump.fun profiles<ArrowRight size={15}/></button>}
    {records.length > 0 && <p className={styles.footnote}>Source-reported wallet labels. A matching username alone does not verify a person’s identity.</p>}
  </section>;
}

export function WalletMatchLabel({ wallet }: { wallet: PublishedWallet }) {
  return <div className={styles.match} aria-label="Matched wallet">
    <div><strong>{wallet.name}</strong>{handle(wallet) && <span className={styles.handle}>{handle(wallet)}</span>}
      <code>{wallet.address}</code>{wallet.requiresConfirmation && <small className={styles.caution}>{wallet.attributionNote || 'Username match only; identity unverified.'}</small>}</div>
    <a href={wallet.sourceUrl} target="_blank" rel="noopener noreferrer">Listed by {wallet.source}<ArrowUpRight size={13}/></a>
  </div>;
}
