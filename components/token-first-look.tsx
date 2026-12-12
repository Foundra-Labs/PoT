'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiCaption, ShowApiButton, cellProvider, figureKeyForCell, hideMeasured, labelledStatus, measuredValue } from '@/lib/proof/api-sources.mjs';
import { COINGECKO_CREDIT, GECKOTERMINAL_CREDIT } from '@/lib/proof/token-info.mjs';
import { ShareCardLink } from './share-card-modal';
import { Card, CardHead, Credit, Gauge, Icon, Pill, RiskBar, type Tone } from './ui/pot';
import { clusterAsOfLabel } from '@/lib/proof/holder-cluster.mjs';
import { claimTone, designTone, toneCounts, toneLabel } from '@/lib/proof/readout.mjs';
import styles from './mint-quick-check.module.css';

type Figure = { label: string; value: string; href?: string | null; credit?: string | null; api?: string | null; source?: string; asOf?: string | null; captionAsOf?: string | null; warning?: { tone: string; label: string } | null; figureKey?: string | null; provider?: string | null; readStatus?: string | null };
type Ladder = { burned: string; locked: string; wallets: string };
type Cell = { id: string; label: string; value: string | null; href: string | null; reason: string | null; api: string | null; expected?: boolean; alert?: boolean; watch?: boolean; status?: string | null; ladder?: Ladder | null; onChain?: boolean; thirdParty?: boolean; gap?: string | null };
type Strip = { kind: 'lp'; bars: { pct: number; emphasis?: boolean }[] } | { kind: 'launch'; counts: number[] } | null;
type Split = { wallets: number; programs: number } | null;
type Reason = { title: string; href?: string | null; links?: string[] | null; asOf?: string | null; unavailable?: string | null; tone?: string; proof?: string; thirdParty?: string };
type Score = { score: number; details: Record<string, number>; api?: string | null; attribution?: string | null; sourceUrl?: string | null; provider?: string | null; fetchedAt?: string | null };
type HeaderLink = { kind: string; label: string; href: string };
type HeaderFact = { id: string; label: string; value: string };
type Header = {
  name: string | null; symbol: string | null; imageUrl: string | null; initials: string | null;
  address: { text: string; href: string } | null;
  facts: HeaderFact[];
  links: HeaderLink[];
  credits: { id: string; group?: string; label: string; href: string }[];
  notices: string[];
};
type Hero = { value: string | null; unit: string | null; title?: string | null; sentence?: string | null; tone: string };

const LABELS: Record<string, string> = {
  lp: 'Liquidity', top10: 'Top 10 holders', mint: 'Mint authority', freeze: 'Freeze authority',
  creator: 'Creator holding', token2022: 'Token-2022 extensions', early: 'Early-block buyers', holders: 'Holders',
};

function lpWord(value: string | null) {
  if (!value) return null;
  if (/liquidity positions are nfts/i.test(value)) return 'Not read';
  if (/not checked/i.test(value)) return 'Not checked';
  if (value === 'burned' || value === 'locked' || value === 'withdrawable' || value === 'withdrawn') return value.slice(0, 1).toUpperCase() + value.slice(1);
  return value;
}

function LpLadder({ ladder, tone }: { ladder?: Ladder | null; tone: Tone }) {
  const tiles = [
    ['Burned', ladder?.burned],
    ['Locked', ladder?.locked],
    ['Wallets', ladder?.wallets],
  ] as const;
  return <div className="pot-ladder">{tiles.map(([label, pct]) => {
    const known = typeof pct === 'string' && pct.length > 0;
    const hot = label === 'Wallets' && known && tone === 'risk' && pct !== '0';
    return <div key={label} className="pot-ladder__tile" data-tone={hot ? 'risk' : 'idle'}>
      <span>{label}</span>
      <b className="num">{known ? (pct.includes('%') ? pct : pct + '%') : 'Not checked'}</b>
    </div>;
  })}</div>;
}

function HeroStrip({ strip }: { strip: Strip; tone: Tone }) {
  if (!strip || strip.kind !== 'lp') return null;
  const bars = strip.bars.filter(bar => Number.isFinite(bar.pct) && bar.pct > 0);
  if (!bars.length) return null;
  const lead = bars.find(bar => bar.emphasis) || bars[0];
  const rest = Math.max(0, 100 - lead.pct);
  return <div>
    <div className="pot-track" role="img" aria-label={'Largest LP holder ' + lead.pct + ' percent'}>
      <i data-emphasis="true" style={{ flex: Math.max(lead.pct, 0.01) }} />
      {rest > 0 ? <i style={{ flex: rest }} /> : null}
    </div>
    <div className="pot-barstrip__key"><span style={{ color: 'var(--tone)' }}>{lead.pct}%</span><span>Largest LP holder</span></div>
  </div>;
}

