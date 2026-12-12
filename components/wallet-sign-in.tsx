'use client';

import { useEffect } from 'react';
import { getWallets } from '@wallet-standard/app';
import { bindWalletButtons, isMobileClient, noProviderPlan, phantomBrowseUrl, runWalletClick, signInPageUrl } from '@/lib/proof/wallet-open.mjs';

const SIGN_IN = 'solana:signIn';
const SIGN_MESSAGE = 'solana:signMessage';
const CHAIN = 'solana:mainnet';

type WalletRecord = {
  name?: string;
  accounts?: { address?: string; chains?: string[]; features?: string[] }[];
  features?: Record<string, { signIn?: (input: Record<string, unknown>) => Promise<readonly { signature?: Uint8Array; signedMessage?: Uint8Array }[]>; signMessage?: (input: { account?: unknown; message: Uint8Array }) => Promise<readonly { signature?: Uint8Array }[]> }>;
  signIn?: (input: Record<string, unknown>) => Promise<{ signature?: Uint8Array; signedMessage?: Uint8Array | string }>;
  signMessage?: (message: Uint8Array, encoding?: string) => Promise<{ signature?: Uint8Array } | Uint8Array>;
};

function bytes(value: Uint8Array | number[] | undefined) {
  if (!value) return null;
  const list = Array.from(value);
  return list.length === 64 ? list : null;
}

function cancelled(error: unknown) {
  const code = (error as { code?: number })?.code;
  const message = error instanceof Error ? error.message : '';
  return code === 4001 || /reject|cancel|declin/i.test(message);
}

function errorSlot() {
  return document.getElementById('link-error') || document.querySelector('[data-wallet-error]');
}

function showError(message: string) {
  const node = errorSlot();
  if (!(node instanceof HTMLElement)) return;
  const text = node.querySelector('[data-error-text]');
  if (text) text.textContent = message;
  else node.textContent = message;
  node.hidden = false;
}

function clearError() {
  const node = errorSlot();
  if (!(node instanceof HTMLElement)) return;
  const text = node.querySelector('[data-error-text]');
  if (text) text.textContent = '';
  else node.textContent = '';
  node.hidden = true;
}

async function post(path: string, body: Record<string, unknown>) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as { error?: string; message?: string; input?: Record<string, unknown>; nonce?: string; token?: string };
  return { ok: response.ok, data };
}

async function signExact(wallet: WalletRecord, address: string, message: string, input: Record<string, unknown>) {
  const encoded = new TextEncoder().encode(message);
  const signIn = wallet.features?.[SIGN_IN]?.signIn;
  if (typeof signIn === 'function') {
    const [out] = await signIn({ ...input, address });
    const signed = out?.signedMessage ? new TextDecoder().decode(out.signedMessage) : '';
    const signature = bytes(out?.signature);
    if (signature && signed === message) return signature;
  }
  if (typeof wallet.signIn === 'function') {
    const out = await wallet.signIn({ ...input, address });
    const signed = typeof out?.signedMessage === 'string'
      ? out.signedMessage
      : out?.signedMessage ? new TextDecoder().decode(out.signedMessage) : '';
    const signature = bytes(out?.signature);
    if (signature && signed === message) return signature;
  }
  const account = wallet.accounts?.find(row => row.address === address) || wallet.accounts?.[0];
  const signMessage = wallet.features?.[SIGN_MESSAGE]?.signMessage;
  if (typeof signMessage === 'function' && account) {
    const [out] = await signMessage({ account, message: encoded });
    const signature = bytes(out?.signature);
    if (signature) return signature;
  }
  if (typeof wallet.signMessage === 'function') {
    const signed = await wallet.signMessage(encoded, 'utf8');
    const signature = bytes(signed instanceof Uint8Array ? signed : signed?.signature);
    if (signature) return signature;
  }
  return null;
}

function standardWallets() {
  try { return getWallets().get() as unknown as WalletRecord[]; }
  catch { return []; }
}

