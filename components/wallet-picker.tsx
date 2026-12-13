'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, ShieldCheck, Wallet, X } from 'lucide-react';
import { walletBrowserLinks } from '@/lib/proof/phantom-browse.mjs';
import { OPEN_WALLET_PICKER, clearWalletPublic, connectWalletMenu, isMobileBrowser, prepareWalletChoices, readWalletPublic, WALLET_PUBLIC_EVENT, walletHealthProvider, walletIconSrc, writeWalletPublic } from '@/lib/proof/wallet-connect.mjs';
import { PHANTOM_DOWNLOAD } from '@/lib/proof/wallet-open.mjs';
import { providerAddress, WALLET_SESSION_EVENT } from '@/lib/proof/wallet-session-client.mjs';
import { ConnectedWalletPill } from './wallet-pill';
import { useWalletAttempt, WalletNotice } from './use-wallet-attempt';
import { walletApi } from './wallet-workspace';
import styles from './wallet-picker.module.css';

export { OPEN_WALLET_PICKER, openWalletPicker } from '@/lib/proof/wallet-connect.mjs';

type PickerIntent = { intent?: 'signin' | 'link'; expectedAddress?: string; onComplete?: () => void };
type Option = { id: string; name: string; icon?: string };
type WalletChoice = Option & { provider: {
  connect: () => Promise<{ publicKey: string }>;
  canSend: (address: string) => boolean;
  signMessage: (message: Uint8Array) => Promise<{ signature: Uint8Array }>;
  on?: (event: string, listener: (next: unknown) => void) => void;
  removeListener?: (event: string, listener: (next: unknown) => void) => void;
} };
type BrowserLink = { name: string; href: string };
type Menu = { wallets: WalletChoice[]; deepLinks: BrowserLink[]; message: string };

export function WalletPicker<T extends Option>({ open, title, wallets, deepLinks, message, busy, onClose, onChoose, labelId = 'wallet-picker-title', installHref = '', description = 'Choose a wallet for this checkout. You’ll review the payment separately.', locked = false, error = '', children }: {
  open: boolean; title: string; wallets: T[]; deepLinks: BrowserLink[];
  message: string; busy?: boolean; onClose: () => void; onChoose: (wallet: T) => void; labelId?: string;
  installHref?: string; description?: string; locked?: boolean; error?: string; children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);
  // Let React own the open state so a delayed native close can't dismiss a new prompt.
  return <dialog ref={dialog} className={styles.picker} aria-labelledby={labelId} aria-describedby={labelId + '-description'}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!locked) onClose(); }}
    onClick={event => { if (!locked && event.target === event.currentTarget) onClose(); }}>
    <div className={styles.body}>
      <div className={styles.header}>
        <img src="/proof-mark.png" alt="" width={40} height={40} />
        <h2 id={labelId}><small>Proof of Touch · Solana</small>{title}</h2>
        <button type="button" className={styles.close} aria-label="Close wallet picker" disabled={locked} onClick={onClose}><X size={19} aria-hidden="true" /></button>
      </div>
      <p id={labelId + '-description'}>{description}</p>
      {children}
      {error ? <p className={styles.status} role="alert">{error}</p> :
        message ? <p className={styles.status} role="status">{message}</p> : null}
      {(wallets.length || deepLinks.length || installHref) ? <div className={styles.choices} aria-busy={!!busy}>
        {wallets.map(wallet => {
          const icon = walletIconSrc(wallet.icon);
          return <button type="button" className={styles.option} key={wallet.id} disabled={!!busy} onClick={() => onChoose(wallet)}>
            {icon ? <img src={icon} alt="" width={26} height={26} /> : <Wallet size={22} aria-hidden="true" />}
            <span>{wallet.name}</span><ChevronRight size={18} aria-hidden="true" />
          </button>;
        })}
        {!busy && deepLinks.map(link => <a className={styles.option} key={link.name} href={link.href} rel="external noopener noreferrer">
          <Wallet size={22} aria-hidden="true" /><span>Open in {link.name}</span><ArrowUpRight size={18} aria-hidden="true" />
        </a>)}
        {!busy && installHref ? <a className={styles.option} href={installHref} target="_blank" rel="external noopener noreferrer">
          <Wallet size={22} aria-hidden="true" /><span>Install Phantom</span><ArrowUpRight size={18} aria-hidden="true" />
        </a> : null}
      </div> : !message && !error && !children && <p role="status">No Solana wallet was found in this browser.</p>}
    </div>
    <p className={styles.notice}><ShieldCheck size={16} aria-hidden="true" />Keep your recovery phrase private. If your wallet shows a warning, stop and close the request.</p>
  </dialog>;
}

