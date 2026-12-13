import { standardSolanaProviders } from './solana-wallet-standard.mjs';

// Browser coordination only. The server always authorizes the signed session.
export const WALLET_SESSION_EVENT = 'pot-wallet-session-changed';
export const WALLET_PROVIDER_EVENT = 'pot-wallet-provider-bound';
export const WALLET_SESSION_SYNC_KEY = 'pot-wallet-session-sync-v1';
export const WALLET_SESSION_REVISION_KEY = 'pot-wallet-session-revision-v1';
export const WALLET_PROVIDER_HINT_KEY = 'pot-wallet-provider-v1';

// A nonsecret ordering marker, never an authentication credential. Successful
// cookie mutations advance it while holding the same cross-tab mutation lock.
let sessionRevision = null;
export function readWalletSessionRevision() {
  try { if (typeof window !== 'undefined') return window.localStorage.getItem(WALLET_SESSION_REVISION_KEY); } catch { /* Use this tab's fallback when storage is disabled. */ }
  return sessionRevision;
}
export function advanceWalletSessionRevision() {
  sessionRevision = crypto.randomUUID();
  try { if (typeof window !== 'undefined') window.localStorage.setItem(WALLET_SESSION_REVISION_KEY, sessionRevision); } catch { /* Cross-tab storage is optional. */ }
  return sessionRevision;
}

// True only while a scan payment is inside the wallet prompt. Session restore,
// revocation, and remount must wait so a mobile wallet sheet cannot sign the
// buyer out before the receipt or the cancellation is recorded.
let paymentApproving = false;
export function setWalletPaymentApproving(active) {
  paymentApproving = active === true;
}
export function walletPaymentApproving() {
  return paymentApproving;
}

export function providerAddress(provider) {
  try { return provider?.publicKey?.toString() || null; } catch { return null; }
}

export function walletProviders(scope) {
  const seen = new Set();
  return standardSolanaProviders(scope).filter(({ provider }) => {
    if (!provider || seen.has(provider)) return false;
    seen.add(provider);
    return true;
  });
}

// Serialize cookie-changing responses, including between tabs where Web Locks
// are available. A delayed logout cannot clear a later sign-in cookie.
let mutations = Promise.resolve();
export function serializeWalletMutation(work, locks = globalThis.navigator?.locks) {
  const current = mutations.then(() => locks?.request
    ? locks.request('pot-wallet-session-mutation', work) : work());
  mutations = current.catch(() => undefined);
  return current;
}

export function notifyWalletSession(action, source = '', revision = readWalletSessionRevision()) {
  if (typeof window === 'undefined') return;
  const detail = { action, source, revision, id: crypto.randomUUID() };
  window.dispatchEvent(new CustomEvent(WALLET_SESSION_EVENT, { detail }));
  // The cross-tab notice contains no cookie, signature, or wallet address.
  try { window.localStorage.setItem(WALLET_SESSION_SYNC_KEY, JSON.stringify(detail)); } catch { /* Browser storage can be disabled. */ }
}

export function bindSignedWalletProvider(provider, address) {
  if (!provider || typeof address !== 'string' || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(WALLET_PROVIDER_EVENT, { detail: { provider, address } }));
}

