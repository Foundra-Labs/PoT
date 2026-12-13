'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Transaction } from '@solana/web3.js';
import { openWalletPicker } from './wallet-picker';
import { WALLET_PUBLIC_EVENT, readWalletPublic, walletHealthProvider } from '@/lib/proof/wallet-connect.mjs';
import { connectedRevoke } from '@/lib/proof/wallet.mjs';
import { approveWalletTransaction } from '@/lib/proof/wallet-transaction.mjs';
import { providerAddress, readWalletSessionRevision } from '@/lib/proof/wallet-session-client.mjs';
import { isSignature } from '@/lib/proof/scan-payment.mjs';
import { knownIssuer } from '@/lib/proof/known-issuers.mjs';
import { walletHealthReadPath, walletPageAddress, walletPageHref } from '@/lib/proof/wallet-health-query.mjs';
import { countLabel } from '@/lib/proof/count-label.mjs';
import { attentionCount, attentionHeadline, couldNotRead, emptySection, formatAccountSol, mergeWalletPage, partialRead, presentWalletBriefing, rentAsOf, rentHint, rentLine, shownHoldings, walletHeroSummary, walletHeroTone, walletShareSources } from '@/lib/proof/wallet-sections.mjs';
import { COINGECKO_ATTRIBUTION } from '@/lib/proof/coingecko-onchain.mjs';
import { ApiCaption, ShowApiButton, labelledStatus, partialPriceKey, useShowApi, walletPriceKey } from '@/lib/proof/api-sources.mjs';
import { ShareCardLink } from './share-card-modal';
import { Card, CardHead, Icon, Pill, RiskBar, type Tone } from './ui/pot';
import look from './mint-quick-check.module.css';
import styles from './wallet-health.module.css';

type Reason = { severity: string; text: string; href?: string | null; proof?: string; thirdParty?: string };
type Holding = {
  mint: string; account?: string; name?: string; symbol?: string; balance?: number; usdText?: string; source?: string; savedAt?: number; skipped?: string;
  tone?: string; level?: string; note?: string; href?: string; reasons?: Reason[];
  impersonation?: { text: string; href: string; listedMint: string } | null;
  pricesUnread?: string;
  airdrop?: { text: string; href: string } | null;
  expectedIssuer?: boolean;
};
type Delegate = { account: string; mint: string; delegate: string; href: string; text: string; optional?: boolean };
type RevokeStatus = {
  status: 'pending' | 'unavailable' | 'failed' | 'mismatch' | 'finalized';
  approval?: 'unavailable' | 'cleared' | 'closed' | 'owner-changed' | 'active';
  observedAt?: string;
  delegate?: string;
  error?: string;
};
type RevokeAttempt = RevokeStatus & { wallet: string; account: string; signature: string };
type Authority = { kind: string; account: string; text: string; href: string; signature?: string; owner?: string; closeAuthority?: string; inbound?: boolean };
type Briefing = {
  counts?: { green: number; amber: number; red: number; grey: number };
  risky?: Holding[]; nextOffset?: number | null; delegates?: Delegate[]; authorities?: Authority[];
  priceStatus?: string; listingStatus?: string; mintStatus?: string; airdropStatus?: string;
  coverage?: { programId: string; status: string }[]; error?: string; href?: string;
  checked?: number; total?: number; cardId?: string; shareCardId?: string; authorityStatus?: string; accountsChecked?: number;
  checks?: { id: string; title?: string }[];
  holdings?: Holding[];
  expected?: Holding[];
  checkedAt?: string;
  flagged?: number;
  partials?: { provider?: string; label?: string; asOf?: string }[];
  rent?: {
    status?: string; lamports?: string; accounts?: number; empty?: boolean;
    readAt?: string; slot?: number; entries?: { address: string; lamports: string }[];
  };
};

const external = { target: '_blank', rel: 'noopener noreferrer' } as const;
const pill: Record<string, string> = { red: 'Concern', amber: 'Watch', green: 'Clean', grey: 'Not checked' };
const toneOf: Record<string, Tone> = { red: 'risk', amber: 'watch', green: 'safe', grey: 'idle' };

function middleAddress(value: string) {
  return value.length > 12 ? value.slice(0, 4) + '\u2026' + value.slice(-4) : value;
}

function MonoAddress({ value }: { value: string }) {
  return <span className={styles.monoAddress}>
    <span aria-hidden="true">{middleAddress(value)}</span>
    <span className="pot-sr">{value}</span>
  </span>;
}

function CopyAddress({ value }: { value: string }) {
  return <button type="button" className={'pot-btn pot-btn--sm ' + styles.copyAddress} onClick={() => { void navigator.clipboard.writeText(value).catch(() => {}); }}>
    <span className={styles.addressText} aria-hidden="true">{middleAddress(value)}</span>
    <span className="pot-sr">{value}</span>
    Copy
  </button>;
}