export function ToolbarWallet({ signedIn, address, admin = false, onSignedIn, mode = 'session', compact = false, hostOnly = false, labelId = 'wallet-picker-toolbar' }: { signedIn: boolean; address: string; admin?: boolean; onSignedIn?: () => void; mode?: 'session' | 'public-key'; compact?: boolean; hostOnly?: boolean; labelId?: string }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [intent, setIntent] = useState<PickerIntent>({});
  const { progress, error, locked, run, cancel } = useWalletAttempt();
  const [localAddress, setLocalAddress] = useState('');
  const [icon, setIcon] = useState('');
  const [owner, setOwner] = useState<WalletChoice['provider'] | null>(null);
  const [copied, setCopied] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const readOnly = mode === 'public-key';
  const linking = intent.intent === 'link';
  const shown = readOnly ? localAddress : address;
  const connected = readOnly ? Boolean(localAddress) : signedIn;
  const busy = Boolean(progress);

  useEffect(() => {
    function sync(event?: Event) {
      const saved = event ? (event as CustomEvent).detail : readWalletPublic();
      if (readOnly) {
        setLocalAddress(saved?.address || '');
        setOwner(walletHealthProvider());
      }
      setIcon(readOnly || (address && saved?.address === address) ? walletIconSrc(saved?.icon) : '');
    }
    const clear = (event: Event) => {
      if ((event as CustomEvent).detail?.action === 'logout') clearWalletPublic();
    };
    sync();
    window.addEventListener(WALLET_PUBLIC_EVENT, sync);
    window.addEventListener(WALLET_SESSION_EVENT, clear);
    return () => {
      window.removeEventListener(WALLET_PUBLIC_EVENT, sync);
      window.removeEventListener(WALLET_SESSION_EVENT, clear);
    };
  }, [readOnly, address]);

  // The signed workspace already has WalletSessionBoundary. Only subscribe to
  // account changes here for read-only connections without a wallet session.
  useEffect(() => {
    if (!readOnly || !localAddress || !owner) return;
    const provider = owner;
    const changed = (next: unknown) => {
      if (walletHealthProvider() !== provider) return;
      if (typeof next !== 'string' || next !== providerAddress(provider)) { clearWalletPublic(); return; }
      writeWalletPublic({ ...readWalletPublic(), address: next, provider });
    };
    provider.on?.('accountChanged', changed);
    return () => provider.removeListener?.('accountChanged', changed);
  }, [readOnly, localAddress, owner]);

  const show = useCallback((options: PickerIntent = {}) => {
    void run('Looking for Solana wallets…', async (_, signal) => {
      setIntent(options);
      setMenu({ wallets: [], deepLinks: [], message: '' });
      const plan = await prepareWalletChoices(window);
      signal.throwIfAborted();
      const next = connectWalletMenu(plan, { mobile: isMobileBrowser(window) });
      const needsUpdate = options.expectedAddress && !next.wallets.length;
      setMenu({
        wallets: next.wallets,
        deepLinks: next.deepLinks ? walletBrowserLinks(window.location.href) : [],
        message: needsUpdate
          ? 'No compatible wallet was found for payment. Update your wallet to a version that supports Solana Wallet Standard, then reload this page.'
          : next.message,
      });
    });
  }, [run]);

  useEffect(() => {
    const openPicker = (event: Event) => {
      const detail = (event as CustomEvent<PickerIntent>).detail || {};
      // Public account sign-in uses the SIWS endpoints in WalletSignIn.
      if (!readOnly || (detail.intent !== 'signin' && window.location.pathname !== '/account')) show(detail);
    };
    window.addEventListener(OPEN_WALLET_PICKER, openPicker);
    return () => window.removeEventListener(OPEN_WALLET_PICKER, openPicker);
  }, [show, readOnly]);

  function choose(wallet: WalletChoice) {
    const { provider } = wallet;
    void run('Confirm the connection in ' + wallet.name + '.', async (report, signal) => {
      const result = await provider.connect();
      signal.throwIfAborted();
      const selected = result.publicKey;
      const checkAccount = () => {
        if (!selected || providerAddress(provider) !== selected) throw new WalletNotice('Your wallet changed. Select the account and try again.');
      };
      checkAccount();
      if (intent.expectedAddress && selected !== intent.expectedAddress) {
        throw new WalletNotice('The selected account does not match. Switch accounts in your wallet and try again.');
      }
      if (intent.expectedAddress && !provider.canSend(selected)) {
        throw new WalletNotice('This wallet cannot approve the payment. Update your wallet or choose one that supports Solana transactions.');
      }
      if (!readOnly) {
        report('Preparing a verification message…');
        const challenge = await walletApi('challenge', { address: selected, ...(linking ? { purpose: 'link' } : {}) });
        report('Review the message in ' + wallet.name + '. No funds will move.');
        checkAccount();
        const signed = await provider.signMessage(new TextEncoder().encode(challenge.message));
        report('Verifying your signature…', true);
        checkAccount();
        await walletApi('verify', {
          address: selected,
          purpose: linking ? 'link' : 'signin',
          nonce: challenge.nonce,
          signature: Array.from(signed.signature),
          signedMessage: challenge.message,
        }, { provider, address: selected });
      }
      if (!linking) writeWalletPublic({ address: selected, icon: wallet.icon, name: wallet.name, provider });
      setMenu(null);
      if (readOnly) {
        if (intent.onComplete) intent.onComplete();
        else if (window.location.pathname === '/') window.location.assign('/wallet');
      } else (intent.onComplete || onSignedIn)?.();
    });
  }

  async function disconnect() {
    setSignOutError('');
    const provider = walletHealthProvider();
    try {
      if (!readOnly) await walletApi('logout');
      clearWalletPublic();
      setMenu(null);
      await provider?.disconnect?.();
    } catch { setSignOutError('Disconnect could not be confirmed. Check your wallet’s connected apps.'); }
  }
  async function copyAddress() {
    try { await navigator.clipboard.writeText(shown); setCopied(true); }
    catch { setCopied(false); }
  }
  const installHref = !busy && !menu?.wallets.length && !menu?.deepLinks.length ? PHANTOM_DOWNLOAD : '';
  const description = readOnly && intent.expectedAddress
    ? 'Connect ' + intent.expectedAddress + ' to continue. You’ll review and approve the payment separately.'
    : readOnly ? 'Share your public Solana address for a read-only wallet check. No signature or payment is required.'
    : linking ? 'Sign a message to link this wallet to your account. This does not authorize spending.'
    : 'Sign one message to verify your address. This costs nothing and does not authorize spending.';
  return <>
    {hostOnly ? null : connected ? <ConnectedWalletPill address={shown} icon={icon} copied={copied} busy={busy} admin={admin} chevron={!compact} onCopy={() => void copyAddress()} onDisconnect={() => void disconnect()} /> : <button type="button" className={compact ? 'pot-iconbtn' : 'research-account wallet-slot-button'} aria-label="Connect wallet" aria-haspopup="dialog" onClick={() => show()} disabled={busy}><Wallet size={18} aria-hidden="true"/></button>}
    {signOutError && <p role="alert">{signOutError}</p>}
    <WalletPicker open={!!menu} title={linking ? 'Link wallet' : intent.expectedAddress ? 'Reconnect wallet' : 'Connect wallet'} description={description} labelId={labelId}
      wallets={menu?.wallets || []} deepLinks={menu?.deepLinks || []} message={progress || menu?.message || ''} error={error} busy={busy} locked={locked}
      installHref={installHref} onClose={() => { if (cancel()) setMenu(null); }} onChoose={choose}>
      {readOnly && localAddress && !intent.expectedAddress && <div className={styles.linked}>
        <span>Saved address<code>{localAddress.slice(0, 6)}…{localAddress.slice(-6)}</code></span>
        <button type="button" disabled={busy} onClick={() => void disconnect()}>{owner ? 'Disconnect' : 'Forget address'}</button>
      </div>}
    </WalletPicker>
  </>;
}

/** Listens for public Connect wallet buttons. No extra header control. */
export function PublicWalletPickerHost() {
  return <ToolbarWallet signedIn={false} address="" mode="public-key" hostOnly labelId="wallet-picker-public" />;
}