/** Watch the provider belonging to a verified session, never unrelated wallets. */
export function createWalletSessionGuard({ logout, onBlock, onClear, onError, onRefresh = () => {}, readRevision = readWalletSessionRevision, notify = (_action, _revision) => {}, saveHint = (_hint) => {} }) {
  let active = null, stopped = false, generation = 0, pending = null, pendingGeneration = -1, blocked = false;
  let boundRevision = readRevision();
  const detach = () => {
    if (!active) return;
    const { provider, accountChanged, disconnect } = active;
    const remove = typeof provider.removeListener === 'function' ? provider.removeListener.bind(provider)
      : typeof provider.off === 'function' ? provider.off.bind(provider) : null;
    remove?.('accountChanged', accountChanged); remove?.('disconnect', disconnect);
    active = null;
  };
  const clear = () => {
    if (walletPaymentApproving()) return;
    generation++; detach(); blocked = false; boundRevision = readRevision(); saveHint(null); onClear();
  };
  const refresh = () => {
    if (walletPaymentApproving()) return;
    // Keep the public provider hint until the refreshed server summary selects
    // the newly signed provider. Never infer a sign-in from the marker itself.
    generation++; detach(); blocked = false; boundRevision = readRevision(); onClear(); onRefresh();
  };
  const revoke = () => {
    if (stopped || walletPaymentApproving() || (pending && pendingGeneration === generation)) return pending;
    generation++; const current = generation, expectedRevision = boundRevision;
    pendingGeneration = current;
    detach(); blocked = true; onBlock(); notify('invalidating', expectedRevision);
    const attempt = Promise.resolve().then(() => logout(() => !stopped && generation === current && readRevision() === expectedRevision)).then(result => {
      if (stopped || generation !== current) return;
      // A newer committed sign-in can win the lock before this queued logout.
      // The old request must then be skipped, even before its storage notice
      // reaches this tab. Likewise, never broadcast an obsolete completion.
      if (result?.superseded || (result?.revision && result.revision !== readRevision())) { refresh(); return; }
      clear(); notify('logout', result?.revision ?? readRevision());
    }, () => {
      if (stopped || generation !== current) return;
      if (readRevision() !== expectedRevision) { refresh(); return; }
      onError('Your wallet changed, but sign-out could not be confirmed. Retry sign-out to continue.');
      notify('logout-error', expectedRevision);
    }).finally(() => { if (pending === attempt) pending = null; });
    pending = attempt;
    return attempt;
  };
  return {
    bind(provider, address, id = '') {
      if (stopped || walletPaymentApproving() || !provider || typeof address !== 'string') return;
      if (active?.provider === provider && active?.address === address) return;
      const wasBlocked = blocked;
      generation++; detach(); blocked = false; boundRevision = readRevision();
      if (wasBlocked) onClear();
      const accountChanged = key => {
        if (walletPaymentApproving()) return;
        let next = null;
        try { next = key?.toString() || null; } catch { /* Treat an unreadable key as disconnected. */ }
        if (next !== address) void revoke();
      };
      const disconnect = () => {
        if (walletPaymentApproving()) return;
        // A wallet browser can emit disconnect while the same account is still
        // selected. A real disconnect clears the connected account.
        if (provider.isConnected === true && providerAddress(provider) === address) return;
        void revoke();
      };
      active = { provider, address, accountChanged, disconnect };
      provider.on?.('accountChanged', accountChanged); provider.on?.('disconnect', disconnect);
      saveHint(id ? { id, address } : null);
      const connected = providerAddress(provider);
      if (connected && connected !== address && !walletPaymentApproving()) void revoke();
    },
    revoke,
    clear() { if (!stopped) clear(); },
    external(action, revision = readRevision()) {
      if (stopped || walletPaymentApproving()) return;
      // Storage notices can be delivered after a later mutation committed.
      if (revision !== readRevision()) return;
      if (action === 'invalidating') {
        // Simultaneous provider events in two tabs must not cancel both of their
        // queued logout attempts. One successful revocation will clear both.
        if (blocked && revision === boundRevision) return;
        generation++; detach(); blocked = true; boundRevision = revision; onBlock();
      } else if (action === 'logout-error' && blocked) {
        onError('Sign-out in another tab could not be confirmed. Retry sign-out to continue.');
      } else if (action === 'logout') clear();
      else if (action === 'verify') {
        // A delayed notice for this same session cannot cancel its revocation.
        // A different committed revision supersedes the old session safely.
        if (blocked && revision === boundRevision) return;
        refresh();
      }
    },
    stop() { stopped = true; generation++; detach(); },
    get blocked() { return blocked; },
    get pending() { return pending; },
  };
}
