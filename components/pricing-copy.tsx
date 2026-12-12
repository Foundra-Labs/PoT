'use client';

import { useEffect } from 'react';

/** Copies the USDC mint or receiving address from a button. The address text stays visible beside it. */
export function PricingCopy() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const button = (event.target as Element | null)?.closest?.('button[data-copy]');
      if (!(button instanceof HTMLButtonElement)) return;
      const value = button.getAttribute('data-copy') || '';
      if (!value) return;
      void navigator.clipboard?.writeText(value).then(() => { button.textContent = 'Copied'; }).catch(() => { button.textContent = 'Copy failed'; });
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  return null;
}
