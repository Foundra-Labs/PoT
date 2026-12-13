'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CreditCard, LifeBuoy, RefreshCw, Settings2, ShieldCheck, UsersRound } from 'lucide-react';
import styles from './admin.module.css';
import { adminAccessProblem } from '@/lib/proof/account-security.mjs';

export type Dashboard = { admin: true; address: string; generatedAt: string; counts: {
  accounts: number; supportOpen: number; supportInvestigating: number; supportResolved: number; pending: number; failed: number; openInvoices: number;
}; latestRun: { started_at: string; status: string } | null; connection: { dedicatedRpc: boolean };
  checkout: { status: 'ready' | 'missing-receiving-wallet' | 'invalid-receiving-wallet' | 'invalid-price'; payment: null | {
    address: string; price: number; creditPackPrice: number; monthlyPrice: number;
  } };
};
const number = (value: number) => new Intl.NumberFormat().format(value);
const sol = (lamports: number) => (lamports / 1e9).toLocaleString(undefined, { maximumFractionDigits: 9 }) + ' SOL';
const checkoutReason = {
  'missing-receiving-wallet': 'New credit purchases are unavailable. A receiving Solana wallet has not been configured.',
  'invalid-receiving-wallet': 'New credit purchases are unavailable. The configured receiving wallet is not a valid Solana address.',
  'invalid-price': 'New credit purchases are unavailable. The configured scan price is invalid.',
};

