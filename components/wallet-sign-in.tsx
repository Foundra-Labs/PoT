'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getWallets } from '@wallet-standard/app';
import { isMobileClient, PHANTOM_DOWNLOAD, signInBrowserLinks } from '@/lib/proof/wallet-open.mjs';
import { ensureMobileWallet } from '@/lib/proof/wallet-connect.mjs';
import { advanceWalletSessionRevision, notifyWalletSession, serializeWalletMutation } from '@/lib/proof/wallet-session-client.mjs';
import { OPEN_WALLET_PICKER, WalletPicker } from './wallet-picker';
import { useWalletAttempt, WalletNotice } from './use-wallet-attempt';
import styles from './wallet-picker.module.css';

const SIGN_IN = 'solana:signIn';
const SIGN_MESSAGE = 'solana:signMessage';
const CHAIN = 'solana:mainnet';
const changed = 'Your wallet changed. Select the account and try again.';
const unsupported = "This wallet can't sign messages. Use X, or a different wallet.";

type Account = { address: string; chains: string[]; features: string[] };
type Input = Record<string, unknown>;
type Signed = { account?: Account; signature: Uint8Array; signedMessage?: Uint8Array | string };
type WalletRecord = {
  name?: string;
  icon?: string;
  chains?: string[];
  accounts?: Account[];
  features?: {
    'standard:connect'?: { connect: () => Promise<{ accounts: Account[] }> };
    'solana:signIn'?: { signIn: (input: Input) => Promise<readonly Signed[]> };
    'solana:signMessage'?: { signMessage: (input: { account: Account; message: Uint8Array }) => Promise<readonly Signed[]> };
  };
  publicKey?: { toString: () => string };
  isPhantom?: boolean;
  connect?: () => Promise<{ publicKey?: { toString: () => string } }>;
  signIn?: (input: Input) => Promise<Signed>;
  signMessage?: (message: Uint8Array, encoding?: string) => Promise<Signed | Uint8Array>;
};
type Choice = { id: string; name: string; icon?: string; provider: WalletRecord };
type Menu = { wallets: Choice[]; links: { name: string; href: string }[]; link: string; linking: boolean };
type Proof = { wallet: Choice; address: string; nonce: string; message: string; input: Input; link: string; handle: string; purpose: 'link' | 'signin' };

async function sessionNeedsLink() {
  try {
    const response = await fetch('/api/account/me', { cache: 'no-store', credentials: 'same-origin' });
    const data = await response.json().catch(() => null) as { signedIn?: boolean; account?: { id?: string } } | null;
    return Boolean(response.ok && data?.signedIn && data.account?.id);
  } catch { return false; }
}

async function post(path: string, body: Input, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(15000);
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin', signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as {
    ok?: boolean; error?: string; message?: string; input?: Input; nonce?: string; token?: string; address?: string;
  };
  if (!response.ok) {
    if (data.error === 'link_required') throw new WalletNotice(data.message || 'Confirm linking this wallet to the signed-in account before it can be added.');
    if (data.error === 'key') throw new WalletNotice('Sign-in could not be completed. Try again.');
    if (data.error === 'wallet-has-purchases') throw new WalletNotice('This wallet already has purchases. Sign in with this wallet, then tap Link X.');
    if (data.error === 'wallet-purchases') throw new WalletNotice("Both accounts have purchases, so they can't be merged automatically.");
    if (data.error === 'rate') throw new WalletNotice('Too many sign-in attempts. Wait a minute and try again.');
    if (data.error === 'expired' || data.error === 'replay') throw new WalletNotice('That sign-in expired. Close the dialog and try again.');
    throw new WalletNotice('Sign-in could not be completed. Try again.');
  }
  return data;
}

function discoverWallets(preferPhantom: boolean) {
  const wallets = (getWallets().get() as unknown as WalletRecord[]).filter(wallet =>
    wallet.name && wallet.chains?.includes(CHAIN) &&
    (wallet.features?.[SIGN_IN]?.signIn || wallet.features?.[SIGN_MESSAGE]?.signMessage));
  const browser = window as Window & { phantom?: { solana?: WalletRecord }; solana?: WalletRecord };
  const injected = browser.phantom?.solana || (browser.solana?.isPhantom ? browser.solana : null);
  // Preserve sign-in for older Phantom browsers. Checkout and public-key
  // connections use only Wallet Standard, never the injected object.
  if (!wallets.length && injected && (injected.signIn || injected.signMessage)) wallets.push(injected);
  const choices = wallets.map((provider, index) => ({
    provider, icon: provider.icon, id: String(index), name: provider === injected ? 'Phantom' : provider.name!,
  }));
  if (preferPhantom) choices.sort((a, b) => Number(b.name === 'Phantom') - Number(a.name === 'Phantom'));
  return choices;
}