function asTone(value: string | undefined): Tone {
  return value === 'safe' || value === 'watch' || value === 'risk' || value === 'idle' ? value : 'idle';
}

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;

function reasonHrefs(reason: Reason) {
  return Array.isArray(reason.links) && reason.links.length ? reason.links : reason.href ? [reason.href] : [];
}

function reasonText(reason: Reason) {
  const clock = clusterAsOfLabel(reason.asOf);
  const suffix = clock ? ' as of ' + clock : '';
  if (!clock || !reason.asOf || !reason.title.endsWith(suffix)) return reason.title;
  return <>{reason.title.slice(0, -clock.length)}<time dateTime={reason.asOf} title={reason.asOf}>{clock}</time></>;
}
const cellOrder = ['lp', 'top10', 'largest', 'mint', 'freeze', 'creator', 'token2022', 'early', 'holders'];

function sourceBits(api: string) {
  const [endpoint, ...rest] = api.split(' · ');
  return {
    endpoint,
    fetched: rest.find(part => part.startsWith('fetched '))?.slice('fetched '.length) || '',
    age: rest.find(part => part.startsWith('cache age '))?.slice('cache age '.length) || '',
  };
}

function rank(id: string) {
  const key = id.startsWith('token2022') ? 'token2022' : id;
  const index = cellOrder.indexOf(key);
  return index === -1 ? cellOrder.length : index;
}

function shareOf(value: string | null) {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(value || '');
  return match ? Number(match[1]) : null;
}

const upIcon = <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 7-7 7 7" /><path d="M12 19V5" /></svg>;
const downIcon = <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg>;

function creditHref(credit: string) {
  if (credit === GECKOTERMINAL_CREDIT) return 'https://www.geckoterminal.com';
  if (credit === COINGECKO_CREDIT) return 'https://www.coingecko.com/en/api';
  if (credit === 'on-chain via Solana RPC') return 'https://solscan.io';
  return '';
}

function ChangeMark({ value }: { value: string }) {
  const negative = value.startsWith('-');
  const positive = value.startsWith('+');
  return <span className={'pot-delta' + (negative ? ' pot-down' : positive ? ' pot-up' : '')}>
    {negative ? downIcon : positive ? upIcon : <Icon name="idle" />}
    {value} <span style={{ color: 'var(--pot-text-3)', fontWeight: 500 }}>24h</span>
  </span>;
}

function chip(kind: string) {
  if (kind === 'x') return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M14.7 3h2.5l-5.5 6.3L18.5 21h-4.4l-3.4-4.5L6.2 21H3.7l5.9-6.7L3.2 3h4.5l3.1 4.1L14.7 3zm-.9 16.2h1.4L7.2 4.6H5.7l8.1 14.6z" /></svg>;
  return <Icon name="external" />;
}

function figureText(figure: Figure) {
  if (hideMeasured(figure.value, figure.readStatus)) return labelledStatus(figure.readStatus);
  return figure.value;
}