export default function Admin({initial}:{initial?:Dashboard}={}) {
  const [data, setData] = useState<Dashboard|undefined>(initial), [error, setError] = useState(''), [status, setStatus] = useState(0), [loading, setLoading] = useState(!initial);
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    active.current?.abort(); const controller = new AbortController(); active.current = controller;
    setLoading(true); setError(''); setStatus(0);
    let timedOut=false;
    const timer=window.setTimeout(()=>{timedOut=true;controller.abort();},10000);
    try {
      const response = await fetch('/api/admin', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      const result = await response.json() as Dashboard & { error?: string };
      if (controller.signal.aborted) return;
      setStatus(response.status);
      const problem = adminAccessProblem(response.status, result);
      if (problem) { setData(undefined); throw new Error(problem.message); }
      if (!response.ok || result.admin !== true) { setData(undefined); throw new Error(result.error || 'Administration is unavailable.'); }
      setData(result);
    } catch (error: any) { if (!controller.signal.aborted || timedOut) { setData(undefined); setError(timedOut?'The admin panel did not respond in time. Tap Refresh to try again.':error.message || 'Administration is unavailable.'); } }
    finally { window.clearTimeout(timer); if (!controller.signal.aborted || timedOut) setLoading(false); }
  }, []);
  useEffect(() => {
    const recheck=()=>{setData(undefined);void refresh();};
    if(!initial)void refresh();
    window.addEventListener('pot-wallet-session-changed',recheck);
    return ()=>{active.current?.abort();window.removeEventListener('pot-wallet-session-changed',recheck);};
  },[initial,refresh]);
  return <section className='workspace-stack' aria-labelledby='admin-title'>
    <header className='workspace-heading'><div><span className={styles.eyebrow}><ShieldCheck size={14}/>Owner workspace</span><h1 id='admin-title'>Admin panel</h1><p>Support requests, wallet accounts, and your app’s data connection.</p></div>
      <button className='outline-button' onClick={() => void refresh()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/>Refresh</button>
    </header>
    {loading && !data && <p role='status'>Verifying admin access…</p>}
    {error && <section className='workspace-panel workspace-block'><ShieldCheck size={27}/><h2>{error === 'Staging sign-in expired, reload to sign in again' ? 'Staging sign-in expired' : status === 401 ? 'Sign in to continue' : status === 403 ? 'Dev wallet required' : 'Unable to load administration'}</h2><p role='alert'>{error}</p>
      {error === 'Staging sign-in expired, reload to sign in again' ? <button className='primary-button' type='button' onClick={() => window.location.reload()}>Reload to sign in again</button> : (status === 401 || status === 403) && <a className='primary-button' href='/?view=account&next=%3Fview%3Dadmin'>Sign in with dev wallet<ArrowUpRight size={15}/></a>}
    </section>}
    {data && <>
      <a className='outline-button' href='/admin?tab=analytics'>Wallets, visitors &amp; search<ArrowUpRight size={15}/></a>
      <section className={styles.identity}><ShieldCheck size={20}/><div><strong>Dev wallet verified</strong><code>{data.address}</code><p>This wallet does not use credits or a daily allowance.</p></div><a className='outline-button' href='/?view=tokens'>Open the scanner<ArrowUpRight size={15}/></a></section>
      <section className={styles.grid} aria-label='Admin overview'>
        <a className={styles.tile} href='/?view=support&scope=inbox'><LifeBuoy size={22}/><span className={styles.metric}>{number(data.counts.supportOpen + data.counts.supportInvestigating)}</span><h2>Support inbox<ArrowUpRight size={17}/></h2><p>{number(data.counts.supportOpen)} open · {number(data.counts.supportInvestigating)} investigating · {number(data.counts.supportResolved)} resolved</p><span className={styles.action}>Manage requests</span></a>
        <div className={styles.tile}><UsersRound size={22}/><span className={styles.metric}>{number(data.counts.accounts)}</span><h2>Wallet accounts</h2><p>Registered accounts with verified wallet sign-ins. Associated wallets share an account.</p><span className={styles.caption}>Admin access stays with your dev wallet.</span></div>
      </section>
      <section className='workspace-panel workspace-block' aria-labelledby='scan-payments-title'>
        <div className='workspace-block-heading'><div><h2 id='scan-payments-title'>Scan payments</h2>
          <p>{data.checkout.status === 'ready' && data.checkout.payment ? 'Checkout configured. Credits are granted after a matching finalized payment.' : checkoutReason[data.checkout.status as keyof typeof checkoutReason] || 'Checkout is unavailable.'}</p>
        </div><CreditCard size={21}/></div>
        {data.checkout.payment && <>
          <p className={styles.caption}>Receiving wallet</p>
          <a className={styles.recipient} href={'https://solscan.io/account/' + data.checkout.payment.address} target='_blank' rel='noreferrer'><code>{data.checkout.payment.address}</code><ArrowUpRight size={14}/></a>
          <dl className='workspace-metrics'><div><dt>One scan credit</dt><dd className={styles.price}>{sol(data.checkout.payment.price)}</dd></div><div><dt>3-credit pack</dt><dd className={styles.price}>{sol(data.checkout.payment.creditPackPrice)}</dd></div><div><dt>30-day pass</dt><dd className={styles.price}>{sol(data.checkout.payment.monthlyPrice)}</dd></div></dl>
        </>}
        <p className={styles.caption}>{number(data.counts.openInvoices)} open payment requests. A request is not a confirmed payment.</p>
        <div className='workspace-actions'><a className='outline-button' href='/?view=bonded&tab=scan'>Open scan credits<ArrowUpRight size={15}/></a></div>
      </section>
      <section className='workspace-panel workspace-block'><div className='workspace-block-heading'><div><h2>Data &amp; connections</h2><p>{data.connection.dedicatedRpc ? 'Dedicated Solana RPC configured.' : 'Public Solana RPC in use.'}</p></div><Settings2 size={21}/></div>
        <dl className='workspace-metrics'><div><dt>Queued jobs</dt><dd>{number(data.counts.pending)}</dd></div><div><dt>Failed jobs</dt><dd>{number(data.counts.failed)}</dd></div><div><dt>Last index run</dt><dd className={styles.runStatus}>{data.latestRun?.status.replace(/[_-]/g, ' ') || 'No recorded run'}</dd></div></dl>
        {data.latestRun && <p className={styles.caption}>{new Date(data.latestRun.started_at).toLocaleString()}</p>}
        <div className='workspace-actions'><a className='outline-button' href='/?view=operations'>Data &amp; settings<ArrowUpRight size={15}/></a><a className='outline-button' href='/setup'>Manage Helius<ArrowUpRight size={15}/></a><a className='outline-button' href='/setup/research'>Connect X and Grok</a></div>
      </section>
    </>}
  </section>;
}
