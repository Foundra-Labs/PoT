import { standardSolanaProviders } from './solana-wallet-standard.mjs';
import { walletProviders } from './wallet-session-client.mjs';
import { isMobileClient } from './wallet-open.mjs';

const mobileReady = new WeakSet();

export const OPEN_WALLET_PICKER = 'pot-open-wallet-picker';

/** @param {{intent?: 'signin'|'link', expectedAddress?: string, onComplete?: () => void}} [detail] */
export function openWalletPicker(detail = {}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_WALLET_PICKER, { detail }));
}

export function inWalletBrowser(scope = globalThis) {
  const agent = String(scope?.navigator?.userAgent || '');
  return /Phantom|Solflare|Backpack|Jupiter|CoinbaseWallet|Coinbase Wallet/i.test(agent);
}

export function isAndroidBrowser(scope = globalThis) {
  const agent = String(scope?.navigator?.userAgent || '');
  return /Android/i.test(agent) && !/iPhone|iPad|iPod/i.test(agent);
}

export function isMobileBrowser(scope = globalThis) {
  return isMobileClient(scope?.navigator, scope?.matchMedia?.bind(scope));
}

// The connect button always opens a picker. A phone with no injected wallet
// gets in-app browser links. A desktop with no wallet gets a visible message.
export function connectWalletMenu(plan, { mobile = false } = {}) {
  const wallets = plan?.action === 'connect' && plan.wallet ? [plan.wallet]
    : Array.isArray(plan?.wallets) ? plan.wallets
    : Array.isArray(plan) ? plan : [];
  const detected = wallets.filter(wallet => wallet?.provider?.connect && wallet?.provider?.signMessage);
  const injected = detected.filter(wallet => !wallet.remote);
  const deepLinks = mobile && injected.length === 0;
  const message = detected.length ? ''
    : deepLinks ? 'No wallet is installed in this browser. Open this page in Phantom, Solflare, or Backpack.'
    : 'No Solana wallet was found in this browser. Install Phantom, Solflare, or Backpack, then try again.';
  return { action: 'pick', wallets: detected, deepLinks, message };
}

// One injected wallet connects immediately. Several wallets open the picker.
// Inside a wallet's own browser, the injected wallet is the one that connects.
export function walletConnectPlan(wallets, { inApp = false } = {}) {
  const list = Array.isArray(wallets) ? wallets.filter(Boolean) : [];
  const local = list.filter(wallet => !wallet.remote);
  if (inApp && local.length === 1) return { action: 'connect', wallet: local[0] };
  if (inApp && local.length > 1) return { action: 'pick', wallets: local };
  if (list.length === 1) return { action: 'connect', wallet: list[0] };
  if (list.length > 1) return { action: 'pick', wallets: list };
  return { action: 'empty', wallets: [] };
}

export async function ensureMobileWallet(scope = globalThis.window) {
  if (!scope || mobileReady.has(scope) || !isAndroidBrowser(scope) || inWalletBrowser(scope)) return;
  mobileReady.add(scope);
  standardSolanaProviders(scope);
  // If the optional mobile module fails to load, still offer the regular
  // wallet browser links and let the next user request retry discovery.
  const mobile = await import('@solana-mobile/wallet-standard-mobile').catch(() => null);
  if (!mobile) { mobileReady.delete(scope); return; }
  mobile.registerMwa({
    appIdentity: {
      name: 'Proof of Touch',
      uri: scope.location?.origin || 'https://proofoftouch.com',
      icon: '/proof-mark.png',
    },
    chains: ['solana:mainnet'],
    authorizationCache: mobile.createDefaultAuthorizationCache(),
    chainSelector: mobile.createDefaultChainSelector(),
    onWalletNotFound: mobile.createDefaultWalletNotFoundHandler(),
  });
}

export const WALLET_PUBLIC_KEY = 'pot-wallet-public-v1';
export const WALLET_PUBLIC_EVENT = 'pot-wallet-public';
let connectedProvider = null;

/** Wallet Standard icons are data URIs. Scriptable SVG is rejected. */
export function walletIconSrc(icon) {
  if (typeof icon !== 'string') return '';
  const value = icon.trim();
  if (!value || value.length > 80_000) return '';
  if (/^data:image\/(?:png|webp);base64,[a-z0-9+/=]+$/i.test(value)) return value;
  const svg = /^data:image\/svg\+xml;base64,([a-z0-9+/=]+)$/i.exec(value);
  if (!svg) return '';
  try {
    const text = atob(svg[1]);
    if (text.length > 20_000 || /<script|on\w+\s*=|javascript:|foreignObject/i.test(text)) return '';
    return value;
  } catch { return ''; }
}

export function readWalletPublic() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(WALLET_PUBLIC_KEY) || 'null');
    if (!parsed || typeof parsed.address !== 'string') return null;
    return { address: parsed.address, icon: walletIconSrc(parsed.icon), name: typeof parsed.name === 'string' ? parsed.name : '' };
  } catch { return null; }
}

export function writeWalletPublic(detail) {
  connectedProvider = detail?.provider || null;
  const saved = { address: detail?.address || '', icon: walletIconSrc(detail?.icon), name: detail?.name || '' };
  try { sessionStorage.setItem(WALLET_PUBLIC_KEY, JSON.stringify(saved)); } catch { /* Storage is optional. */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(WALLET_PUBLIC_EVENT, { detail: saved }));
  return saved;
}

export function clearWalletPublic() {
  connectedProvider = null;
  try { sessionStorage.removeItem(WALLET_PUBLIC_KEY); } catch { /* Storage is optional. */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(WALLET_PUBLIC_EVENT, { detail: { address: '' } }));
}

export function walletHealthProvider() {
  return connectedProvider;
}

export async function prepareWalletChoices(scope = globalThis.window) {
  await ensureMobileWallet(scope);
  const wallets = walletProviders(scope).filter(item => item.provider?.connect && item.provider?.signMessage);
  return walletConnectPlan(wallets, { inApp: inWalletBrowser(scope) });
}
