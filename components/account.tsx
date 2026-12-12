'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowUpRight, Link2, ShieldCheck, Wallet } from 'lucide-react';
import { walletBrowserLinks } from '@/lib/proof/phantom-browse.mjs';
import { connectWalletMenu, isMobileBrowser, prepareWalletChoices } from '@/lib/proof/wallet-connect.mjs';
import { openWalletPicker } from './wallet-picker';
import { adminAccessProblem } from '@/lib/proof/account-security.mjs';
import { walletApi } from './wallet-workspace';
import { SignInChoices } from './sign-in-choices';
import { xLoginMessage } from '@/lib/proof/x-auth.mjs';
import styles from './community.module.css';

type AccountState = { signedIn: boolean; address?: string | null; xSignIn?: boolean; admin?: boolean; account?: { id: string; displayName: string; wallets: string[]; primaryWallet: string; xHandle?: string }; premium?: { tier: string; eligible: boolean }; scanAccess?: { monthlyActive: boolean; expiresAt: string | null } };
const short = (address: string) => address.slice(0, 6) + '…' + address.slice(-5);

export default function Account({paidCredits = null,onSignedIn}: {paidCredits?: number | null;onSignedIn?:()=>void}) {
  const [state, setState] = useState<AccountState>(), [name, setName] = useState('');
  const [busy, setBusy] = useState(true), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [forAdmin,setForAdmin]=useState(false);
  useEffect(()=>{const params=new URLSearchParams(window.location.search);const next=params.get('next')||'';setForAdmin(next==='?view=admin'||next==='/setup/research'||/^\/admin\?tab=analytics&days=(1|7|30)$/.test(next));const problem=xLoginMessage(params.get('x_error'));if(problem)setError(problem);if(params.get('x')==='linked')setNotice('X account linked.');},[]);
  const [choices, setChoices] = useState<{ id: string; name: string; provider: any }[]>([]), [linking, setLinking] = useState(false), [choosing, setChoosing] = useState(false);
  const refresh = useCallback(async () => {
    const response = await fetch('/api/account', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(10000) });
    const data = await response.json() as AccountState & { error?: string };
    const problem = adminAccessProblem(response.status, data);
    if (problem?.kind === 'staging') throw new Error(problem.message);
    if (!response.ok) throw new Error(data.error || 'Account unavailable.');
    setState(data); setName(data.account?.displayName || ''); setError('');
  }, []);
  useEffect(() => { let active = true; void refresh().catch(error => active && setError(error.message)).finally(() => active && setBusy(false)); return () => { active = false; }; }, [refresh]);
  async function choose(link = false) {
    if (!link) { openWalletPicker(); return; }
    setLinking(true); setError(''); setNotice(''); setBusy(true);
    try {
      const plan = await prepareWalletChoices(window);
      const menu = connectWalletMenu(plan, { mobile: isMobileBrowser(window) });
      setChoices(menu.wallets); setChoosing(true);
      if (!menu.wallets.length) setNotice(menu.message || 'No Solana wallet was found in this browser.');
    } catch (error: any) { setError(error.message || 'No Solana wallet could be opened.'); setChoosing(true); }
    finally { setBusy(false); }
  }
  useEffect(()=>{
    if (new URLSearchParams(window.location.search).get('connect')==='1' && state?.signedIn===false) choose();
  },[state?.signedIn]);
  async function connect(provider: any, link = linking) {
    setBusy(true); setError(''); setNotice('');
    try {
      const connected = await provider.connect();
      const address = (connected?.publicKey || provider.publicKey)?.toString();
      if (!address) throw new Error('Select a Solana wallet and try again.');
      const challenge = await walletApi('challenge', { address, ...(link ? { purpose: 'link' } : {}) });
      const signed = await provider.signMessage(new TextEncoder().encode(challenge.message), 'utf8');
      await walletApi('verify', { nonce: challenge.nonce, signature: Array.from(signed.signature || signed) }, { provider, address });
      setChoosing(false); await refresh(); setNotice(link ? 'Wallet linked to your account.' : 'Wallet sign-in verified.');
      if(!link)onSignedIn?.();
    } catch (error: any) { setError(error.message || 'Wallet sign-in was cancelled.'); }
    finally { setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/account', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ displayName: name }), signal: AbortSignal.timeout(10000) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || 'Profile could not be saved.');
      await refresh(); setNotice('Profile saved.');
    } catch (error: any) { setError(error.message); } finally { setBusy(false); }
  }
  async function logout() { setBusy(true); setError(''); try { await walletApi('logout'); setState({ signedIn: false }); setChoosing(false); setNotice('Signed out.'); } catch (error: any) { setError(error.message); } finally { setBusy(false); } }

  return <section className='workspace-stack'>
    <header className='workspace-heading'><div><h1>Your account</h1><p>A verified wallet signs you in and connects your premium access.</p></div></header>
    {state?.admin && <section className={styles.notice}><div className='workspace-block-heading'><div><span className={styles.pill}><ShieldCheck size={14}/>Dev wallet admin</span><h2>Your admin panel</h2><p>Manage support requests and data connections.</p></div><a className='primary-button' href='/admin'>Open admin panel<ArrowUpRight size={15}/></a></div></section>}
    {forAdmin&&!state?.admin&&<section className={styles.notice}><strong>Sign in with the dev wallet</strong><p>Select your dev account in your wallet, then sign the verification message to return to the admin panel. No funds move.</p>{state?.signedIn&&<button className='outline-button' onClick={()=>void choose()} disabled={busy}>Verify a different wallet</button>}</section>}
    {error && <p className='workspace-error' role='alert'>{error}</p>}{notice && <p className={styles.notice} role='status'>{notice}</p>}
    {busy && !state && <p role='status'>Loading your account…</p>}
    {state && !state.signedIn && <section className='workspace-panel workspace-block'><Wallet size={27}/><h2>Create an account or sign in</h2><p>Use any Solana wallet that supports Wallet Standard, including Phantom, Solflare, Backpack, Jupiter, and Coinbase. Verify a sign-in message to create your account.</p><SignInChoices xSignIn={state.xSignIn === true} busy={busy} onWallet={() => openWalletPicker()}/><p className={styles.note}>Premium features require a verified wallet session. Wallet sign-in does not authorize spending.{state.xSignIn ? ' Sign in with X uses a pass already linked to that account.' : ''}</p></section>}
    {state?.signedIn && <>
      <section className='workspace-panel workspace-block'><div className='workspace-block-heading'><div><span className={styles.pill}><ShieldCheck size={14}/>{state.address ? 'Wallet verified' : 'X signed in'}</span><h2>{state.account?.displayName || (state.account?.xHandle ? '@' + state.account.xHandle : 'Your account')}</h2>{state.address ? <code className={styles.address}>{state.address}</code> : state.account?.xHandle ? <p>Signed in with X as @{state.account.xHandle}</p> : null}</div><button className='outline-button' onClick={() => void logout()} disabled={busy}>Sign out</button></div>
        <form className={styles.form} onSubmit={event => void save(event)}><label>Display name<input value={name} onChange={event => setName(event.target.value)} maxLength={40} autoComplete='nickname'/></label><button className='outline-button' disabled={busy}>Save profile</button></form>
      </section>
      <section className='workspace-panel workspace-block'><div className='workspace-block-heading'><div><h2>Associated wallets</h2><p>Each wallet must verify its own association message.</p></div><button className='outline-button' onClick={() => void choose(true)} disabled={busy || (state.account?.wallets.length || 0) >= 6}><Link2 size={15}/>Link wallet</button></div>
        <ul className={styles.wallets}>{state.account?.wallets.map(address => <li key={address}><code>{short(address)}</code><span>{address === state.address ? 'Signed in' : address === state.account?.primaryWallet ? 'Primary' : 'Linked'}</span></li>)}</ul>
      </section>
      <section className='workspace-panel workspace-block'><div className='workspace-block-heading'><div><h2>Scan credits</h2>
        <p>{paidCredits === null ? 'Open scan credits to check your balance.' : <><strong>{paidCredits.toLocaleString()}</strong> paid {paidCredits === 1 ? 'credit' : 'credits'} available.</>}</p></div>
        <a className='outline-button' href='/pricing'>Add credits</a></div></section>
      {state.scanAccess?.monthlyActive && <section className='workspace-panel workspace-block'><h2>Pro pass active</h2><p>Your account has monthly chain-scan access{state.scanAccess.expiresAt ? ' through ' + new Date(state.scanAccess.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : ''}.</p><a className='outline-button' href='/?view=bonded&tab=scan'>Open Solana scanner<ArrowUpRight size={14}/></a></section>}
      {!state.admin && <p className={styles.note}>Member account. Administration is available only when signed in with the configured dev wallet.</p>}
      <a className='workspace-text-link' href='/?view=support'>Open support<ArrowUpRight size={14}/></a>
    </>}
    {choosing && <section className='workspace-panel workspace-block' aria-label='Choose wallet'>
      <h2>{linking ? 'Associate another wallet' : 'Choose your wallet'}</h2><p>{linking ? 'Select the wallet you want to associate in your wallet app, then verify its message.' : 'Approve the sign-in message in your wallet app.'}</p>
      <div className={styles.providerList}>{choices.map(item => <button className='outline-button' key={item.id} disabled={busy} onClick={() => void connect(item.provider, linking)}>{item.name}<ArrowUpRight size={14}/></button>)}</div>
      {!choices.length && <><p role="status">{notice || 'No Solana wallet was found in this browser.'}</p>{isMobileBrowser(window) && walletBrowserLinks(window.location.href).map(link => <a className="outline-button" key={link.name} href={link.href} rel="external noopener noreferrer">Open in {link.name}</a>)}</>}
      <button className='workspace-text-link' type='button' disabled={busy} onClick={() => setChoosing(false)}>Cancel</button>
    </section>}
    {!state && !busy && <button className='outline-button' onClick={() => { setBusy(true); void refresh().catch(error => setError(error.message)).finally(() => setBusy(false)); }}>Retry account</button>}
  </section>;
}
