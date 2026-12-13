'use client';

import { Copy, Globe } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RowFact } from './token-results-model';
import { publicProjectUrl, xProjectUrl, type TokenProjectLink } from '@/lib/proof/token-project-links.mjs';
import { TableSizeScope } from './table-size';
import s from './token-results.module.css';

export type TokenColumn = { key: string; label: string; detail?: string; align?: 'left' | 'right' };

export function TokenResultsTable({ label, order, columns, children, tableId = 'token-results' }: {
  label: string; order: string; columns: TokenColumn[]; children: ReactNode; tableId?: string;
}) {
  return <TableSizeScope tableId={tableId} className={s.frame} summary={order}>
    <div className={s.scroll} role="region" aria-label={`${label}. Scroll horizontally for all columns.`} tabIndex={0}>
      <table className={s.table}>
        <caption className={s.srOnly}>{label}. {order}. Each row is one token with its selected pool.</caption>
        <thead><tr>{columns.map(column => <th scope="col" key={column.key} className={column.key === 'score' ? s.scoreCell : column.key === 'token' ? s.identityCell : undefined} data-align={column.align || 'right'} title={column.detail}>{column.label}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  </TableSizeScope>;
}

export function TokenIdentity({ rank, icon, label, name, ticker, address, copyAddress, projectLinks }: {
  rank: number; icon: ReactNode; label: ReactNode; name: string; ticker?: string; address: string; copyAddress: (address: string) => Promise<void>;
  projectLinks?: TokenProjectLink[];
}) {
  return <div className={s.identity}>
    <span className={s.rank} aria-label={`Rank ${rank}`}>{rank}</span>
    {icon}
    <div className={s.identityText}>
      <div className={s.tokenName}>{label}{ticker===undefined&&<TokenProjectLinks name={name} links={projectLinks} compact/>}</div>
      {ticker!==undefined&&<div className={s.identityMeta}>{ticker&&<span className={s.ticker}>{ticker}</span>}<TokenProjectLinks name={name} links={projectLinks} compact/></div>}
      <button type="button" className={s.copy} title={address} aria-label={`Copy exact contract address for ${name}`} onClick={() => void copyAddress(address)}><span>{address.slice(0, 4)}…{address.slice(-4)}</span><Copy size={11} aria-hidden="true"/></button>
    </div>
  </div>;
}

/** Only token-associated provider links are shown; absent metadata leaves no filler. */
export function TokenProjectLinks({ name, links, compact = false }: {
  name: string; links?: TokenProjectLink[]; compact?: boolean;
}) {
  const seen = new Set<string>();
  const safeLinks = (Array.isArray(links) ? links : []).flatMap(link => {
    if (!link || (link.kind !== 'x' && link.kind !== 'website')) return [];
    const url = link.kind === 'x' ? xProjectUrl(link.url) : publicProjectUrl(link.url);
    if (!url || seen.has(url)) return [];
    seen.add(url);
    return [{ ...link, url }];
  });
  if (!safeLinks.length) return null;
  const visible = compact
    ? ['x', 'website'].flatMap(kind => { const link = safeLinks.find(item => item.kind === kind); return link ? [link] : []; })
    : safeLinks;
  const content = visible.map(link => {
    const label = link.kind === 'x' ? 'X' : 'Website';
    const source = link.source === 'DEX Screener' || link.source === 'GeckoTerminal' ? link.source : 'provider';
    const fetched = Number.isFinite(link.observedAt) && link.observedAt > 0
      ? new Date(link.observedAt * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : undefined;
    const provenance = `Reported in ${source} token metadata. Project association is unverified.${fetched ? ' Fetched ' + fetched + '.' : ''}`;
    return <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer"
      title={`${label}: ${link.url}. ${provenance}`} aria-label={`Open ${name} ${label}. ${provenance}`}>
      {link.kind === 'x' ? <span className={s.xMark} aria-hidden="true">𝕏</span> : <Globe size={13} aria-hidden="true"/>}
      {!compact && <span>{label}<small>{new URL(link.url).hostname} · {source}{fetched ? ' · ' + fetched : ''}</small></span>}
    </a>;
  });
  return compact ? <span className={s.socialLinks}>{content}</span>
    : <div className={s.projectLinks}><strong>Project links</strong><div>{content}</div><p>Reported in token metadata. Project association and original deployment provenance are unverified.</p></div>;
}

export function TokenFact({ fact, subline }: { fact: RowFact; subline?: string }) {
  if (!fact.value || fact.value === 'Unknown') return null;
  return <div className={s.fact} title={fact.detail} data-tone={fact.tone || 'muted'}>
    {fact.sourceUrl ? <a href={fact.sourceUrl} target="_blank" rel="noreferrer" aria-label={`${fact.value}. ${fact.detail}`}>{fact.value}</a> : <span aria-label={`${fact.value}. ${fact.detail}`}>{fact.value}</span>}
    {subline && <small>{subline}</small>}
  </div>;
}

export function TokenFlow({ buys, sells }: { buys: number | null | undefined; sells: number | null | undefined }) {
  if (buys == null || sells == null) return null;
  const total = buys + sells;
  return <div className={s.flow}>
    <span><b className={s.gain} aria-label={`${buys} buys`}>{buys.toLocaleString()}</b><em>/</em><b className={s.loss} aria-label={`${sells} sells`}>{sells.toLocaleString()}</b></span>
    {total > 0 ? <span className={s.flowBar} aria-hidden="true"><i style={{ width: `${100 * buys / total}%` }}/></span> : <small>No trades</small>}
  </div>;
}

export function TokenEvidenceNotes({ facts }: { facts: ReturnType<typeof import('./token-results-model').tokenRowFacts> }) {
  return <dl className={s.evidenceNotes}>{([
    ['Launchpad', facts.launchpad], ['KOL trading', facts.kols], ['Bundle evidence', facts.bundle], ['Bonded status', facts.bonded],
  ] as const).flatMap(([label, fact]) => fact.value === 'Unknown' ? [] : [<div key={label}><dt>{label}</dt><dd>{fact.detail}{fact.sourceUrl && <> <a href={fact.sourceUrl} target="_blank" rel="noreferrer">Source ↗</a></>}</dd></div>])}</dl>;
}
