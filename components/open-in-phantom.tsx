'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { walletBrowseLinks } from '@/lib/proof/phantom-browse.mjs';

type View = 'account' | 'explorer' | 'portfolio' | 'credits' | 'terminal';

export default function OpenInPhantom({ view, primary = false, plan = '' }: { view: View; primary?: boolean; plan?: 'single' | 'monthly' | '' }) {
  const [framed, setFramed] = useState(false);
  const [location, setLocation] = useState<{ search: string; origin: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    setFramed(window.self !== window.top);
    setLocation({ search: window.location.search, origin: window.location.origin });
  }, [view]);
  // Do not render a production fallback on staging before hydration.
  if (!location) return null;
  const links = walletBrowseLinks(view, location.search, location.origin, plan);
  async function copy() {
    try {
      await navigator.clipboard.writeText(links[0].address);
      setCopyStatus('Link copied. Paste it into your wallet’s browser.');
    } catch {
      setCopyStatus('Press and hold the address below to copy it.');
    }
  }
  return <div className="phantom-handoff">
    {links.map(link => <a key={link.name} className={primary && link.name === 'Phantom' ? 'primary-button' : 'outline-button'} href={link.href}
      target={framed ? '_blank' : '_self'} rel="external noopener noreferrer">Open in {link.name}<ArrowUpRight size={14}/></a>)}
    <details><summary>The wallet didn’t open?</summary>
      <p>Copy this address and paste it into your wallet’s browser.</p>
      <input aria-label="Proof of Touch address" value={links[0].address} readOnly onFocus={e => e.currentTarget.select()}/>
      <button type="button" className="outline-button" onClick={copy}>Copy site address</button>
      {copyStatus && <p role="status">{copyStatus}</p>}
    </details>
  </div>;
}
