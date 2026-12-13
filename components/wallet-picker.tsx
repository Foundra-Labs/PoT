'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Wallet } from 'lucide-react';
import { walletBrowserLinks } from '@/lib/proof/phantom-browse.mjs';
import { clearWalletPublic, connectWalletMenu, isMobileBrowser, prepareWalletChoices, readWalletPublic, WALLET_PUBLIC_EVENT, walletIconSrc, writeWalletPublic } from '@/lib/proof/wallet-connect.mjs';
import { PHANTOM_DOWNLOAD } from '@/lib/proof/wallet-open.mjs';
import { ConnectedWalletPill } from './wallet-pill';
import { walletApi } from './wallet-workspace';

export const OPEN_WALLET_PICKER = 'pot-open-wallet-picker';

type WalletChoice = { id: string; name: string; icon?: string; provider: any };
type Menu = { wallets: WalletChoice[]; deepLinks: { name: string; href: string; address: string }[]; message: string };

export function openWalletPicker() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(OPEN_WALLET_PICKER));
}

export function WalletPicker({ open, title, wallets, deepLinks, message, busy, onClose, onChoose, labelId = 'wallet-picker-title', installHref = '', openToken = 0 }: {
  open: boolean; title: string; wallets: WalletChoice[]; deepLinks: { name: string; href: string }[];
  message: string; busy?: boolean; onClose: () => void; onChoose: (wallet: WalletChoice) => void; labelId?: string;
  installHref?: string; openToken?: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      node.dataset.token = String(openToken);
      if (!node.open) node.showModal();
      return;
    }
    if (node.open) {
      node.dataset.closing = node.dataset.token || '';
      node.close();
    }
  }, [open, openToken]);
  return <dialog ref={dialog} className="workspace-menu" aria-labelledby={labelId} onClose={() => {
    const node = dialog.current;
    const echoed = Boolean(node?.dataset.closing);
    if (node) delete node.dataset.closing;
    // node.close() echoes close after React already set open to false. Escape does not.
    if (echoed) return;
    onClose();
  }}>
    <div>
      <header><h2 id={labelId}>{title}</h2>
        <button type="button" className="workspace-icon-button" aria-label="Close wallet picker" onClick={onClose}>×</button>
      </header>
      <div className="workspace-nav">
        {wallets.map(wallet => <button type="button" className="outline-button" key={wallet.id} disabled={!!busy} onClick={() => onChoose(wallet)}>{wallet.name}</button>)}
        {deepLinks.map(link => <a className="outline-button" key={link.name} href={link.href} rel="external noopener noreferrer">Open in {link.name}</a>)}
        {message && <p role="status">{message}</p>}
        {installHref ? <a className="outline-button" href={installHref} target="_blank" rel="external noopener noreferrer">Install Phantom</a> : null}
        {!wallets.length && !deepLinks.length && !message && !installHref && <p role="status">No Solana wallet was found in this browser.</p>}
      </div>
    </div>
  </dialog>;
}

