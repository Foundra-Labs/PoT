import { type ReactNode } from 'react';
import { ApiCaption } from '@/lib/proof/api-sources.mjs';
import { meter } from '@/lib/proof/feed-chart.mjs';
import { holderRingGeometry } from '@/lib/proof/holder-donut.mjs';
import styles from './mint-quick-check.module.css';

type Row = { address: string; owner: string; percent: number; type: string; display: string | null; href: string };
type Link = { from: string; to: string; href: string; label: string };

const LEGEND = [
  ['W', 'wallet', 'var(--pot-type-wallet)'],
  ['P', 'program account', 'var(--pot-type-program)'],
  ['E', 'exchange', 'var(--pot-type-exchange)'],
  ['?', 'not classified', 'var(--pot-type-unknown)'],
] as const;

export default function HolderMap({ rows, links, linksChecked, linksSampled, rawTop10, excludedTop10, api, labelsOn = false, provider = '', asOf = '', aside = null }: {
  rows: Row[]; links: Link[]; linksChecked: number; linksSampled: number;
  rawTop10: number; excludedTop10: number; api: string | null;
  labelsOn?: boolean; provider?: string; asOf?: string; aside?: ReactNode;
}) {
  const byOwner = new Map(rows.map(row => [row.owner, row]));
  const raw = meter(rawTop10);
  const excluded = meter(excludedTop10);
  const shareCaption = () => <ApiCaption on={labelsOn} figureKey="topHolders" provider={provider} asOf={asOf} />;
  const gauge = (row: ReturnType<typeof meter>, label: string) => row ? <div>
    <span>{label} {row.value.toFixed(2)}%</span>
    {shareCaption()}
    <svg className={styles.meter} viewBox={'0 0 ' + row.width + ' ' + row.height} role="img" aria-label={label + ' ' + row.value.toFixed(2) + ' percent'}>
      <rect x={row.x} y={row.y} width={row.track} height={row.h} rx="3" className={styles.meterTrack} />
      <rect x={row.x} y={row.y} width={row.fill} height={row.h} rx="3" className={styles.meterFill} />
      <line x1={row.caution} x2={row.caution} y1={row.y - 2} y2={row.y + row.h + 2} className={styles.meterMark} />
      <line x1={row.risk} x2={row.risk} y1={row.y - 2} y2={row.y + row.h + 2} className={styles.meterMark} />
    </svg>
  </div> : null;
  const buckets = [
    { label: 'Top 1', value: rows[0]?.percent || 0, color: 'var(--pot-risk)' },
    { label: 'Top 2–5', value: rows.slice(1, 5).reduce((sum, row) => sum + row.percent, 0), color: 'var(--pot-watch)' },
    { label: 'Top 6–10', value: rows.slice(5, 10).reduce((sum, row) => sum + row.percent, 0), color: 'var(--pot-safe)' },
  ];
  const named = buckets.reduce((sum, part) => sum + part.value, 0);
  const parts = [...buckets, { label: 'Everyone else', value: Math.max(0, Math.round((100 - named) * 100) / 100), color: 'var(--pot-surface-3)' }].filter(part => part.value > 0);
  const rings = holderRingGeometry(parts);
  return <div className="pot-cols pot-cols--7-5" data-holders="split">
    <section className={styles.holderMap + ' pot-card'} aria-label="Top holders">
    <h2 className="pot-card__title">Top holders</h2>
    {linksChecked > 0 || linksSampled > 0 ? <p>{linksChecked} of {linksSampled} links checked.</p> : null}
    <table className={styles.holderTable + ' pot-holder-table'}>
      <caption className="pot-sr">Top holders</caption>
      <thead><tr><th>Share</th><th>Label</th><th>Account</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.address}>
        <td className="pot-holder-share"><span className="num">{row.percent.toFixed(2)}%</span>{shareCaption()}</td>
        <td className="pot-holder-label">{row.display || 'No verified label'}</td>
        <td className="pot-holder-account"><a href={row.href} target="_blank" rel="noopener noreferrer">{row.owner.slice(0, 4)}…{row.owner.slice(-4)}</a></td>
      </tr>)}</tbody>
    </table>
    {links.map(link => <p key={link.href}><a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a> {byOwner.get(link.from)?.owner.slice(0, 4)} to {byOwner.get(link.to)?.owner.slice(0, 4)}</p>)}
    {api ? <small data-api-label={api}>{api}</small> : null}
    </section>
    <div className="pot-stack">
    <section className="pot-card pot-holdviz" aria-label="Holder share">
    {gauge(raw, 'Top 10, all accounts')}
    {gauge(excluded, 'Excluding program accounts and vaults')}
    <p className={styles.legend + ' pot-holdlegend'}>
      {LEGEND.map(([letter, word, color], index) => <span key={letter}>
        {index ? <span className="pot-holdlegend__sep" aria-hidden="true">·</span> : null}
        <span className="pot-holdlegend__item"><i data-letter={letter} style={{ background: color }} /><code>{letter}</code> {word}</span>
      </span>)}
    </p>
    <svg className="pot-holdviz__donut" viewBox="0 0 120 120" role="img" aria-label="Holder share donut">
      <g transform="rotate(-90 60 60)">
        {parts.map((part, index) => {
          const ring = rings[index];
          return <circle key={part.label} cx="60" cy="60" r="42" fill="none" stroke={part.color} strokeWidth="16" strokeLinecap="butt" strokeDasharray={ring.dasharray[0] + ' ' + ring.dasharray[1]} strokeDashoffset={ring.dashoffset} data-large-arc={ring.largeArcFlag}><title>{part.label + ' ' + part.value.toFixed(2) + '%'}</title></circle>;
        })}
      </g>
      <text x="60" y="64" textAnchor="middle" fill="var(--pot-text)" fontSize="11" fontWeight="700">Share</text>
    </svg>
    <div className="pot-holdviz__bar" role="img" aria-label="Holder share bar">
      {parts.map(part => <i key={part.label} style={{ flex: Math.max(part.value, 0.01), background: part.color }} title={part.label + ' ' + part.value.toFixed(2) + '%'} />)}
    </div>
    <p className="pot-cell__note">{parts.map(part => part.label + ' ' + part.value.toFixed(1) + '%').join(' · ')}</p>
    <p>Program accounts include pools, vaults, lockers and escrows.</p>
    </section>
    {aside}
    </div>
  </div>;
}
