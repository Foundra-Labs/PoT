'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './mint-quick-check.module.css';

type Funding = {
  kind: 'funding'; mint: string; wallet: string; buy: { signature: string };
  transactionsRead: number; moreTransactions: boolean;
  payment: { sender: string; signature: string; slot: number; lamports: string; time: string } | null;
};
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const compact = (key: string) => key.slice(0, 6) + '…' + key.slice(-5);

function isFunding(input: unknown, mint: string, wallet: string, buySignature: string): input is Funding {
  if (!input || typeof input !== 'object') return false;
  const value = input as Partial<Funding>;
  if (value.kind !== 'funding' || value.mint !== mint || value.wallet !== wallet ||
      value.buy?.signature !== buySignature || typeof value.transactionsRead !== 'number' ||
      !Number.isSafeInteger(value.transactionsRead) || value.transactionsRead < 0 || value.transactionsRead > 16 ||
      typeof value.moreTransactions !== 'boolean') return false;
  const p = value.payment;
  return p === null || Boolean(p && typeof p.sender === 'string' && address.test(p.sender) && p.sender !== wallet &&
    typeof p.signature === 'string' && signature.test(p.signature) &&
    typeof p.lamports === 'string' && /^[1-9]\d{0,19}$/.test(p.lamports) &&
    Number.isSafeInteger(p.slot) && p.slot > 0 && typeof p.time === 'string' && Number.isFinite(Date.parse(p.time)));
}

function sol(lamports: string) {
  const padded = lamports.padStart(10, '0');
  const whole = padded.slice(0, -9);
  const fraction = padded.slice(-9).replace(/0+$/, '');
  return whole + (fraction ? '.' + fraction : '') + ' SOL';
}

export default function LaunchFunding({ mint, wallet, buySignature, auto = false, compact: brief = false, onComplete }: {
  mint: string; wallet: string; buySignature: string; auto?: boolean; compact?: boolean; onComplete?: () => void;
}) {
  const [funding, setFunding] = useState<Funding | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const open = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNote('');
    try {
      const q = new URLSearchParams({ mint, buyer:wallet });
      const response = await fetch('/api/launch-funding?' + q.toString(), {
        signal:AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]), cache:'no-store',
      });
      const data: unknown = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && isFunding(data, mint, wallet, buySignature)) setFunding(data);
      else setNote(response.status === 409 ? 'Reopen the launch scan to refresh its receipt, then try again.'
        : response.status === 429 ? 'Funding lookup is busy or has reached its limit. Try again later.'
        : 'Funding history couldn’t be verified right now.');
    } catch {
      if (!controller.signal.aborted) setNote('Funding history couldn’t be verified right now.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  }, [mint, wallet, buySignature]);

  useEffect(() => {
    if (!auto) return;
    const start = setTimeout(() => { void open(); }, 0);
    return () => clearTimeout(start);
  }, [auto, open]);

  useEffect(() => { if (funding || note) onComplete?.(); }, [funding, note, onComplete]);

  if (brief) return <p className={styles.fundingBrief} aria-live="polite">
    <strong>First listed buyer funding</strong>{': '}
    {funding?.payment ? <>
      <a href={'https://solscan.io/tx/' + funding.payment.signature} target="_blank" rel="noreferrer">{sol(funding.payment.lamports)} inbound ↗</a>
      {' · '}{funding.transactionsRead} txs sampled. Not proof it paid for the buy.
    </> : funding ? <>No direct SOL transfer verified · {funding.transactionsRead} txs sampled.</>
      : note ? 'Unavailable for this buyer.' : 'Tracing earlier SOL transfers…'}
  </p>;

  return <div>
    {!auto && !funding && <button type="button" className={styles.marketButton} onClick={open} disabled={busy}
      aria-label={'Check funding for ' + compact(wallet)}>{busy ? 'Checking funding…' : 'Check funding'}</button>}
    <div aria-live="polite">
      {auto && busy && <p className={styles.meta}>Tracing first buyer funding…</p>}
      {note && <p className={styles.meta}>{note}</p>}
      {funding && <>
        {funding.payment ? <p><strong>{sol(funding.payment.lamports)} received</strong>{' from '}
          <a href={'https://solscan.io/account/' + funding.payment.sender} target="_blank" rel="noreferrer"><code>{compact(funding.payment.sender)}</code></a>
          {' · '}<a href={'https://solscan.io/tx/' + funding.payment.signature} target="_blank" rel="noreferrer">Funding transaction ↗</a>
        </p> : <p>No direct inbound SOL transfer was verified in this sample.</p>}
        <p className={styles.meta}>
          {funding.payment && 'Largest signed inbound payment observed. '}
          Read {funding.transactionsRead} transactions from the 24 hours before the buy, in earlier slots.
          {funding.moreTransactions && ' More history was available.'}
          {' This does not prove who controls the wallets or that this SOL paid for the buy.'}
        </p>
      </>}
    </div>
  </div>;
}
