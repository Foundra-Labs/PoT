'use client';
import { Wallet } from 'lucide-react';

function XLogo() {
  return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.727-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
  </svg>;
}

export function SignInChoices({ xSignIn, busy, onWallet }: { xSignIn: boolean; busy: boolean; onWallet: () => void }) {
  return <div className="sign-in-choices" data-x-sign-in={xSignIn ? 'available' : 'off'}>
    <button className="primary-button" type="button" onClick={onWallet} disabled={busy}><Wallet size={16} aria-hidden="true"/>Connect wallet</button>
    {xSignIn ? <a className="primary-button" href="/api/auth/x"><XLogo />Sign in with X</a> : null}
  </div>;
}