function canSign(wallet: WalletRecord) {
  return Boolean(wallet.features?.[SIGN_IN]?.signIn || wallet.features?.[SIGN_MESSAGE]?.signMessage || wallet.signIn || wallet.signMessage);
}

function phantomWallet() {
  const listed = standardWallets().find(wallet => wallet.name === 'Phantom' && canSign(wallet));
  if (listed) return listed;
  const browser = window as Window & { phantom?: { solana?: WalletRecord }; solana?: WalletRecord };
  const injected = browser.phantom?.solana || browser.solana || null;
  return injected && canSign(injected) ? injected : null;
}

function openPhantom(plan: { href: string; target?: string; rel?: string }) {
  if (plan.target === '_blank') {
    const opened = window.open(plan.href, '_blank', 'noopener');
    if (opened) opened.opener = null;
    return;
  }
  window.location.assign(plan.href);
}

function showLinks(wallets: { name: string; href: string }[], note: string) {
  const slot = document.querySelector('[data-wallet-picker]');
  if (!(slot instanceof HTMLElement)) return;
  slot.replaceChildren();
  for (const link of wallets) {
    const anchor = document.createElement('a');
    anchor.className = 'btn';
    anchor.href = link.href;
    anchor.rel = 'noopener';
    anchor.textContent = 'Open in ' + link.name;
    slot.appendChild(anchor);
  }
  const line = document.createElement('p');
  line.textContent = note;
  slot.appendChild(line);
  slot.hidden = false;
}

async function addressOf(wallet: WalletRecord) {
  const known = (wallet as WalletRecord & { publicKey?: { toString?: () => string } }).publicKey?.toString?.();
  if (known) return known;
  const current = wallet.accounts?.find(row => row.chains?.includes(CHAIN))?.address;
  if (current) return current;
  const connect = (wallet.features as { 'standard:connect'?: { connect?: () => Promise<{ accounts?: { address?: string }[] }> } } | undefined)?.['standard:connect']?.connect;
  if (typeof connect === 'function') {
    const result = await connect();
    const found = result?.accounts?.find(row => row.address)?.address;
    if (found) return found;
  }
  const provider = wallet as WalletRecord & { connect?: () => Promise<{ publicKey?: { toString?: () => string } }>; publicKey?: { toString?: () => string } };
  if (typeof provider.connect === 'function') {
    const result = await provider.connect();
    const key = result?.publicKey?.toString?.() || provider.publicKey?.toString?.();
    if (key) return key;
  }
  return '';
}

async function start(wallet: WalletRecord, link = '') {
  clearError();
  if (!canSign(wallet)) {
    showError("This wallet can't sign messages. Use X, or a different wallet.");
    return;
  }
  const address = await addressOf(wallet);
  if (!address) {
    showError("This wallet can't sign messages. Use X, or a different wallet.");
    return;
  }
  const purpose = link ? 'link' : 'signin';
  const issued = await post('/api/auth/wallet/challenge', { address, purpose, ...(link ? { link } : {}) });
  if (!issued.ok || !issued.data.message || !issued.data.input || !issued.data.nonce) {
    if (issued.data.error === 'wallet-has-purchases') showError('This wallet already has purchases. Sign in with this wallet, then tap Link X.');
    else showError(issued.data.error === 'rate' ? 'Too many sign-in attempts. Wait a minute and try again.' : 'Sign-in could not be completed. Try again.');
    return;
  }
  if (link) {
    const handle = String(issued.data.message || '').match(/X account @([A-Za-z0-9_]{1,15})/)?.[1] || '';
    if (!window.confirm('Link this wallet to @' + handle + '?')) return;
  }
  const signature = await signExact(wallet, address, issued.data.message, issued.data.input);
  if (!signature) {
    showError("This wallet can't sign messages. Use X, or a different wallet.");
    return;
  }
  const verified = await post('/api/auth/wallet/verify', {
    address, nonce: issued.data.nonce, signature, signedMessage: issued.data.message, purpose, ...(link ? { link } : {}),
  });
  if (!verified.ok) {
    if (issued.data.error === 'wallet-has-purchases' || verified.data.error === 'wallet-has-purchases') showError('This wallet already has purchases. Sign in with this wallet, then tap Link X.');
    else if (verified.data.error === 'wallet-purchases') showError("Both accounts have purchases, so they can't be merged automatically.");
    else showError(verified.data.error === 'expired' || verified.data.error === 'replay' ? 'That sign-in expired. Try again.' : 'Sign-in could not be completed. Try again.');
    return;
  }
  clearError();
  window.location.assign('/account');
}