export default function TokenFirstLook({
  mint = '', name, symbol, imageUrl, initials, figures, headline, verdictTone, verdictLabel, hideSentence = false, reasons, advice, cells, apiOn, onToggle, disagreements, gt, header, hero, strip = null, split = null, checkedAt, labelsOn = false, onLabelsToggle,
}: {
  mint?: string; name: string; symbol: string; imageUrl: string | null; initials: string;
  figures: Figure[]; headline: string; verdictTone: Tone; verdictLabel: string; hideSentence?: boolean; reasons: Reason[]; advice: string;
  cells: Cell[]; apiOn: boolean; onToggle: () => void;
  labelsOn?: boolean; onLabelsToggle?: () => void;
  disagreements: { id: string; text: string; status?: string }[]; gt: Score | null;
  header?: Header | null;
  hero?: Hero | null;
  strip?: Strip;
  split?: Split;
  checkedAt?: string | null;
}) {
  const [copied, setCopied] = useState('');
  const [openWhy, setOpenWhy] = useState('');
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!apiOn) return;
    const root = drawerRef.current;
    if (!root) return;
    const focusable = () => [...root.querySelectorAll<HTMLElement>('button, a[href], input, [tabindex]:not([tabindex="-1"])')];
    focusable()[0]?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); onToggle(); return; }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      triggerRef.current?.focus();
    };
  }, [apiOn, onToggle]);
  const shownName = header?.name ?? (name || null);
  const shownSymbol = header?.symbol ?? (symbol || null);
  const shownImage = header?.imageUrl ?? imageUrl;
  const shownInitials = header?.initials ?? (initials || null);
  const counts = toneCounts(cells);
  const info = cells.filter(item => toneLabel(item) === 'Info').length;
  const tone = asTone(verdictTone);
  const sources = [
    ...figures.filter(figure => figure.api).map(figure => ({ label: figure.label, api: figure.api as string })),
    ...cells.filter(item => item.api).map(item => ({ label: item.label, api: item.api as string })),
    ...(gt?.api ? [{ label: 'GeckoTerminal trust score', api: gt.api }] : []),
  ];
  const price = figures.find(figure => figure.label === 'Price');
  const change = figures.find(figure => figure.label === '24h change');
  const stats = figures.filter(figure => figure !== price && figure !== change && figure.value);
  const ordered = [...cells].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  const checked = checkedAt && Number.isFinite(Date.parse(checkedAt))
    ? new Date(checkedAt).toISOString().slice(11, 16) + ' UTC'
    : '';
  const heroTone = asTone(hero?.tone || verdictTone);
  const heroTitle = hero?.title || (typeof headline === 'string' ? headline.split(' · ')[0] : headline);
  const figure = hero?.value || '';
  const largest = ordered.find(item => item.id === 'largest');
  const visible = ordered.filter(item => item.id !== 'largest');
  async function copy(value: string, id: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(id);
    } catch { setCopied(''); }
  }
  const creditLine = (group: string) => (header?.credits || []).filter(row => row.group === group).map(row => (
    <Credit key={group + row.id}><a href={row.href} {...external}>{row.label}</a></Credit>
  ));
  const shareCredits = [COINGECKO_CREDIT, GECKOTERMINAL_CREDIT]
    .filter(credit => figures.some(figure => figure.credit === credit) || gt?.attribution === credit)
    .map(label => ({ label, href: creditHref(label) }));
  const caption = (figure: Figure) => <ApiCaption on={labelsOn} figureKey={figure.figureKey} provider={figure.provider} asOf={figure.captionAsOf || figure.asOf} status={figure.readStatus} />;
  return <div className={styles.firstLook + ' pot-stack'} data-first-look="1">
    <Card className="pot-id">
      <div className="pot-api-bar"><ShowApiButton on={labelsOn} onToggle={onLabelsToggle} /></div>
      <div className="pot-id__row">
        {shownImage ? <img className="pot-avatar" src={shownImage} alt="" width={56} height={56} /> : shownInitials ? <span className="pot-avatar" style={{ background: 'linear-gradient(135deg,#1A2E24,#2A4A38)', color: '#EEF4EF' }} aria-hidden="true">{shownInitials}</span> : null}
        <div style={{ minWidth: 0 }}>
          {shownName || shownSymbol ? <h2 className="pot-id__name">{shownName || shownSymbol}{shownName && shownSymbol && shownSymbol !== shownName ? <small>{shownSymbol}</small> : null}</h2> : null}
          {header?.address ? <div className="pot-mint pot-mono">
            <a href={header.address.href} {...external}>{header.address.text}</a>
            <button type="button" aria-label="Copy mint address" onClick={() => copy(mint, 'mint')}>{copied === 'mint' ? 'Copied' : <Icon name="copy" />}</button>
          </div> : null}
        </div>
      </div>
      {header?.links?.length || header?.address || mint ? <div className="pot-links">
        {header?.links?.map(link => <a key={link.kind + link.href} className="pot-chip" href={link.href} {...external}>{chip(link.kind)}{link.label}<Icon name="external" /></a>)}
        {header?.address ? <a className="pot-chip" href={header.address.href} {...external}>Solscan<Icon name="external" /></a> : null}
        {mint ? <ShareCardLink mint={mint} tokenName={shownName || shownSymbol || ''} label={verdictLabel} credits={shareCredits}>Share card</ShareCardLink> : null}
      </div> : null}
      {price?.value || change?.value ? <div className="pot-price">
        {price?.value ? <b className="num" data-cg-figure={price.source === 'coingecko' ? price.label : undefined} data-chain-figure={price.source === 'chain' ? price.label : undefined} data-api-label={price.api || undefined}>{hideMeasured(price.value, price.readStatus) ? figureText(price) : price.href ? <a href={price.href} {...external}>{price.value}</a> : price.value}</b> : null}
        {change?.value ? <span data-cg-figure={change.source === 'coingecko' ? change.label : undefined} data-api-label={change.api || undefined}>{hideMeasured(change.value, change.readStatus) ? figureText(change) : <ChangeMark value={change.value} />}</span> : null}
        {price ? caption(price) : null}
        {change ? caption(change) : null}
      </div> : null}
      {stats.length > 0 ? <dl className="pot-stats" style={{ ['--n' as string]: String(stats.length) }}>
        {stats.map(figure => {
          const failedNumber = hideMeasured(figure.value, figure.readStatus);
          const numeric = !failedNumber && measuredValue(figure.value);
          return <div key={figure.label} className="pot-stat" data-cg-figure={figure.source === 'coingecko' ? figure.label : undefined} data-chain-figure={figure.source === 'chain' ? figure.label : undefined} data-api-label={figure.api || undefined}>
            <span>{figure.label}</span>
            {numeric ? <b className="num">{figure.href ? <a href={figure.href} {...external}>{figure.value}</a> : figure.value}</b> : <p className="pot-cell__note">{failedNumber ? figureText(figure) : figure.value}</p>}
            {figure.asOf && !figure.readStatus ? <small className="pot-cell__note"><time dateTime={figure.asOf}>{'as of ' + figure.asOf.slice(11, 16) + ' UTC'}</time></small> : null}
            {caption(figure)}
            {figure.warning ? <Pill tone={asTone(figure.warning.tone)} label={figure.warning.label} /> : null}
          </div>;
        })}
      </dl> : null}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        {creditLine('identity')}
        {creditLine('account')}
        {creditLine('links')}
        {[...new Set(figures.map(figure => figure.credit).filter((credit): credit is string => Boolean(credit && creditHref(credit) && !(header?.credits || []).some(row => row.label === credit))))].map(credit => <Credit key={credit}><a href={creditHref(credit)} {...external}>{credit}</a></Credit>)}
      </div>
      {header?.notices?.length ? <p className="pot-cell__note">source unavailable</p> : null}
    </Card>

    <div className="pot-cols pot-cols--7-5">
      <Card tone={heroTone} raised className="pot-hero">
        <span className="pot-eyebrow">Verdict{checked ? ' · checked ' + checked : ''}</span>
        <Pill tone={tone} label={verdictLabel} large />
        {hero?.value ? <div className="pot-hero__stat">
          <span className={'pot-hero__figure num' + (/^\d/.test(hero.value) ? '' : ' pot-hero__figure--word')}>{figure}{hero.unit === '%' ? <sup>%</sup> : null}</span>
          {hero.unit && hero.unit !== '%' ? <span className="pot-hero__unit">{hero.unit}</span> : null}
        </div> : heroTone === 'safe' ? <div className="pot-hero__clean" data-tone="safe"><Icon name="safe" /></div> : null}
        <h2 className="pot-hero__title">{heroTitle}</h2>
        {hero?.sentence && hero.sentence !== heroTitle && !(hideSentence && hero.sentence === headline) ? <p className="pot-hero__sentence">{hero.sentence}</p> : null}
        <HeroStrip strip={strip} tone={heroTone} />
        {advice || figures.some(row => row.credit === COINGECKO_CREDIT || row.credit === GECKOTERMINAL_CREDIT) ? <p className="pot-credit">{[...new Set(figures.map(row => row.credit).filter((credit): credit is string => credit === COINGECKO_CREDIT || credit === GECKOTERMINAL_CREDIT))].map((credit, index) => <span key={credit}>{index ? ' · ' : null}<a href={creditHref(credit)} {...external}>{credit}</a></span>)}{(figures.some(row => row.credit === COINGECKO_CREDIT || row.credit === GECKOTERMINAL_CREDIT) ? ' · ' : '') + 'Solana RPC' + (advice ? ' · ' + advice : '')}</p> : null}
      </Card>
      <Card>
        <CardHead title="Risk summary" icon="shield" aside={counts.red + counts.amber + counts.green > 0 ? <span className="pot-eyebrow">{counts.red + counts.amber + counts.green} checks</span> : null} />
        <RiskBar counts={{ risk: counts.red, watch: counts.amber, safe: counts.green, idle: Math.max(0, counts.grey - info) }} />
        {reasons.length > 0 ? <>
          <h3 className="pot-eyebrow" style={{ margin: '18px 0 10px' }}>Top reasons</h3>
          <ul className="pot-reasons">
            {reasons.slice(0, 3).map(reason => {
              const tone = asTone(reason.tone);
              const links = reasonHrefs(reason);
              return <li key={reason.title} className="pot-reason pot-rise" data-tone={tone}>
                <span className="pot-reason__ico"><Icon name={tone === 'safe' || tone === 'watch' || tone === 'risk' ? tone : 'idle'} /></span>
                <div>
                  <p>{reasonText(reason)}</p>
                  <small>{reason.proof === 'third-party' ? <span className="pot-third-party">third-party · {reason.thirdParty}</span> : reason.href ? <a className="pot-link" href={reason.href} {...external}>{links.length > 1 ? 'Account' : 'Receipt'}<Icon name="external" /></a> : <span>source unavailable</span>}{reason.proof === 'third-party' ? null : links.filter(href => href !== reason.href).map(href => <a key={href} className="pot-link" href={href} {...external}>Account<Icon name="external" /></a>)}</small>
                </div>
              </li>;
            })}
          </ul>
        </> : null}
      </Card>
    </div>

    <Card>
      <CardHead title="Safety checks" icon="shield" aside={<button ref={triggerRef} type="button" className="pot-btn pot-btn--sm" aria-pressed={apiOn} onClick={onToggle}>Sources</button>} />
      <div className="pot-safety" role="list" aria-label="Safety checks">
        {visible.map(item => {
          const tone = asTone(designTone(item));
          const wide = item.id === 'lp' || item.id === 'top10';
          const share = item.id === 'top10' ? shareOf(item.value) : null;
          const word = toneLabel(item);
          const labelKey = item.id.startsWith('token2022') ? 'token2022' : item.id;
          const shownValue = item.id === 'lp' ? lpWord(item.value) : item.value;
          const note = item.reason || (item.id === 'lp' && item.value && item.value !== shownValue ? item.value : null);
          const gaugeTone = item.id === 'top10' && item.onChain && largest && designTone(largest) === 'risk' ? 'risk' : tone;
          const pillLabel = item.thirdParty || word === 'Unknown' ? 'Unknown' : (item.id === 'top10' && share !== null && word === 'Not checked' ? 'Unknown' : (item.id === 'top10' && gaugeTone === 'risk' ? 'Concern' : word));
          return <div key={item.id} role="listitem" className={'pot-cell pot-rise' + (wide ? ' pot-cell--wide is-wide' : '')} data-tone={item.id === 'top10' ? gaugeTone : tone} style={{ ['--i' as string]: String(Math.min(7, visible.indexOf(item))) }}>
            <div className="pot-cell__top"><span className="pot-cell__ico"><Icon name={tone === 'idle' && pillLabel === 'Info' ? 'info' : (item.id === 'top10' ? gaugeTone : tone)} /></span><span style={{ minWidth: 0 }}>{item.thirdParty ? item.label : (LABELS[labelKey] || item.label)}</span></div>
            {shownValue && !hideMeasured(shownValue, item.gap === 'failed' ? 'unavailable' : '') ? <div className="pot-cell__value">{item.href && item.id !== 'lp' ? <a href={item.href} {...external}>{shownValue}</a> : shownValue}</div> : null}
            {item.id === 'lp' && (item.ladder || !shownValue || shownValue === 'Not checked') ? <LpLadder ladder={item.ladder} tone={tone} /> : null}
            {share !== null ? <Gauge percent={share} tone={gaugeTone} caption={'Top 10 holders ' + share + ' percent'} /> : null}
            {item.id === 'top10' && split && split.wallets >= 0 && split.programs >= 0 ? <>
              <div className="pot-split" aria-hidden="true"><i style={{ flex: Math.max(split.wallets, 0.01), background: 'var(--pot-watch)' }} /><i style={{ flex: Math.max(split.programs, 0.01), background: 'var(--pot-type-program)' }} /></div>
              <p className="pot-cell__note"><b style={{ color: 'var(--pot-text)' }}>{split.wallets}%</b> in wallets, <b style={{ color: 'var(--pot-text)' }}>{split.programs}%</b> in pool and program accounts.</p>
            </> : null}
            {note ? <p className="pot-cell__note">{note}</p> : null}
            <div className="pot-cell__foot">
              <Pill tone={item.thirdParty ? 'idle' : (item.id === 'top10' ? gaugeTone : tone)} label={pillLabel} icon={pillLabel === 'Info' ? 'info' : (item.thirdParty ? 'idle' : (item.id === 'top10' ? gaugeTone : tone))} />
              {item.id === 'top10' && item.onChain && item.href ? <a className="pot-link" href={item.href} {...external}>Solscan<Icon name="external" /></a> : null}
              {note || item.href ? <button type="button" className="pot-why" aria-expanded={openWhy === item.id} onClick={() => setOpenWhy(openWhy === item.id ? '' : item.id)}>Why? <Icon name="chevron" /></button> : null}
            </div>
            <ApiCaption on={labelsOn} figureKey={figureKeyForCell(item)} provider={cellProvider(item)} status={item.gap === 'failed' ? 'unavailable' : ''} />
            {openWhy === item.id ? <div>
              {note ? <p className="pot-cell__note">{note}</p> : null}
              {item.href ? <a className="pot-link" href={item.href} {...external}>Receipt<Icon name="external" /></a> : null}
              {largest?.href && item.id === 'top10' ? <a className="pot-link" href={largest.href} {...external}>Largest holder receipt<Icon name="external" /></a> : null}
              {item.api ? <small data-api-label={item.api} className="pot-hidden-api">{item.api}</small> : null}
            </div> : null}
          </div>;
        })}
      </div>
    </Card>

    {gt ? <Card>
      <figure className="pot-stack" data-cg-figure="GeckoTerminal trust score" data-api-label={gt.api || undefined}>
        <CardHead title="GeckoTerminal trust score" aside={<b className="num">{gt.score}</b>} />
        <ApiCaption on={labelsOn} figureKey="gtScore" provider={gt.provider || (gt.attribution === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko')} asOf={gt.fetchedAt} />
        <figcaption className="pot-cell__note">0–100. <a href={gt.sourceUrl || 'https://www.coingecko.com/en/api'} {...external}>{gt.attribution || 'Data by CoinGecko API'}</a></figcaption>
        <div className="pot-stack">{Object.entries(gt.details).map(([key, value]) => <div key={key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,7.5rem) minmax(0,1fr) auto', gap: 8, alignItems: 'center' }} aria-label={key + ' ' + value}>
          <span className="pot-cell__note">{key}</span>
          <span style={{ display: 'block', height: 6, borderRadius: 99, background: 'var(--pot-surface-3)', overflow: 'hidden' }}><i style={{ display: 'block', height: '100%', width: Math.max(0, Math.min(100, value)) + '%', background: 'var(--pot-brand-500)' }} /></span>
          <span className="pot-cell__note">{value} / 100<ApiCaption on={labelsOn} figureKey="gtScore" provider={gt.provider || (gt.attribution === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko')} asOf={gt.fetchedAt} /></span>
        </div>)}</div>
      </figure>
    </Card> : null}

    {disagreements.length > 0 ? <Card>
      <CardHead title="What the project says vs the chain" />
      <div className="pot-claims">
        {disagreements.map(row => {
          const status = claimTone(row.status);
          const tone = asTone(status.tone);
          return <div key={row.id} className="pot-claim" data-tone={tone} data-status={row.status || 'unchecked'}>
            <div className="pot-claim__top"><span className="pot-eyebrow">Claim</span><Pill tone={tone} label={status.label} /></div>
            <p className="pot-cell__note">{row.text}</p>
          </div>;
        })}
      </div>
    </Card> : null}

    {apiOn ? <>
      <button type="button" className="pot-scrim" aria-label="Close sources" onClick={onToggle} />
      <div ref={drawerRef} className="pot-drawer" role="dialog" aria-modal="true" aria-label="Sources">
        <div className="pot-drawer__grab" />
        <div className="pot-card__head"><strong>Sources</strong><button type="button" className="pot-btn pot-btn--sm" onClick={onToggle}>Close</button></div>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {sources.map(row => {
            const bits = sourceBits(row.api);
            return <li key={row.label + bits.endpoint} className="pot-src" data-api-label={row.api}>
              <span className="pot-src__ico">{row.label.slice(0, 2).toUpperCase()}</span>
              <span>
                <b>{row.label}</b>
                <code>{bits.endpoint}</code>
                {bits.fetched ? <small>Fetched {bits.fetched}</small> : null}
                {bits.age ? <small>Cache age {bits.age}</small> : null}
              </span>
              <button type="button" className="pot-iconbtn" aria-label={'Copy path for ' + row.label} onClick={() => copy(bits.endpoint, row.label)}>{copied === row.label ? 'Copied' : <Icon name="copy" />}</button>
            </li>;
          })}
        </ul>
      </div>
    </> : null}
  </div>;
}
