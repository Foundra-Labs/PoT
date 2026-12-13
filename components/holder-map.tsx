import { ApiCaption } from '@/lib/proof/api-sources.mjs';
import { meter } from '@/lib/proof/feed-chart.mjs';
import { cropPacked, packCircles } from '@/lib/proof/holder-map.mjs';
import styles from './mint-quick-check.module.css';

type Row = { address: string; owner: string; percent: number; type: string; display: string | null; href: string };
type Link = { from: string; to: string; href: string; label: string };

export default function HolderMap({ rows, links, linksChecked, linksSampled, rawTop10, excludedTop10, api, labelsOn = false, provider = '', asOf = '' }: {
  rows: Row[]; links: Link[]; linksChecked: number; linksSampled: number;
  rawTop10: number; excludedTop10: number; api: string | null;
  labelsOn?: boolean; provider?: string; asOf?: string;
}) {
  const layout = packCircles(rows);
  const frame = cropPacked(layout.placed);
  const tone: Record<string, string> = {
    W: 'var(--pot-type-wallet)',
    P: 'var(--pot-type-program)',
    E: 'var(--pot-type-exchange)',
    '?': 'var(--pot-type-unknown)',
  };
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
  return <section className={styles.holderMap} aria-label="Holder map">
    <h3>Top holders</h3>
    {gauge(raw, 'Top 10, all accounts')}
    {gauge(excluded, 'Excluding program accounts and vaults')}
    {linksChecked > 0 || linksSampled > 0 ? <p>{linksChecked} of {linksSampled} links checked.</p> : null}
    <p className={styles.legend}><i data-letter="W" /> W wallet <i data-letter="P" /> P program account <i data-letter="E" /> E exchange <i data-letter="?" /> ? not classified</p>
    <p>Program accounts include pools, vaults, lockers and escrows.</p>
    <svg className={styles.holderPlot} viewBox={frame.x + ' ' + frame.y + ' ' + frame.width + ' ' + frame.height} aria-label="Holder circles sized by share of supply">
      {layout.placed.map(bubble => {
        const color = tone[bubble.letter] || tone['?'];
        return <a key={bubble.address} href={bubble.href} target="_blank" rel="noopener noreferrer">
        <title>{(bubble.display || bubble.letter) + ' ' + bubble.percent.toFixed(2) + '%'}</title>
        <circle cx={bubble.cx} cy={bubble.cy} r={bubble.r} fill={color} fillOpacity="0.14" stroke={color} strokeWidth="2" strokeDasharray={bubble.letter === '?' ? '4 3' : undefined} />
        <text x={bubble.cx} y={bubble.cy} textAnchor="middle" dominantBaseline="central" fill="var(--pot-text)" fontSize="14" fontWeight="700">{bubble.letter}</text>
        {bubble.r >= 22 ? <text x={bubble.cx} y={bubble.cy + 14} textAnchor="middle" fill="var(--pot-text)" fontSize="11" fontWeight="600" fontFamily="var(--pot-font-mono)">{bubble.percent.toFixed(1)}%</text> : null}
      </a>;
      })}
      {links.map(link => {
        const from = layout.placed.find(row => row.owner === link.from);
        const to = layout.placed.find(row => row.owner === link.to);
        if (!from || !to) return null;
        return <a key={link.href} href={link.href} target="_blank" rel="noopener noreferrer"><line x1={from.cx} y1={from.cy} x2={to.cx} y2={to.cy} stroke="currentColor" strokeWidth="1" /></a>;
      })}
    </svg>
    <table className={styles.holderTable}>
      <caption className="pot-sr">Top holders</caption>
      <thead><tr><th>Share</th><th>Label</th><th>Account</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.address}>
        <td>{row.percent.toFixed(2)}%{shareCaption()}</td>
        <td>{row.display || 'No verified label'}</td>
        <td><a href={row.href} target="_blank" rel="noopener noreferrer">{row.owner.slice(0, 4)}…{row.owner.slice(-4)}</a></td>
      </tr>)}</tbody>
    </table>
    {links.map(link => <p key={link.href}><a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a> {byOwner.get(link.from)?.owner.slice(0, 4)} to {byOwner.get(link.to)?.owner.slice(0, 4)}</p>)}
    {api ? <small data-api-label={api}>{api}</small> : null}
  </section>;
}