export function HoldingUnread({ label, amount, note, mint }: { label: string; amount?: string; note?: string; mint?: string }) {
  if (note !== 'prices not read') return null;
  return <li className="pot-row">
    <b className={styles.tokenName}>{label}{mint && mint !== label ? <span className="pot-sr">{mint}</span> : null}</b>
    {amount ? <span className="pot-cell__note">Holding <b className="num">{amount}</b></span> : null}
    <span>{note}</span>
  </li>;
}

export function PoolPartialNotes({ partials, labelsOn = false }: { partials?: { provider?: string; label?: string; asOf?: string }[]; labelsOn?: boolean }) {
  const rows = (partials || []).filter(row => row && typeof row.label === 'string' && row.label);
  if (!rows.length) return null;
  return <div data-pool-partial="true">{rows.map(row => {
    const asOf = rentAsOf(row.asOf || '');
    const status = /rate-limited/.test(row.label || '') ? 'rate-limited' : 'unavailable';
    return <p key={row.provider || row.label} className="pot-cell__note">{row.label}{asOf ? <> <time dateTime={row.asOf}>{asOf}</time></> : null}<ApiCaption on={labelsOn} figureKey={partialPriceKey(row.provider)} provider={row.provider} asOf={row.asOf} status={status} /></p>;
  })}</div>;
}

function approvalNeedsCheck(attempt?: RevokeAttempt) {
  return attempt?.status === 'pending' || attempt?.status === 'unavailable' ||
    (attempt?.status === 'finalized' && attempt.approval === 'unavailable');
}

function revokeStatusLabel({ status, approval, signature }: RevokeAttempt) {
  if (!signature) return 'No transaction ID came back. Check your wallet activity before trying again.';
  if (status === 'pending') return 'Waiting for finalization.';
  if (status === 'unavailable') return 'Transaction status is temporarily unavailable.';
  if (status === 'failed') return 'The revoke transaction failed.';
  if (status === 'mismatch') return 'This transaction could not be matched to the approval.';
  if (approval === 'active') return 'Revoke finalized. The account currently has an active approval.';
  if (approval === 'closed') return 'Revoke finalized. The token account is closed.';
  if (approval === 'owner-changed') return 'Revoke finalized. The token account now has a different owner.';
  if (approval === 'cleared') return 'Revoke finalized. The account has no active approval.';
  return 'Revoke finalized. The current approval could not be read.';
}

export function ActiveApprovals({ delegates, checkedAt, known, onRevoke, attempts = [], onCheck, busy, note, unknown }: {
  delegates?: Delegate[];
  checkedAt?: string;
  known: boolean;
  onRevoke?: (row: Delegate) => void;
  attempts?: RevokeAttempt[];
  onCheck?: (attempt: RevokeAttempt) => void;
  busy?: boolean;
  note?: string;
  unknown?: ReactNode;
}) {
  const observations = new Map(attempts.map(row => [row.account, row]));
  const snapshotRows = Array.isArray(delegates) ? delegates : [];
  const snapshotTime = Date.parse(checkedAt || '');
  const rows = snapshotRows.flatMap(row => {
    const observed = observations.get(row.account);
    if (observed?.status !== 'finalized' || !observed.observedAt ||
        Date.parse(observed.observedAt) < snapshotTime) return [row];
    if (observed.approval === 'cleared' || observed.approval === 'closed' || observed.approval === 'owner-changed') return [];
    return [{ ...row, delegate: observed.delegate || row.delegate }];
  });
  const asOf = rentAsOf(checkedAt || '');
  return <Card>
    <CardHead title={rows.length ? 'Active approvals (' + rows.length + ')' : 'Active approvals'} />
    {rows.length ? <>
      <p className="pot-cell__note">Revoking sends one transaction that you sign in your wallet. Network fee about 0.000005 SOL. We never hold your keys.</p>
      <ul className={styles.list}>{rows.map(row => <li key={row.account} className="pot-row">
        <b className={styles.tokenName}>{row.text}</b>
        <span className="pot-cell__note">Delegate <MonoAddress value={row.delegate} /> can move the delegated amount.</span>
        <div className={styles.rowActions}>
          <StatusPill tone="amber" />
          <button type="button" className="pot-btn pot-btn--danger pot-btn--sm" disabled={busy || approvalNeedsCheck(observations.get(row.account))} onClick={() => onRevoke?.(row)}>Revoke</button>
        </div>
        <Why rows={[{ text: 'Delegate ' + row.delegate + ' can move the delegated amount.', href: row.href }]} />
      </li>)}</ul>
    </> : snapshotRows.length ? <p>No active approvals remain from this briefing.</p> :
      known ? <p>No active approvals found{asOf ? <> <time dateTime={checkedAt}>{asOf}</time></> : null}</p> : unknown}
    {attempts.length ? <ul className={styles.list} aria-label="Revoke transactions">{attempts.map(attempt => <li key={attempt.account} className="pot-row">
      <span role="status"><MonoAddress value={attempt.account} />{' '}{revokeStatusLabel(attempt)}{attempt.observedAt ? <> <time dateTime={attempt.observedAt}>{rentAsOf(attempt.observedAt)}</time></> : null}{attempt.error ? ' ' + attempt.error : ''}</span>
      {attempt.signature ? <div className={styles.rowActions}>
        <a className="pot-link" href={'https://solscan.io/tx/' + attempt.signature} {...external}>View transaction</a>
        {approvalNeedsCheck(attempt) ? <button type="button" className="pot-btn pot-btn--sm" disabled={busy} onClick={() => onCheck?.(attempt)}>Check status</button> : null}
      </div> : <form className={styles.form} onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('signature') as HTMLInputElement;
        const signature = input.value.trim();
        if (!isSignature(signature)) {
          input.setCustomValidity('Enter the transaction signature from your wallet activity.');
          input.reportValidity();
          return;
        }
        onCheck?.({ ...attempt, signature });
      }}>
        <label htmlFor={'revoke-signature-' + attempt.account}>Transaction signature from your wallet</label>
        <div className={styles.row}>
          <input id={'revoke-signature-' + attempt.account} name="signature" required maxLength={88} autoComplete="off" spellCheck={false}
            onInput={event => event.currentTarget.setCustomValidity('')} />
          <button type="submit" className="pot-btn pot-btn--sm" disabled={busy}>Check status</button>
        </div>
      </form>}
    </li>)}</ul> : null}
    {note ? <p role="status">{note}</p> : null}
  </Card>;
}

