import { Icon, type IconName } from './ui/pot';
import { DATA_VIA_COINGECKO_GT, POWERED_BY_COINGECKO } from '@/lib/proof/token-info.mjs';
import { checkSummary, evidenceView } from '@/lib/proof/verdict-receipt.mjs';
import ReceiptMint from './receipt-mint';
import { ShareCardLink } from './share-card-modal';

type Reason = { id?: string; title: string; tone: string; label: string; thirdParty?: boolean; href?: string | null; source?: string | null; asOf?: string | null };

type Figure = { label: string; value: string; evidence?: string; asOf?: string };
export type VerdictReceiptModel = {
  mint: string;
  mintShort: string;
  name: string | null;
  symbol: string | null;
  image: string | null;
  headline: string;
  tone: 'safe' | 'watch' | 'risk' | 'idle';
  label: string;
  figure: string | null;
  unit: string | null;
  sentence: string | null;
  reasons: Reason[];
  breadth: string | null;
  checks: Reason[];
  counts: { red: number; amber: number; green: number; grey: number } | null;
  figures: Figure[];
  credits?: { label: string; href: string }[];
  checkedAt: string | null;
  observedAt: string | null;
  unavailable: boolean;
  sharePath: string;
};

function initials(model: VerdictReceiptModel) {
  const source = model.symbol || model.name || model.mint || '';
  const letters = source.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();
  return letters || '?';
}

function FigureEvidence({ evidence }: { evidence: string }) {
  const view = evidenceView(evidence.split(' · ')[0]);
  if (!view.text && !view.links.length) return null;
  return <small className="pot-cell__note" style={{ display: 'block', marginTop: 4 }}>
    {view.text}{view.text && view.links.length ? ' ' : ''}
    {view.links.map((link, index) => <a key={link.href} href={link.href} target="_blank" rel="noopener noreferrer">{index ? ' ' : ''}{link.label}</a>)}
  </small>;
}

/** Evidence-backed receipt. Missing reads stay hidden or say source unavailable. */
export default function VerdictReceipt({ model, snapshot, saveId }: { model: VerdictReceiptModel; snapshot?: string; saveId?: string | null }) {
  const rows = model.checks.length ? model.checks : model.reasons;
  const breadth = model.checks.length ? checkSummary(model.checks) : model.breadth;
  return <article className="pot-card pot-card--raised pot-hero" data-tone={model.tone}>
    <p className="pot-eyebrow">{model.observedAt
      ? <>Verdict · checked <time dateTime={model.observedAt}>{model.observedAt.slice(0, 10)} · {model.checkedAt}</time></>
      : 'Verdict'}</p>
    <div className="pot-id__row">
      {model.image ? <img className="pot-avatar" src={model.image} alt="" width={56} height={56} /> : <span className="pot-avatar" aria-hidden="true">{initials(model)}</span>}
      <div>
        <h1 className="pot-id__name">{model.name || model.mintShort || 'Solana token'}{model.symbol ? <small>{model.symbol}</small> : null}</h1>
        {model.mint ? <ReceiptMint mint={model.mint} /> : null}
      </div>
    </div>
    <p><span className="pot-pill pot-pill--lg" data-tone={model.tone}>{model.label}</span></p>
    {model.figure ? <p className="pot-hero__stat" data-tone={model.tone}><span className={model.figure.length > 4 ? 'pot-hero__figure pot-hero__figure--word' : 'pot-hero__figure'}>{model.figure}</span>{model.unit ? <span className="pot-hero__unit">{model.unit}</span> : null}</p> : null}
    {model.sentence ? <p className="pot-hero__sentence">{model.sentence}</p> : null}
    {breadth ? <p className="pot-hero__sentence">{breadth}</p> : null}
    {model.unavailable && !breadth && !model.figures.some(row => row.value === 'source unavailable') ? <p className="pot-hero__sentence">source unavailable</p> : null}
    {rows.length ? <ul className="pot-reasons">{rows.map(reason => {
      const tone = reason.tone === 'safe' || reason.tone === 'watch' || reason.tone === 'risk' ? reason.tone : 'idle';
      const icon: IconName = reason.label === 'Info' ? 'info' : tone;
      const traced = [reason.source, reason.asOf ? 'as of ' + reason.asOf : null].filter(Boolean).join(' · ');
      return <li key={reason.title} className="pot-reason" data-tone={tone}>
        <span className="pot-reason__ico"><Icon name={icon} /></span>
        <div>
          <p>{reason.title}</p>
          <small>
            {reason.label ? <span className="pot-pill" data-tone={tone}>{reason.label === 'Unknown' ? 'Info' : reason.label}</span> : null}
            {reason.thirdParty ? <span className="pot-third-party">third-party</span> : reason.href ? <a className="pot-link" href={reason.href} target="_blank" rel="noopener noreferrer">{reason.id === 'top10' ? 'Solscan' : 'Receipt'}</a> : null}
            {traced ? <span>{traced}</span> : null}
          </small>
        </div>
      </li>;
    })}</ul> : null}
    {model.figures.length ? <dl className="pot-stats" style={{ ['--n' as string]: String(model.figures.length) }}>{model.figures.map(row => <div key={row.label} className="pot-stat"><span>{row.label}</span><b className="num">{row.value}</b>{row.asOf ? <small className="pot-cell__note">{row.asOf}</small> : null}{row.evidence && (row.label === 'Holders' || row.label === 'Liquidity') ? <FigureEvidence evidence={row.evidence} /> : null}</div>)}</dl> : null}
    <p className="pot-credit">Not investment advice.{(model.credits || []).map(credit => <a key={credit.href} href={credit.href} target="_blank" rel="noopener noreferrer">{' '}{credit.label}</a>)}{' '}Chain facts: Solana RPC.</p>
    {(model.credits || []).some(credit => /CoinGecko|GeckoTerminal/i.test(credit.label)) ? <p className="pot-cg-cite"><a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">{POWERED_BY_COINGECKO}</a>{(model.credits || []).some(credit => /GeckoTerminal/i.test(credit.label)) ? <> · <a href="https://www.geckoterminal.com" target="_blank" rel="noopener noreferrer">{DATA_VIA_COINGECKO_GT}</a></> : null}</p> : null}
    <p className="pot-links">
      {model.mint ? <a className="pot-btn pot-btn--brand" href={'/t/' + model.mint}>Open the full check</a> : null}
      {snapshot ? <a className="pot-link" href={model.sharePath}>Latest receipt</a> : null}
      {snapshot ? <a className="pot-link" href={model.sharePath + '/compare?before=' + snapshot}>Compare dated receipts</a> : null}
      {model.mint ? <ShareCardLink mint={model.mint} snapshot={snapshot} tokenName={model.name || model.symbol || ''} label={model.label} credits={model.credits}>Share receipt</ShareCardLink> : null}
    </p>
    {saveId ? <form action={'/api/verdict-receipt?mint=' + model.mint + '&snapshot=' + saveId} method="post">
      <button className="pot-btn" type="submit">Save dated receipt</button>
    </form> : null}
  </article>;
}
