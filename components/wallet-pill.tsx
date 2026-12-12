'use client';

import { ChevronDown, Wallet } from 'lucide-react';

/** Connected account control: one line, icon and short address. The menu opens from the pill. */
export function ConnectedWalletPill({ address, icon = '', copied = false, busy = false, admin = false, chevron = false, onCopy, onDisconnect }: {
  address: string; icon?: string; copied?: boolean; busy?: boolean; admin?: boolean; chevron?: boolean;
  onCopy?: () => void; onDisconnect?: () => void;
}) {
  const short = address ? address.slice(0, 4) + '...' + address.slice(-4) : 'Signed in';
  return <details className="wallet-pill">
    <summary className="research-account pot-wallet-summary wallet-slot" title={address} aria-label={'Wallet ' + short}>
      <span className="wallet-slot-mark">{icon ? <img src={icon} alt="" width={18} height={18} /> : <Wallet size={18} aria-hidden="true" />}</span>
      <span>{short}</span>
      {chevron ? <ChevronDown size={14} aria-hidden="true" /> : null}
    </summary>
    <div className="wallet-pill-menu" role="menu">
      <a role="menuitem" href="/wallet">Wallet health</a>
      <button type="button" role="menuitem" onClick={onCopy}>{copied ? 'Copied' : 'Copy address'}</button>
      <button type="button" role="menuitem" onClick={onDisconnect} disabled={busy}>Disconnect</button>
      {admin ? <a role="menuitem" href="/admin">Admin</a> : null}
    </div>
  </details>;
}