export function HoldingQuote({ usdText, source, savedAt, labelsOn = false, readStatus = '', skipped }: { usdText?: string; source?: string; savedAt?: number; labelsOn?: boolean; readStatus?: string; skipped?: string }) {
  const known = source === 'CoinGecko' || source === 'GeckoTerminal' || source === 'DEX Screener' ? source : '';
  const why = typeof skipped === 'string' && skipped ? skipped : '';
  const priceKey = walletPriceKey(known, why) || 'walletBalances';
  if (readStatus) {
    return <span className="pot-holding-quote" data-price-status={labelledStatus(readStatus)}>
      <span>{labelledStatus(readStatus)}</span>
      <ApiCaption on={labelsOn} figureKey={priceKey} provider={known || 'CoinGecko'} asOf={savedAt} status={readStatus} />
    </span>;
  }
  if (!usdText || usdText[0] !== '$') return null;
  const stamp = typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : null;
  const iso = stamp == null ? '' : new Date(stamp).toISOString();
  const asOf = iso && iso !== 'Invalid Date' ? iso.slice(11, 16) + ' UTC' : '';
  return <span className="pot-holding-quote" data-price-source={known || undefined}>
    <span>
      {' · Value '}<span className="num">{usdText}</span>
      {known ? <span className="pot-price-source">{' · '}{known}</span> : null}
      {why ? <span className="pot-price-skip">{' · '}{why}</span> : null}
      {asOf ? <time dateTime={iso}>{' · as of ' + asOf}</time> : null}
      {known === 'CoinGecko' ? <a className="pot-price-credit" href={'https://www.coingecko.com/' + 'en' + '/api'} {...external}>{' · '}{COINGECKO_ATTRIBUTION}</a> : null}
      {known === 'GeckoTerminal' ? <a className="pot-price-credit" href="https://www.geckoterminal.com" {...external}>{' · '}Data by GeckoTerminal</a> : null}
    </span>
    <ApiCaption on={labelsOn} figureKey={walletPriceKey(known, why)} provider={known} asOf={savedAt} />
  </span>;
}

function StatusPill({ tone, label }: { tone?: string; label?: string }) {
  const key = tone && pill[tone] ? tone : 'grey';
  return <Pill tone={toneOf[key]} label={label || pill[key]} />;
}

function Why({ rows }: { rows: { text: string; href?: string | null; proof?: string; thirdParty?: string }[] }) {
  if (!rows.length) return null;
  return <details className={look.why + ' ' + styles.why}><summary>Why?</summary>{rows.map(row => <p key={row.text}>{row.text} {row.proof === 'third-party' ? <span className="pot-third-party">third-party · {row.thirdParty}</span> : row.href ? <a className="pot-link" href={row.href} {...external}>Evidence</a> : <span>source unavailable</span>}</p>)}</details>;
}