export function WalletSignIn() {
  useEffect(() => {
    const run = (wallet: WalletRecord) => start(wallet).catch(error => {
      showError(cancelled(error) ? 'Sign-in was cancelled.' : 'Sign-in could not be completed. Try again.');
    });
    const linkToken = new URLSearchParams(window.location.search).get('link') || '';
    if (linkToken) history.replaceState(null, '', window.location.pathname + window.location.hash);
    const openLink = async () => {
      const started = linkToken ? { ok: true, data: { token: linkToken } } : await post('/api/account/link/start', {});
      const token = started.data.token || '';
      if (!started.ok || !/^[0-9a-f]{64}$/.test(token)) {
        showError('Sign-in could not be completed. Try again.');
        return;
      }
      const provider = phantomWallet();
      if (provider) {
        await start(provider, token);
        return;
      }
      const origin = window.location.origin;
      const page = origin + '/account?link=' + token;
      if (!isMobileClient(navigator, (query: string) => window.matchMedia(query))) {
        showError('Open this page in a wallet browser, or install Phantom.');
        return;
      }
      window.location.assign(phantomBrowseUrl(page, origin));
    };
    const onClick = (event: Event) => {
      const raw = event.target;
      const el = raw && typeof (raw as Element).closest === 'function' ? raw as Element : (raw as Node).parentElement;
      if (el?.closest?.('[data-link-confirm]')) {
        event.preventDefault();
        if (!/^[0-9a-f]{64}$/.test(linkToken)) return;
        const provider = phantomWallet();
        if (!provider) showError('Open this page in a wallet browser, or install Phantom.');
        else void start(provider, linkToken);
        return;
      }
      if (el?.closest?.('[data-wallet-link]')) {
        event.preventDefault();
        void openLink().catch(() => showError('Sign-in could not be completed. Try again.'));
        return;
      }
      void runWalletClick(event, {
        location: window.location,
        navigator,
        matchMedia: (query: string) => window.matchMedia(query),
        phantomProvider: phantomWallet,
        standardWallets: () => standardWallets().filter(wallet => wallet.name && canSign(wallet)),
      }).then(result => {
        if (!result) return;
        if (result.kind === 'provider') run(result.provider as WalletRecord);
        else if (result.kind === 'phantom') openPhantom(result as { href: string; target?: string; rel?: string });
        else if (result.kind === 'links') {
          const links = result as { wallets: { name: string; href: string }[]; note: string };
          showLinks(links.wallets, links.note);
        }
        else if (result.kind === 'providers') {
          const slot = document.querySelector('[data-wallet-picker]');
          if (!(slot instanceof HTMLElement)) return;
          slot.replaceChildren();
          for (const wallet of result.wallets as WalletRecord[]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn';
            button.textContent = wallet.name || 'Wallet';
            button.addEventListener('click', () => { run(wallet); });
            slot.appendChild(button);
          }
          slot.hidden = false;
        }
      }).catch(error => {
        showError(cancelled(error) ? 'Sign-in was cancelled.' : 'Sign-in could not be completed. Try again.');
      });
    };
    if (!phantomWallet()) {
      const label = noProviderPlan({
        mobile: isMobileClient(navigator, (query: string) => window.matchMedia(query)),
        pageUrl: signInPageUrl(window.location),
        origin: window.location.origin,
      }).phantom.label;
      document.querySelectorAll('[data-wallet-sign="phantom"]').forEach(button => {
        const text = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (text) text.textContent = label;
      });
    }
    document.addEventListener('click', onClick, true);
    bindWalletButtons(document, onClick);
    return () => { document.removeEventListener('click', onClick, true); };
  }, []);
  return null;
}
