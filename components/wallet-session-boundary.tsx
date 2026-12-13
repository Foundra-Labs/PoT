'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ensureMobileWallet } from '@/lib/proof/wallet-connect.mjs';
import { advanceWalletSessionRevision, createWalletSessionGuard, notifyWalletSession, providerAddress,
  serializeWalletMutation, walletPaymentApproving, walletProviders, WALLET_PROVIDER_EVENT, WALLET_PROVIDER_HINT_KEY,
  WALLET_SESSION_EVENT, WALLET_SESSION_SYNC_KEY } from '@/lib/proof/wallet-session-client.mjs';

export default function WalletSessionBoundary({ children }: { children: ReactNode }) {
  const [blocked, setBlocked] = useState(false), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const retry = useRef<() => unknown>(() => {});
  useEffect(() => {
    const source = crypto.randomUUID();
    let stopped = false, check = 0, controller: AbortController | null = null, verifiedAddress: string | null = null;
    const saveHint = (hint: { id: string; address: string } | null) => {
      try { if (hint) sessionStorage.setItem(WALLET_PROVIDER_HINT_KEY, JSON.stringify(hint)); else sessionStorage.removeItem(WALLET_PROVIDER_HINT_KEY); } catch { /* Optional public provider hint. */ }
    };
    const guard = createWalletSessionGuard({
      logout: (stillCurrent: () => boolean) => serializeWalletMutation(async () => {
        if (!stillCurrent()) return { superseded: true };
        const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({}), signal: AbortSignal.timeout(10000) });
        const result = await response.json() as { ok?: boolean };
        if (!response.ok || result.ok !== true) throw new Error('Sign-out unavailable.');
        return { revision: advanceWalletSessionRevision() };
      }),
      onBlock: () => { check++; controller?.abort(); setBlocked(true); setError(''); },
      onClear: () => { check++; controller?.abort(); verifiedAddress = null; setBlocked(false); setError(''); setRevision(value => value + 1); },
      onError: (message: string) => setError(message),
      onRefresh: () => { void restore(); },
      notify: (action: string, revision: string | null) => notifyWalletSession(action, source, revision), saveHint,
    });
    retry.current = () => void guard.revoke();
    const bind = (event: Event) => {
      if (walletPaymentApproving()) return;
      const detail = (event as CustomEvent).detail;
      if (!detail?.provider || typeof detail.address !== 'string') return;
      check++; controller?.abort();
      const id = walletProviders(window).find((row: { provider: unknown }) => row.provider === detail.provider)?.id;
      guard.bind(detail.provider, detail.address, id);
      verifiedAddress = detail.address;
    };
    const restore = async () => {
      if (walletPaymentApproving() || guard.blocked || document.visibilityState === 'hidden') return;
      const current = ++check; controller?.abort(); controller = new AbortController(); const abort = controller;
      try {
        const response = await fetch('/api/account/me', { credentials: 'same-origin', cache: 'no-store',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]) });
        const state = await response.json() as { error?: string; signedIn?: boolean; address?: string; identities?: { wallets?: { address?: string; signedIn?: boolean }[] } };
        const sessionAddress = typeof state.address === 'string' ? state.address : state.identities?.wallets?.find(row => row.signedIn)?.address;
        if (stopped || walletPaymentApproving() || current !== check || abort.signal.aborted) return;
        if (!response.ok && !(response.status === 401 && state.signedIn === false && !state.error)) return;
        if (state.signedIn !== true || typeof sessionAddress !== 'string') { if (verifiedAddress) guard.clear(); return; }
        verifiedAddress = sessionAddress;
        let hint: { id?: string; address?: string } | null = null;
        try { hint = JSON.parse(sessionStorage.getItem(WALLET_PROVIDER_HINT_KEY) || 'null'); } catch { /* Optional. */ }
        const providers = walletProviders(window);
        const selected = providers.find((row: { provider: unknown }) => providerAddress(row.provider) === sessionAddress)
          || (hint?.address === sessionAddress ? providers.find((row: { id: string }) => row.id === hint?.id) : null);
        // A provider can be absent during mobile return or not injected in a new
        // tab. Absence does not invent a disconnect or revoke a valid session.
        if (selected) guard.bind(selected.provider, sessionAddress, selected.id);
      } catch { /* Server-side checks remain authoritative when this read fails. */ }
    };
    const changed = (event: Event) => {
      if (walletPaymentApproving()) return;
      const detail = (event as CustomEvent).detail;
      if (detail?.source === source) return;
      if (['invalidating', 'logout-error', 'logout'].includes(detail?.action)) guard.external(detail.action, detail.revision);
      if (detail?.action === 'verify') void restore();
    };
    const external = (event: StorageEvent) => {
      if (walletPaymentApproving() || event.key !== WALLET_SESSION_SYNC_KEY || !event.newValue) return;
      try {
        const detail = JSON.parse(event.newValue);
        if (typeof detail.id !== 'string' || !['invalidating', 'logout-error', 'logout', 'verify'].includes(detail.action)) return;
        guard.external(detail.action, detail.revision);
      } catch { /* Ignore unrelated or malformed browser storage. */ }
    };
    const visible = () => { if (!walletPaymentApproving() && document.visibilityState === 'visible') void restore(); };
    window.addEventListener(WALLET_PROVIDER_EVENT, bind);
    window.addEventListener(WALLET_SESSION_EVENT, changed);
    window.addEventListener('storage', external);
    document.addEventListener('visibilitychange', visible);
    void ensureMobileWallet(window).finally(() => { if (!stopped && !walletPaymentApproving()) void restore(); });
    return () => { stopped = true; check++; controller?.abort(); guard.stop(); retry.current = () => {};
      window.removeEventListener(WALLET_PROVIDER_EVENT, bind); window.removeEventListener(WALLET_SESSION_EVENT, changed);
      window.removeEventListener('storage', external); document.removeEventListener('visibilitychange', visible); };
  }, []);
  if (blocked) return <main className='setup-shell' aria-live='polite'><section className='setup-card'>
    <h1>Wallet session ended</h1><p>{error || 'Signing out after your wallet changed. Private account views are closed.'}</p>
    {error && <button className='primary-button' onClick={() => retry.current()}>Retry sign-out</button>}
  </section></main>;
  return <Fragment key={revision}>{children}</Fragment>;
}
