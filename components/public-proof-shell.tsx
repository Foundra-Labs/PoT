import type { ReactNode } from 'react';
import { loadPublicViewer } from '@/lib/proof/public-session.mjs';
import { accountMenuHtml } from '@/lib/proof/account-page.mjs';
import { loadAccountMe } from '@/lib/proof/account-request';
import { AccountBehavior } from './account-behavior';
import { PublicWalletPickerHost } from './wallet-picker';
import { WalletSignIn } from './wallet-sign-in';
import type { PublicViewer } from './public-session-header';
import '@/app/account/account.css';

/** Public scanner chrome. The mark file is the approved logo, scaled here and never redrawn. */
export default async function PublicProofShell({ badge, children, viewer, currentPath }: { badge: string; children: ReactNode; viewer?: PublicViewer | null; currentPath?: string }) {
  const signed = viewer === undefined ? await loadPublicViewer() : viewer;
  const me = signed ? await loadAccountMe() : { signedIn: false as const };
  const menu = accountMenuHtml(me.signedIn ? me : { signedIn: false }, { current: currentPath === '/account' });
  return <div className="pot-app">
    <header className="pot-topbar">
      <div className="pot-container">
        <a className="pot-brand" href="/" aria-label="Proof of Touch home">
          <img src="/proof-mark.png" alt="" width={30} height={30} />
          <span>Proof of Touch</span>
        </a>
        <nav className="pot-nav" aria-label="Primary">
          <a className="link" href="/">Token check</a>
          <a className="link" href="/wallet">Wallet health</a>
          <a className="link" href="/methodology">How it works</a>
          <a className="link" href="/scanner" aria-current={currentPath === '/scanner' ? 'page' : undefined}>Scanner</a>
          <a className="link" href="/pricing" aria-current={currentPath === '/pricing' ? 'page' : undefined}>Pricing</a>
          <div dangerouslySetInnerHTML={{ __html: menu }} />
        </nav>
      </div>
    </header>
    <AccountBehavior />
    <WalletSignIn />
    <PublicWalletPickerHost />
    <main className="pot-container">
      <div className="pot-page">
        {badge ? <p className="pot-sr">{badge}</p> : null}
        {children}
      </div>
    </main>
    <footer className="pot-foot pot-container">
      <div className="pot-brand"><img src="/proof-mark.png" alt="" width={22} height={22} /><b>Proof of Touch</b></div>
      <a className="pot-foot-method" href="/methodology">How it works</a>
      <nav className="pot-foot-links" aria-label="Legal">
        <a className="pot-link" href="/terms">Terms</a>
        <a className="pot-link" href="/privacy">Privacy</a>
      </nav>
      <a className="pot-link" href="/support">Support</a>
      <span className="pot-credit"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">Data by CoinGecko API</a> · Chain facts: Solana RPC</span>
      <span className="pot-cell__note">Not investment advice. A reading shows what was checked, and what was not.</span>
    </footer>
  </div>;
}
