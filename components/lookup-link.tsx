'use client';
import type { ReactNode } from 'react';
import { lookupHref } from '@/lib/proof/lookup-links.mjs';

export type LookupTarget = { kind: 'wallet' | 'token'; address: string };
export type OpenLookup = (target: LookupTarget) => void;

export default function LookupLink({ kind, address, children, onOpen, className = '', disabled = false }: LookupTarget & { children: ReactNode; onOpen?: OpenLookup; className?: string; disabled?: boolean }) {
  const target = { kind, address };
  const href = lookupHref(target);
  if (!href || disabled) return <span className={className}>{children}</span>;
  return <a className={'lookup-link ' + className} href={href} onClick={event => {
    event.stopPropagation();
    if (!onOpen || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(target);
  }}>{children}</a>;
}