export function ToolbarWallet({ signedIn, address, admin = false, onSignedIn, mode = 'session', compact = false, hostOnly = false, labelId = 'wallet-picker-toolbar' }: { signedIn: boolean; address: string; admin?: boolean; onSignedIn?: () => void; mode?: 'session' | 'public-key'; compact?: boolean; hostOnly?: boolean; labelId?: string }) {
  const [open, setOpen] = useState(false);
  const [openToken, setOpenToken] = useState(0);
  const request = useRef(0);
  const [menu, setMenu] = useState<Menu>({ wallets: [], deepLinks: [], message: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [localAddress, setLocalAddress] = useState('');
  const [icon, setIcon] = useState('');
  const [copied, setCopied] = useState(false);
  const providerRef = useRef<{ disconnect?: () => Promise<void>; on?: (event: string, listener: (next: unknown) => void) => void; removeListener?: (event: string, listener: (next: unknown) => void) => void } | null>(null);
  const disconnectRef = useRef<() => Promise<void>>(async () => {});
  const accountHandler = useRef<(next: unknown) => void>(() => {});
  const onAccount = useCallback((next: unknown) => { accountHandler.current(next); }, []);
  const shown = mode === 'public-key' ? localAddress : (localAddress || address);
  const connected = mode === 'public-key' ? Boolean(localAddress) : signedIn;
  useEffect(() => {
    const saved = readWalletPublic();
    if (mode === 'public-key' && saved?.address) { setLocalAddress(saved.address); setIcon(saved.icon); }
    if (mode === 'session' && address && saved?.address === address) setIcon(saved.icon);
    const onPublic = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      if (mode === 'public-key') { setLocalAddress(detail.address || ''); setIcon(walletIconSrc(detail.icon)); }
    };
    window.addEventListener(WALLET_PUBLIC_EVENT, onPublic);
    return () => window.removeEventListener(WALLET_PUBLIC_EVENT, onPublic);
  }, [mode, address]);
  function dismiss() {
    request.current += 1;
    setOpen(false);
  }
  async function show() {
    const ticket = ++request.current;
    setError('');
    let plan: any = { action: 'empty', wallets: [] };
    try { plan = await prepareWalletChoices(window); }
    catch (cause: any) { setError(cause?.message || 'No Solana wallet could be opened.'); }
    if (ticket !== request.current) return;
    const next = connectWalletMenu(plan, { mobile: isMobileBrowser(window) });
    setMenu({
      wallets: next.wallets,
      deepLinks: next.deepLinks ? walletBrowserLinks(window.location.href) : [],
      message: next.message,
    });
    setOpenToken(ticket);
    setOpen(true);
  }
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    const openPicker = () => { void showRef.current(); };
    window.addEventListener(OPEN_WALLET_PICKER, openPicker);
    return () => window.removeEventListener(OPEN_WALLET_PICKER, openPicker);
  }, []);
  async function choose(wallet: WalletChoice) {
    setBusy(true); setError('');
    try {
      const connected = await wallet.provider.connect();
      const selected = (connected?.publicKey || wallet.provider.publicKey)?.toString();
      if (!selected) throw new Error('Select a Solana wallet and try again.');
      const mark = walletIconSrc(wallet.icon);
      providerRef.current?.removeListener?.('accountChanged', onAccount);
      providerRef.current = wallet.provider;
      wallet.provider.on?.('accountChanged', onAccount);
      const readOnly = mode === 'public-key' && window.location.pathname !== '/account';
      if (readOnly) {
        writeWalletPublic({ address: selected, icon: mark, name: wallet.name, provider: wallet.provider });
        setLocalAddress(selected);
        setIcon(mark);
        dismiss();
        return;
      }
      const challenge = await walletApi('challenge', { address: selected });
      const signed = await wallet.provider.signMessage(new TextEncoder().encode(challenge.message), 'utf8');
      await walletApi('verify', { nonce: challenge.nonce, signature: Array.from(signed.signature || signed) }, { provider: wallet.provider, address: selected });
      writeWalletPublic({ address: selected, icon: mark, name: wallet.name, provider: wallet.provider });
      setIcon(mark);
      dismiss();
      onSignedIn?.();
    } catch (cause: any) {
      setError(cause?.message || 'Wallet sign-in was cancelled.');
      setOpen(true);
    } finally { setBusy(false); }
  }
  accountHandler.current = (next) => {
    const selected = typeof next === 'string' ? next : '';
    if (!selected || mode === 'session') { void disconnectRef.current(); return; }
    writeWalletPublic({ address: selected, icon, name: '', provider: providerRef.current });
    setLocalAddress(selected);
  };
  async function disconnect() {
    setBusy(true); setError('');
    try {
      providerRef.current?.removeListener?.('accountChanged', onAccount);
      await providerRef.current?.disconnect?.();
      providerRef.current = null;
      if (mode === 'session') await walletApi('logout');
      clearWalletPublic();
      setLocalAddress('');
      setIcon('');
    } catch (cause: any) { setError(cause?.message || 'Sign-out could not be confirmed.'); }
    finally { setBusy(false); }
  }
  disconnectRef.current = disconnect;
  async function copyAddress() {
    try { await navigator.clipboard.writeText(shown); setCopied(true); }
    catch { setCopied(false); }
  }
  const installHref = hostOnly && !menu.wallets.length && !menu.deepLinks.length ? PHANTOM_DOWNLOAD : '';
  return <>
    {hostOnly ? null : connected ? <ConnectedWalletPill address={shown} icon={icon} copied={copied} busy={busy} admin={admin} chevron={!compact} onCopy={() => void copyAddress()} onDisconnect={() => void disconnect()} /> : <button type="button" className={compact ? 'pot-iconbtn' : 'research-account wallet-slot-button'} aria-label="Connect wallet" onClick={() => void show()} disabled={busy}><Wallet size={18} aria-hidden="true"/></button>}
    <WalletPicker open={open} openToken={openToken} title="Connect wallet" labelId={labelId} wallets={menu.wallets} deepLinks={menu.deepLinks} message={error || menu.message} busy={busy} installHref={installHref}
      onClose={dismiss} onChoose={wallet => void choose(wallet)}/>
  </>;
}

/** Listens for public Connect wallet buttons. No extra header control. */
export function PublicWalletPickerHost() {
  return <ToolbarWallet signedIn={false} address="" mode="public-key" hostOnly labelId="wallet-picker-public" onSignedIn={() => { window.location.assign('/account'); }} />;
}
