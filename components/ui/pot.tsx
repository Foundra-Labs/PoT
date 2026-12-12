import type { CSSProperties, ReactNode } from 'react';

export type Tone = 'safe' | 'watch' | 'risk' | 'idle';

const ICONS = {
  safe: <><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>,
  watch: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>,
  risk: <><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6" /><path d="m9 9 6 6" /></>,
  idle: <><circle cx="12" cy="12" r="10" /><path d="M8 12h8" /></>,
  info: <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></>,
  external: <><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></>,
  copy: <><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>,
  shield: <><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /></>,
  chevron: <><path d="m6 9 6 6 6-6" /></>,
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name }: { name: IconName }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">{ICONS[name]}</svg>;
}

/** Status is icon + word + colour. `label` is required so a pill cannot be colour alone. */
export function Pill({ tone, label, large = false, icon = tone === 'idle' && label === 'Info' ? 'info' : tone }: {
  tone: Tone; label: string; large?: boolean; icon?: IconName;
}) {
  if (!label || !label.trim()) throw new Error('A pill needs a word.');
  return <span className={large ? 'pot-pill pot-pill--lg' : 'pot-pill'} data-tone={tone}>
    <Icon name={icon} />
    {label}
  </span>;
}

export function Card({ tone, raised = false, children, className = '' }: {
  tone?: Tone; raised?: boolean; children: ReactNode; className?: string;
}) {
  return <section className={'pot-card' + (raised ? ' pot-card--raised' : '') + (className ? ' ' + className : '')} data-tone={tone}>
    {children}
  </section>;
}

export function CardHead({ title, icon, aside }: { title: string; icon?: IconName; aside?: ReactNode }) {
  return <div className="pot-card__head">
    <h2 className="pot-card__title">{icon ? <Icon name={icon} /> : null}{title}</h2>
    {aside}
  </div>;
}

export function Credit({ children }: { children: ReactNode }) {
  return <span className="pot-credit">{children}</span>;
}

/** Twelve launch slots. The first three are amber; the origin label is the word Launch. */
export function BarStrip({ counts }: { counts: number[] }) {
  const max = Math.max(1, ...counts);
  const label = counts.map((count, index) => 'Slot ' + index + ', ' + count + (index < 3 ? ', launch' : '')).join('. ');
  return <div>
    <div className="pot-barstrip" role="img" aria-label={label}>
      {counts.map((count, index) => <i key={index} data-early={index < 3 ? 'true' : undefined} style={{ height: Math.max(4, Math.round((count / max) * 80)) }} />)}
    </div>
    <div className="pot-barstrip__key"><span>Launch</span><span>Slot {Math.max(0, counts.length - 1)}</span></div>
  </div>;
}

export function RiskBar({ counts }: { counts: { risk: number; watch: number; safe: number; idle: number } }) {
  const items = [
    ['risk', 'Concern', counts.risk],
    ['watch', 'Watch', counts.watch],
    ['safe', 'Clean', counts.safe],
    ['idle', 'Not checked', counts.idle],
  ] as const;
  const label = items.map(([, word, count]) => count + ' ' + word).join(', ');
  return <div className="pot-riskbar" role="img" aria-label={label}>
    <div className="pot-riskbar__track">
      {items.filter(([, , count]) => count > 0).map(([tone, , count]) => (
        <i key={tone} className="pot-riskbar__seg pot-grow-x" data-tone={tone} style={{ '--n': count } as CSSProperties} />
      ))}
    </div>
    <div className="pot-riskbar__legend">
      {items.map(([tone, word, count]) => (
        <div key={tone} className="pot-riskcount" data-tone={tone}>
          <b><Icon name={tone} />{count}</b>
          <span>{word}</span>
        </div>
      ))}
    </div>
  </div>;
}

/** Semicircle. The arc position uses the share; the colour is the reading tone. */
export function Gauge({ percent, tone, caption }: { percent: number; tone: Tone; caption: string }) {
  const value = Math.max(0, Math.min(100, percent));
  const length = Math.PI * 80;
  const drawn = (value / 100) * length;
  const angle = Math.PI - (value / 100) * Math.PI;
  const knobX = (100 + 80 * Math.cos(angle)).toFixed(2);
  const knobY = (100 - 80 * Math.sin(angle)).toFixed(2);
  return <div className="pot-gauge" data-tone={tone} role="img" aria-label={caption}>
    <svg viewBox="0 0 200 118">
      <path d="M20 100 A80 80 0 0 1 180 100" stroke="rgba(236,244,238,.07)" strokeWidth="14" fill="none" strokeLinecap="round" />
      <path d="M20 100 A80 80 0 0 1 43 44" stroke="var(--pot-safe)" strokeOpacity="0.22" strokeWidth="14" fill="none" />
      <path d="M43 44 A80 80 0 0 1 100 20" stroke="var(--pot-watch)" strokeOpacity="0.22" strokeWidth="14" fill="none" />
      <path d="M100 20 A80 80 0 0 1 180 100" stroke="var(--pot-risk)" strokeOpacity="0.22" strokeWidth="14" fill="none" />
      <path d="M20 100 A80 80 0 0 1 180 100" stroke="var(--tone)" strokeWidth="14" fill="none" strokeLinecap="round" strokeDasharray={drawn.toFixed(2) + ' ' + length.toFixed(2)} />
      <circle cx={knobX} cy={knobY} r="7" fill="var(--pot-bg)" stroke="var(--tone)" strokeWidth="3" />
    </svg>
    <div className="pot-gauge__read"><b>{Math.round(value)}%</b><span>Top 10</span></div>
  </div>;
}