const mainnet = (account: Account) => account.chains.includes(CHAIN);

async function addressOf(wallet: WalletRecord) {
  const connect = wallet.features?.['standard:connect'];
  if (connect) {
    const { accounts } = await connect.connect();
    return accounts.find(mainnet)?.address;
  }
  const result = await wallet.connect?.();
  return result?.publicKey?.toString() || wallet.publicKey?.toString() || wallet.accounts?.find(mainnet)?.address;
}

function checkAccount(wallet: WalletRecord, address: string) {
  const account = wallet.accounts?.find(row => mainnet(row) && row.address === address);
  if (wallet.accounts ? !account : wallet.publicKey?.toString() !== address) throw new WalletNotice(changed);
  return account;
}

// One prompt per attempt. Only use plain message signing if SIWS isn't supported.
// A rejected or mismatched SIWS response must never trigger a second prompt.
async function signExact(proof: Proof) {
  const { wallet: { provider }, address, message, input } = proof;
  const account = checkAccount(provider, address);
  const encoded = new TextEncoder().encode(message);
  const signIn = provider.features?.[SIGN_IN];
  const signMessage = provider.features?.[SIGN_MESSAGE];
  let result: Signed | undefined;
  if (signIn?.signIn) [result] = await signIn.signIn(input);
  else if (provider.signIn) result = await provider.signIn(input);
  else if (signMessage?.signMessage && account) [result] = await signMessage.signMessage({ account, message: encoded });
  else if (provider.signMessage) {
    const signed = await provider.signMessage(encoded, 'utf8');
    result = signed instanceof Uint8Array ? { signature: signed } : signed;
  } else throw new WalletNotice(unsupported);

  const bytes = result?.signedMessage;
  const matches = typeof bytes === 'string' ? bytes === message
    : bytes ? bytes.length === encoded.length && bytes.every((byte, i) => byte === encoded[i])
    : !signIn && !provider.signIn;
  if (result?.account && result.account.address !== address) throw new WalletNotice(changed);
  if (!matches || result?.signature?.length !== 64) {
    throw new WalletNotice('The wallet did not sign the requested message. Choose a wallet and try again.');
  }
  return Array.from(result.signature);
}

