'use client';

import { useState } from 'react';
import { Icon } from './ui/pot';

/** Full mint, wrapped, with a copy control so a narrow receipt does not scroll sideways. */
export default function ReceiptMint({ mint }: { mint: string }) {
  const [copied, setCopied] = useState(false);
  return <p className="pot-mint pot-mono">
    <span title={mint}>{mint}</span>
    <button type="button" aria-label="Copy mint address" onClick={() => {
      void navigator.clipboard.writeText(mint).then(() => setCopied(true)).catch(() => setCopied(false));
    }}>{copied ? 'Copied' : <Icon name="copy" />}</button>
  </p>;
}