export default function WalletHealth({ pro = false }: { pro?: boolean }) {
  const [address, setAddress] = useState('');
  const [draft, setDraft] = useState('');
  const share = false;
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ wallet: string; text: string } | null>(null);
  const [revokeAttempts, setRevokeAttempts] = useState<Record<string, RevokeAttempt>>({});
  const [checkingApproval, setCheckingApproval] = useState(false);
  const approvalLock = useRef(false);
  const activeWallet = useRef('');
  useEffect(() => {
    activeWallet.current = address;
    return () => { activeWallet.current = ''; };
  }, [address]);
  const [offer, setOffer] = useState('');
  const [apiLabels, toggleApiLabels] = useShowApi();
  const showNote = (text: string) => setNote({ wallet: address, text });

  async function load(next: string, offset = 0, optIn = false) {
    const trimmed = walletPageAddress(next);
    const path = walletHealthReadPath(trimmed);
    if (!path) {
      if (next.trim()) setProblem('Enter a valid Solana wallet public address.');
      return;
    }
    setBusy(true); setProblem('');
    try {
      const response = await fetch(path + (offset ? '&offset=' + offset : '') + (optIn ? '&share=1' : ''), { cache: 'no-store' });
      const data = await response.json() as Briefing;
      if (!response.ok) {
        setOffer(typeof data?.href === 'string' ? data.href : '');
        setProblem(data?.error || 'source unavailable');
        return;
      }
      setOffer('');
      setAddress(trimmed);
      setDraft(trimmed);
      if (offset === 0 && window.location.pathname + window.location.search !== walletPageHref(trimmed)) {
        window.history.replaceState(null, '', walletPageHref(trimmed));
      }
      setBriefing(current => mergeWalletPage(current, data, offset));
    } catch { setProblem('source unavailable'); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    const shared = walletPageAddress(new URLSearchParams(window.location.search).get('address') || '');
    const saved = readWalletPublic();
    if (shared) {
      setDraft(shared);
      void load(shared);
    } else if (saved?.address) setDraft(saved.address);
    const onPublic = (event: Event) => {
      const next = (event as CustomEvent).detail?.address || '';
      if (next) setDraft(next);
    };
    window.addEventListener(WALLET_PUBLIC_EVENT, onPublic);
    return () => window.removeEventListener(WALLET_PUBLIC_EVENT, onPublic);
  }, []);

  function saveRevokeAttempt(attempt: RevokeAttempt) {
    setRevokeAttempts(previous => ({ ...previous, [attempt.wallet + ':' + attempt.account]: attempt }));
  }

  async function readRevoke(attempt: RevokeAttempt) {
    const params = new URLSearchParams({ address: attempt.wallet, account: attempt.account, revoke: '1', signature: attempt.signature });
    try {
      const response = await fetch('/api/wallet-health?' + params, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      const data = await response.json() as RevokeStatus;
      if (response.ok) {
        if (attempt.status !== 'finalized' || data.status === 'finalized') {
          saveRevokeAttempt({ ...data, wallet: attempt.wallet, account: attempt.account, signature: attempt.signature });
        }
        return;
      }
      saveRevokeAttempt({ ...attempt, status: attempt.status === 'finalized' ? 'finalized' : 'unavailable', error: data.error });
    } catch {
      saveRevokeAttempt({ ...attempt, status: attempt.status === 'finalized' ? 'finalized' : 'unavailable' });
    }
  }

  async function checkRevoke(attempt: RevokeAttempt) {
    if (approvalLock.current) return;
    approvalLock.current = true;
    setCheckingApproval(true);
    try { await readRevoke(attempt); }
    finally { approvalLock.current = false; setCheckingApproval(false); }
  }

  async function revoke(row: Delegate) {
    if (busy || approvalLock.current || approvalNeedsCheck(revokeAttempts[address + ':' + row.account])) return;
    const provider = walletHealthProvider();
    if (!provider || providerAddress(provider) !== address) {
      openWalletPicker();
      showNote('Connect the owner wallet to sign this optional revoke.');
      return;
    }
    if (provider.canSend && !provider.canSend(address)) {
      showNote('Connect a wallet that supports Solana transactions to remove this approval.');
      openWalletPicker();
      return;
    }
    const revision = readWalletSessionRevision();
    const stillCurrent = () => activeWallet.current === address && provider === walletHealthProvider() &&
      providerAddress(provider) === address && readWalletSessionRevision() === revision;
    approvalLock.current = true;
    setCheckingApproval(true);
    showNote('Preparing the approval removal for review…');
    try {
      const response = await fetch('/api/wallet-health?address=' + encodeURIComponent(address) + '&account=' + encodeURIComponent(row.account) + '&revoke=1', {
        cache: 'no-store', signal: AbortSignal.timeout(20_000),
      });
      const data = await response.json() as { transaction?: string; error?: string };
      if (!response.ok || !data.transaction) { showNote(data.error || 'The revoke could not be prepared.'); return; }
      const bytes = Uint8Array.from(atob(data.transaction), char => char.charCodeAt(0));
      const tx = Transaction.from(bytes);
      if (!connectedRevoke(tx, address, row.account)) {
        showNote('This revoke does not match the approval.');
        return;
      }
      // Reading a wallet never requires loading the transaction review UI.
      const { reviewWalletTransaction } = await import('@/components/wallet-review');
      if (!stillCurrent()) { showNote('The selected wallet changed. Review the approval again.'); return; }
      const signature = await reviewWalletTransaction({
        transaction: tx, provider, stillCurrent,
        intent: { kind: 'revoke', wallet: address, account: row.account, delegate: row.delegate },
        onApprove: async (simulated, submit) => {
          showNote('Review the approval removal in your wallet.');
          const sent = await approveWalletTransaction({ transaction: tx, provider, simulated, submit, stillCurrent });
          return sent.signature;
        },
      });
      setNote(null);
      const attempt: RevokeAttempt = { wallet: address, account: row.account, signature, status: 'pending' };
      saveRevokeAttempt(attempt);
      await readRevoke(attempt);
    } catch (error) {
      const failure = error as { code?: number; uncertain?: boolean; signature?: string };
      if (failure?.uncertain) {
        setNote(null);
        const signature = failure.signature && isSignature(failure.signature) ? failure.signature : '';
        const attempt: RevokeAttempt = { wallet: address, account: row.account, signature, status: 'unavailable' };
        saveRevokeAttempt(attempt);
        if (signature) await readRevoke(attempt);
      } else if (failure?.code === 4001) showNote('Approval removal cancelled. No transaction was sent.');
      else showNote('No transaction was sent. Check the selected wallet and refresh your approvals.');
    } finally { approvalLock.current = false; setCheckingApproval(false); }
  }

  const shown = briefing ? presentWalletBriefing(briefing) as Briefing : null;
  const counts = shown?.counts || { green: 0, amber: 0, red: 0, grey: 0 };
  const checks = briefing?.checks || [];
  const cardId = share && briefing?.shareCardId ? briefing.shareCardId : briefing?.cardId;
  const card = cardId ? '/api/wallet-health?id=' + cardId : '';
  const shareSources = walletShareSources([...(shown?.holdings || []), ...(shown?.risky || [])]);
  const shareCredits = shareSources.flatMap(source => source === 'CoinGecko'
    ? [{ label: COINGECKO_ATTRIBUTION, href: 'https://www.coingecko.com/' + 'en' + '/api' }]
    : source === 'GeckoTerminal'
      ? [{ label: 'Data by GeckoTerminal', href: 'https://www.geckoterminal.com' }]
      : []);
  const tokenName = (row: { symbol?: string; name?: string; mint: string }) => row.symbol || row.name || knownIssuer(row.mint)?.symbol || '';
  const tokenLabel = (row: { symbol?: string; name?: string; mint: string }) => tokenName(row) || (row.mint.slice(0, 4) + '…' + row.mint.slice(-4));
  const initials = (row: { symbol?: string; name?: string; mint: string }) => ((tokenName(row) || row.mint).replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || row.mint.slice(0, 2)).toUpperCase();
  const reasonText = (row: Holding) => {
    if (row.tone === 'red' && row.impersonation?.text) return row.impersonation.text;
    if (row.tone === 'red' && row.airdrop?.text) return row.airdrop.text;
    return (row.reasons || []).map(item => item.text).find(text => text && text !== 'source unavailable') || (row.note && row.note !== 'source unavailable' ? row.note : '') || row.level || '';
  };
  const holdingText = (row: Holding) => typeof row.balance === 'number' ? row.balance.toLocaleString('en-US', { maximumFractionDigits: 4 }) + ((row.symbol || knownIssuer(row.mint)?.symbol) ? ' ' + (row.symbol || knownIssuer(row.mint)?.symbol) : '') : '';
  const tokenTitle = (row: { symbol?: string; name?: string; mint: string }, quote?: ReactNode) => {
    const named = tokenName(row);
    return <b className={styles.tokenTitle}>
      <span className="pot-avatar" aria-hidden="true">{initials(row)}</span>
      {named ? <span className={styles.tokenName}>{named}</span> : <MonoAddress value={row.mint} />}
      {named ? <span className="pot-sr">{row.mint}</span> : null}
      {quote}
    </b>;
  };
  const sectionLine = (key: 'risky' | 'approvals' | 'authorities' | 'fakes' | 'clean') => {
    const section = emptySection(briefing, key);
    return <div className={styles.sectionCopy}>
      <StatusPill tone={section.tone} label={section.label} />
      <span>{section.text}</span>
    </div>;
  };
  const sources = <p className={styles.sourceRow}><a className="pot-link" href="/methodology">Sources for every figure</a></p>;
  const fakes = (shown?.risky || []).filter(row => row.impersonation);
  const risky = (shown?.risky || []).filter(row => !row.impersonation && (row.tone === 'red' || row.tone === 'amber'));
  const expected = shown?.expected || [];
  const visibleHoldings = shownHoldings(shown);
  const flaggedCount = shown?.flagged;
  const flagged = typeof flaggedCount === 'number' ? flaggedCount : risky.length;
  const attention = shown ? attentionCount(shown) : 0;
  const summary = shown ? walletHeroSummary(shown) : '';
  const rentText = rentLine(shown?.rent);
  const rentNote = rentHint(shown?.rent);
  const unread = briefing ? couldNotRead(briefing) : null;
  const partial = briefing && !unread ? partialRead(briefing) : null;
  const heroTone: Tone = shown ? walletHeroTone(shown) : 'idle';
  const toneWord = heroTone === 'safe' ? 'Clean' : heroTone === 'watch' ? 'Watch' : heroTone === 'risk' ? 'Concern' : 'Not checked';
  const toneIcon = heroTone === 'safe' ? 'safe' : heroTone === 'watch' ? 'watch' : heroTone === 'risk' ? 'risk' : 'idle';
  return <section className={styles.page + ' pot-stack'} data-briefing={briefing ? (unread ? 'unread' : 'ready') : busy ? 'loading' : 'signed-out'}>
    <Card>
      <div className={styles.mast}>
        <div className={styles.mastCopy}>
          <span className="pot-eyebrow">Wallet health</span>
          {address ? <CopyAddress value={address} /> : null}
          {address && card ? <ShareCardLink mint={address} tokenName="Wallet health" label={toneWord} permalinkPath={walletPageHref(address)} imagePath={card} credits={shareCredits.length ? shareCredits : undefined}>Share receipt</ShareCardLink> : null}
        </div>
        <span className="pot-chip">Read-only</span>
      </div>
      <div className="pot-api-bar"><ShowApiButton on={apiLabels} onToggle={toggleApiLabels} /></div>
        <div className={styles.meter}>
          <div className="pot-card__title">Checks today</div>
          {pro ? <p className="pot-cell__note">Pro covers your health checks.</p> : <>
            <div className="pot-pips" aria-hidden="true"><i className="pot-pip" /><i className="pot-pip" /><i className="pot-pip" /></div>
            <p className="pot-cell__note">Your first 3 health checks each day are on us. The Scanner is part of Pro.</p>
          </>}
        </div>
      </Card>
    <div className={styles.entry}>
    <form className={styles.form} onSubmit={event => { event.preventDefault(); void load(draft, 0, share); }}>
      <div className="pot-seg" role="group" aria-label="How to check">
        <button type="button" aria-pressed="true">Paste address</button>
        <button type="button" aria-pressed="false" onClick={() => openWalletPicker()}>Connect wallet</button>
      </div>
      <label htmlFor="wallet-address">Solana wallet address</label>
      <div className={styles.paste}><input id="wallet-address" value={draft} placeholder="Solana wallet address" autoComplete="off" spellCheck={false} onChange={event => setDraft(event.target.value)} /><button type="button" className="pot-btn pot-btn--sm" onClick={() => { void navigator.clipboard.readText().then(text => { if (text.trim()) setDraft(text.trim()); }).catch(() => showNote('Paste was blocked by the browser.')); }}>Paste</button></div>
      <div className={styles.actions}>
        <button type="submit" className="pot-btn pot-btn--brand" disabled={busy}>{busy ? 'Checking…' : 'Check wallet'}</button>
        <button type="button" className="pot-btn" onClick={() => openWalletPicker()}>Connect wallet</button>
      </div>
    </form>
    {briefing ? null : <section className="pot-card" aria-label="Example briefing">
      <span className="pot-eyebrow">Example briefing</span>
      <h2 className="pot-card__title">What a briefing looks like</h2>
      <p className="pot-hero__sentence">This card is an example of the layout. It is not a reading of a wallet.</p>
      <p className="pot-cell__note">Counts, token names and amounts stay hidden until a wallet is checked.</p>
    </section>}
    </div>
    {problem ? <p role="status">{problem}{offer ? <> <a className="pot-link" href={offer}>See pricing</a></> : null}</p> : null}
    {busy && !briefing ? <div role="status" className="pot-stack" data-briefing="loading">
      <p className="pot-hero__sentence">Reading tokens · Reading approvals · Reading owner changes</p>
      <div className="pot-skeleton" />
      <div className="pot-skeleton" />
    </div> : null}
    {briefing ? <div className={styles.result}>
      <div className={styles.lead}>
      {unread ? null : <Card tone={heroTone} raised className="pot-hero">
        <span className="pot-eyebrow">Briefing{briefing.checkedAt ? ' · checked ' + briefing.checkedAt.slice(11, 16) + ' UTC' : ''}</span>
        {attention > 0 ? <div className="pot-hero__stat">
          <span className="pot-hero__figure num">{attention}</span>
          <span className="pot-hero__unit">{attentionHeadline(attention)}</span>
        </div> : <div className="pot-hero__mark" data-tone={heroTone}>
          <span className="pot-hero__clean"><Icon name={toneIcon} /></span>
          <span className="pot-hero__title">{toneWord}</span>
        </div>}
        {summary ? <p className="pot-hero__sub">{summary}</p> : null}
        <div className={look.riskBar}>
          <RiskBar counts={{ risk: counts.red, watch: counts.amber, safe: counts.green, idle: counts.grey }} />
        </div>
        {rentText ? <div className={styles.rent}>
          <details className={styles.rentDetails}>
            <summary className={styles.rentChip}>{rentText}</summary>
            <ApiCaption on={apiLabels} figureKey="tokenAccounts" asOf={shown?.rent?.readAt} />
            {shown?.rent?.readAt && rentAsOf(shown.rent.readAt) ? <p className="pot-cell__note"><time dateTime={shown.rent.readAt} title={shown.rent.readAt}>{rentAsOf(shown.rent.readAt)}</time>{Number.isSafeInteger(shown.rent.slot) ? ' · slot ' + shown.rent.slot : ''}</p> : null}
            {(shown?.rent?.entries || []).length ? <ul className={styles.rentAccounts}>{(shown?.rent?.entries || []).map(entry => <li key={entry.address}><a className="pot-link" href={'https://solscan.io/account/' + entry.address} {...external}><MonoAddress value={entry.address} /></a><span className={styles.rentAmount} title={entry.lamports + ' lamports'}>{formatAccountSol(entry.lamports)} SOL<ApiCaption on={apiLabels} figureKey="tokenAccounts" asOf={shown?.rent?.readAt} /></span></li>)}</ul> : null}
          </details>
          {rentNote ? <p className="pot-cell__note">{rentNote}</p> : null}
        </div> : null}
        {partial ? <p className={styles.retryLine}>{partial.reason} <button type="button" className="pot-btn pot-btn--sm" disabled={busy} aria-busy={busy} onClick={() => void load(address, 0, share)}>Retry</button></p> : null}
        <PoolPartialNotes partials={briefing.partials} labelsOn={apiLabels} />
        {sources}
      </Card>}
      {unread ? <section className="pot-card pot-unread" data-tone={'idle'} data-briefing="unread">
        <span className="pot-cell__ico"><Icon name="idle" /></span>
        <h2 className="pot-hero__title">{unread.title}</h2>
        <p className="pot-hero__sentence">{unread.reason}</p>
        <PoolPartialNotes partials={briefing.partials} labelsOn={apiLabels} />
        <button type="button" className="pot-btn" disabled={busy} aria-busy={busy} onClick={() => void load(address, 0, share)}>Retry</button>
        <button type="button" className="pot-btn" onClick={() => { setBriefing(null); setAddress(''); setDraft(''); }}>Try another wallet</button>
        {sources}
      </section> : null}
      </div>
      {unread ? null : <div className={styles.sections}>
      <ActiveApprovals delegates={briefing.delegates} checkedAt={briefing.checkedAt} known={emptySection(briefing, 'approvals').label !== 'Not checked'} onRevoke={row => void revoke(row)} attempts={Object.values(revokeAttempts).filter(attempt => attempt.wallet === address)} onCheck={attempt => void checkRevoke(attempt)} busy={busy || checkingApproval} note={note?.wallet === address ? note.text : undefined} unknown={sectionLine('approvals')} />
      {visibleHoldings.length ? <Card>
        <CardHead title="Holdings" aside={<Pill tone="idle" label={countLabel(visibleHoldings.length, 'holding', 'holdings')} />} />
        {visibleHoldings.some(row => row.pricesUnread === 'prices not read' && !row.usdText) ? <p className="pot-cell__note">unpriced tokens ({visibleHoldings.filter(row => row.pricesUnread === 'prices not read' && !row.usdText).length})</p> : null}
        <ul className={styles.list}>{visibleHoldings.filter(row => !(row.pricesUnread === 'prices not read' && !row.usdText)).map(row => <li key={row.mint} className="pot-row">
            {tokenTitle(row, <HoldingQuote usdText={row.usdText} source={row.source} savedAt={row.savedAt} labelsOn={apiLabels} skipped={row.skipped} />)}
            {row.note ? <span className={styles.sentence}>{row.note}</span> : null}
            {holdingText(row) ? <span className="pot-cell__note">Holding <b className="num">{holdingText(row)}</b></span> : null}
            <div className={styles.rowActions}>
              <StatusPill tone={row.tone || 'grey'} />
              <a className="pot-link" href={'/t/' + row.mint}>Full token check</a>
            </div>
          </li>)}</ul>
      </Card> : null}
      {risky.length ? <Card>
        <CardHead title="Risky tokens you hold" aside={<Pill tone={risky.some(row => row.tone === 'red') ? 'risk' : 'watch'} label={countLabel(flagged, 'found', 'found')} />} />
        <ul className={styles.list}>{risky.map(row => {
          const sentence = reasonText(row);
          const held = holdingText(row);
          return <li key={row.mint} className="pot-row">
            {tokenTitle(row, <HoldingQuote usdText={row.usdText} source={row.source} savedAt={row.savedAt} labelsOn={apiLabels} skipped={row.skipped} />)}
            {sentence ? <span className={styles.sentence}>{sentence}</span> : null}
            {held ? <span className="pot-cell__note">Holding <b className="num">{held}</b><ApiCaption on={apiLabels} figureKey="tokenAccounts" asOf={briefing.checkedAt} /></span> : null}
            {row.pricesUnread ? <span>{row.pricesUnread}</span> : null}
            <div className={styles.rowActions}>
              <StatusPill tone={row.tone} />
              <a className="pot-link" href={'/t/' + row.mint}>Full token check</a>
            </div>
            <Why rows={[...(row.reasons || []), ...(row.airdrop?.href ? [row.airdrop] : [])]} />
          </li>;
        })}</ul>
      </Card> : <Card><CardHead title="Risky tokens you hold" />{sectionLine('risky')}</Card>}
      {expected.length ? <Card>
        <CardHead title="Expected" aside={<Pill tone="idle" label={countLabel(expected.length, 'expected', 'expected')} />} />
        <ul className={styles.list}>{expected.map(row => {
          const held = holdingText(row);
          const evidence = (row.reasons || []).find(item => item.href)?.href || row.href;
          return <li key={row.mint} className="pot-row">
            {tokenTitle(row, <HoldingQuote usdText={row.usdText} source={row.source} savedAt={row.savedAt} labelsOn={apiLabels} skipped={row.skipped} />)}
            {row.note ? <span className={styles.sentence}>{row.note}</span> : null}
            {held ? <span className="pot-cell__note">Holding <b className="num">{held}</b><ApiCaption on={apiLabels} figureKey="tokenAccounts" asOf={briefing.checkedAt} /></span> : null}
            {row.pricesUnread ? <span>{row.pricesUnread}</span> : null}
            <div className={styles.rowActions}>
              <Pill tone="idle" label="Expected" />
              {evidence ? <a className="pot-link" href={evidence} {...external}>Evidence</a> : <a className="pot-link" href={'/t/' + row.mint}>Full token check</a>}
            </div>
          </li>;
        })}</ul>
      </Card> : null}
      {briefing.nextOffset != null ? <button type="button" className={'pot-btn ' + styles.span} onClick={() => void load(address, briefing.nextOffset || 0)} disabled={busy}>Show the rest</button> : null}
      <Card>
        <CardHead title="Owner and authority changes" aside={(briefing.authorities || []).length ? <Pill tone={(briefing.authorities || []).some(row => row.kind === 'owner' && row.inbound !== true) ? 'risk' : 'watch'} label={countLabel((briefing.authorities || []).length, 'found', 'found')} /> : null} />
        {(briefing.authorities || []).length ? <ul className={styles.list}>
          {(briefing.authorities || []).map(row => <li key={row.kind + row.account + (row.signature || '')} className="pot-row">
            <b className={styles.tokenName}>{row.text}</b>
            <div className={styles.rowActions}>
              <StatusPill tone={row.kind === 'owner' && row.inbound !== true ? 'red' : 'amber'} />
              <a className="pot-link" href={row.href} {...external}>Evidence</a>
            </div>
          </li>)}
        </ul> : sectionLine('authorities')}
        {briefing.authorityStatus === 'partial' && (briefing.authorities || []).length ? <p>Checked newest {briefing.accountsChecked} accounts</p> : null}
      </Card>
      <Card>
        <CardHead title="Fake and impersonation tokens" aside={fakes.length ? <Pill tone="risk" label={countLabel(fakes.length, 'found', 'found')} /> : null} />
        {fakes.length ? <ul className={styles.list}>{fakes.map(row => <li key={row.mint} className="pot-row">
          {tokenTitle(row)}
          {row.impersonation?.text ? <span className={styles.sentence}>{row.impersonation.text}</span> : null}
          <div className={styles.rowActions}>
            <StatusPill tone="red" />
            <a className="pot-link" href={'/t/' + row.mint}>Full token check</a>
          </div>
        </li>)}</ul> : sectionLine('fakes')}
      </Card>
      <div className={styles.span}>
        <button type="button" className="pot-btn pot-btn--brand" onClick={() => { setBriefing(null); setAddress(''); setDraft(''); }}>Check another wallet</button>
        {card ? <a className="pot-btn" href={card} {...external}>Share this briefing</a> : null}
      </div>
      {checks.length ? <p className="pot-sr">{countLabel(checks.length, 'check', 'checks')}</p> : null}
      </div>}
    </div> : null}
  </section>;
}