export function WalletSignIn() {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [review, setReview] = useState<Proof | null>(null);
  const { progress, error, locked, run, cancel } = useWalletAttempt();
  const token = useRef('');

  const show = useCallback((intent: 'signin' | 'link' | 'link-x' | 'confirm' = 'signin', preferPhantom = false) => {
    const linking = intent !== 'signin';
    void run('Looking for Solana wallets…', async (_, signal) => {
      setReview(null);
      setMenu({ wallets: [], links: [], link: '', linking });
      await ensureMobileWallet(window);
      signal.throwIfAborted();
      const wallets = discoverWallets(preferPhantom);
      const mobile = isMobileClient(navigator, (query: string) => window.matchMedia(query));
      // In this browser the session binds the challenge. Only an X account
      // moving to a different browser needs a one-time handoff token.
      const browserLinks = (link = '') => signInBrowserLinks({ location: window.location, mobile, wallets, link });
      let link = intent === 'confirm' ? token.current : '';
      const handoff = intent === 'link-x' && browserLinks().length > 0;
      if (handoff) link = (await post('/api/account/link/start', {}, signal)).token || '';
      signal.throwIfAborted();
      if ((handoff || intent === 'confirm') && !/^[0-9a-f]{64}$/.test(link)) {
        throw new WalletNotice('Start the link again from your X account.');
      }
      const links = linking && !link ? [] : browserLinks(link);
      setMenu({ wallets, links, link, linking });
    });
  }, [run]);

  useEffect(() => {
    const link = new URLSearchParams(window.location.search).get('link');
    if (link) {
      token.current = link;
      history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
    const onClick = (event: Event) => {
      if (event.defaultPrevented) return;
      const button = event.target instanceof Element && event.target.closest('[data-wallet-sign],[data-wallet-link],[data-link-confirm]');
      if (!button) return;
      event.preventDefault();
      const accountToggle = button.closest('[data-acct]')?.querySelector<HTMLButtonElement>('[data-acct-btn]');
      if (accountToggle?.getAttribute('aria-expanded') === 'true') {
        accountToggle.click();
        accountToggle.focus();
      }
      const intent = button.hasAttribute('data-wallet-sign') ? 'signin' : button.hasAttribute('data-link-confirm')
        ? 'confirm' : button.hasAttribute('data-x-handoff') ? 'link-x' : 'link';
      show(intent, button.getAttribute('data-wallet-sign') === 'phantom');
    };
    const onRequest = (event: Event) => {
      if ((event as CustomEvent).detail?.intent === 'signin' || window.location.pathname === '/account') show();
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener(OPEN_WALLET_PICKER, onRequest);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener(OPEN_WALLET_PICKER, onRequest);
    };
  }, [show]);

  function choose(wallet: Choice, selected?: Proof) {
    void run('Confirm the connection in ' + wallet.name + '.', async (report, signal) => {
      const link = menu?.link || '';
      let proof = selected;
      if (!proof) {
        const address = await addressOf(wallet.provider);
        report('Preparing your sign-in message…');
        if (!address) throw new WalletNotice(unsupported);
        checkAccount(wallet.provider, address);
        let purpose: 'link' | 'signin' = menu?.linking ? 'link' : 'signin';
        if (purpose === 'signin' && await sessionNeedsLink()) purpose = 'link';
        const issued = await post('/api/auth/wallet/challenge', { address, purpose, ...(link ? { link } : {}) }, signal);
        signal.throwIfAborted();
        const { nonce, message, input } = issued;
        if (!nonce || !message || !input || input.address !== address || input.nonce !== nonce ||
          input.domain !== window.location.host || input.uri !== window.location.origin || input.chainId !== 'mainnet') {
          throw new WalletNotice('Could not confirm the message for this site and wallet. Try again.');
        }
        const handle = message.match(/X account @([A-Za-z0-9_]{1,15})/)?.[1] || '';
        proof = { wallet, address, nonce, message, input, link, handle, purpose };
        if (purpose === 'link') {
          if (link && !handle) throw new WalletNotice('Could not verify your X account. Start the link again.');
          setReview(proof);
          return;
        }
      }
      const { address, nonce, message, purpose } = proof;
      report('Review the message in ' + wallet.name + '. No funds will move.');
      const signature = await signExact(proof);
      report('Preparing to verify your signature…');
      await serializeWalletMutation(async () => {
        report('Verifying your signature…', true);
        checkAccount(wallet.provider, address);
        const verified = await post('/api/auth/wallet/verify', {
          address, nonce, signature, signedMessage: message, purpose, ...(proof.link ? { link: proof.link } : {}),
        });
        try {
          if (!verified.ok || verified.address !== address) throw new WalletNotice(changed);
          checkAccount(wallet.provider, address);
        } catch {
          await post('/api/auth/logout', {});
          notifyWalletSession('logout', '', advanceWalletSessionRevision());
          throw new WalletNotice(changed);
        }
        notifyWalletSession('verify', '', advanceWalletSessionRevision());
      });
      if (window.location.pathname === '/pricing') window.location.reload();
      else window.location.assign('/account');
    });
  }

  const empty = !menu?.wallets.length && !menu?.links.length;
  const description = review
    ? (review.handle
      ? 'Link ' + review.address + ' to @' + review.handle + '? Continue only if you started this from that X account.'
      : 'Link ' + review.address + ' to the signed-in account? Continue only if you started this.')
    : menu?.linking ? 'Choose a wallet to link to your account. You’ll review the account before signing.'
    : 'Sign one message to verify your address. This costs nothing and does not authorize spending.';
  return <WalletPicker open={!!menu} title={menu?.linking ? 'Link wallet' : 'Sign in with a wallet'} labelId="wallet-sign-in-title"
    description={description} wallets={review ? [] : menu?.wallets || []} deepLinks={review ? [] : menu?.links || []}
    message={progress || (empty ? 'No Solana wallet was found. Install a wallet, then reload this page.' : '')}
    error={error} busy={!!progress} locked={locked} installHref={empty && !progress && !error ? PHANTOM_DOWNLOAD : ''}
    onClose={() => { if (cancel()) { setMenu(null); setReview(null); } }} onChoose={wallet => choose(wallet)}>
    {review && <button type="button" disabled={!!progress} className={styles.option} onClick={() => choose(review.wallet, review)}>
      {review.handle ? 'Sign to link @' + review.handle : 'Sign to link this wallet'}
    </button>}
  </WalletPicker>;
}
