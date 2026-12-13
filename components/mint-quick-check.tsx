'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import MintMarketSnapshot, { type PoolIdentity, type PoolPartial, type Snapshot } from './mint-market-snapshot';
import LiveLaunchReceipt from './live-launch-receipt';
import MintXMentions, { XSpotlight, type Mentions } from './mint-x-mentions';
import TrendingExample, { type TrendingSelection } from './trending-example';
import { openWalletPicker } from './wallet-picker';
import MarketDepth, { DepthChart, DepthPools, DepthTrades, useMarketDepth } from './market-depth';
import { ApiCaption, useShowApi } from '@/lib/proof/api-sources.mjs';
import TokenFirstLook, { GtScoreCard } from './token-first-look';
import { BarStrip, Card, CardHead, Icon, Pill } from './ui/pot';
import HolderMap from './holder-map';
import { chainFromEvidence, compareClaims } from '@/lib/proof/claim-chain.mjs';
import { bindExampleGate } from '@/lib/proof/example-gate.mjs';
import { demoCapacityMessage, launchIsRecent, launchWindowModel, plainReading, READING_ADVICE, readingFacts } from '@/lib/proof/scanner-summary.mjs';
import { mintFromQuery } from '@/lib/proof/token-search.mjs';
import { lpIsChecked } from '@/lib/proof/lp-checked.mjs';
import { ageLabel, presentHero } from '@/lib/proof/readout.mjs';
import { alignVerdict, developerHoldingFromInfo, identityFigures, safetyCells, sourceDisagreements, uiSupply, verdictPresentation } from '@/lib/proof/token-page.mjs';
import { COINGECKO_CREDIT, GECKOTERMINAL_CREDIT } from '@/lib/proof/token-info.mjs';
import { clusterAsOfLabel } from '@/lib/proof/holder-cluster.mjs';
import { coverageWithLp, isMintAddress, mintQuickSearchUrl, verdictReceiptMint, visibleMintFact } from '@/lib/proof/mint-quick-check.mjs';
import { mintHeader } from '@/lib/proof/mint-header.mjs';
import { shillTiming } from '@/lib/proof/shill-timing.mjs';
import { exampleReading, showSavedExample } from '@/lib/proof/example-reading.mjs';
import styles from './mint-quick-check.module.css';

type Fact = { id?: string; alert: boolean; level?: string; title: string; detail: string; source: string; href: string; links?: string[]; asOf?: string; slot: number | null; api?: string };
type Explanation = { source: 'grok' | 'template'; sentences: { text: string; factIds: string[] }[]; facts?: { id: string; href: string | null }[] };
type MintAccount = {
  program: 'spl' | 'token-2022'; decimals: number | null; supply: string | null;
  mintAuthority: string | null; freezeAuthority: string | null;
  metadata: { name: string | null; symbol: string | null } | null;
};
type Checked = { kind: 'checked'; checkedAt: string; facts: Fact[]; coverage: string[]; account?: MintAccount };
const messages: Record<string, string> = {
  invalid: 'Enter the full Solana mint address, not the token name or ticker.',
  missing: 'No account was found at that address in the finalized Solana read.',
  'not-mint': 'That address is not a Solana token mint. Try the token’s mint address.',
  limited: 'Too many checks in a short time. Wait a minute and try again.',
  unavailable: 'Solana data is unavailable right now. No conclusion was reached.',
  busy: 'This mint is already being checked. Try again in a few seconds.',
  signin: 'Your private site session may have expired. Reload to sign in again.',
};

function isChecked(value: unknown): value is Checked {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<Checked>;
  return data.kind === 'checked' && typeof data.checkedAt === 'string' &&
    Number.isFinite(Date.parse(data.checkedAt)) && Array.isArray(data.coverage) &&
    data.coverage.every(item => typeof item === 'string') &&
    Array.isArray(data.facts) && data.facts.length > 0 && data.facts.every(visibleMintFact);
}

const WSOL = 'So11111111111111111111111111111111111111112';

function proofHrefs(row: { href?: string | null; links?: string[] | null }) {
  return Array.isArray(row.links) && row.links.length ? row.links : row.href ? [row.href] : [];
}

function asOfText(title: string, iso?: string | null) {
  const clock = clusterAsOfLabel(iso);
  const suffix = clock ? ' as of ' + clock : '';
  if (!clock || !iso || !title.endsWith(suffix)) return title;
  return <>{title.slice(0, -clock.length)}<time dateTime={iso} title={iso}>{clock}</time></>;
}

function Evidence({ fact }: { fact: Fact }) {
  const slot = typeof fact.slot === 'number' && fact.slot > 0 ? fact.slot : null;
  const links = proofHrefs(fact);
  return <>
    <a href={fact.href} target="_blank" rel="noopener noreferrer">{fact.source}</a>
    {links.length > 1 ? links.map(href => <a key={href} href={href} target="_blank" rel="noopener noreferrer"> Account ↗</a>) : null}
    {slot ? <small> · Finalized slot {slot.toLocaleString('en-US')}</small> : null}
    {fact.api ? <small> · {fact.api}</small> : null}
    <details className={styles.why}><summary>Why?</summary><p>{fact.detail}</p></details>
  </>;
}

function ExplanationBlock({ explanation }: { explanation: Explanation | null }) {
  if (!explanation?.sentences.length) return null;
  return <details className={styles.why}>
    <summary>Why? Explanation. This does not change the reading.</summary>
    {explanation.sentences.map(sentence => <p key={sentence.text}>{sentence.text}{' '}
      {sentence.factIds.map(id => {
        const href = explanation.facts?.find(fact => fact.id === id)?.href;
        return href ? <a key={id} href={href} target="_blank" rel="noopener noreferrer">{id} ↗</a> : <span key={id}>{id}</span>;
      })}
    </p>)}
  </details>;
}

function ClaimNotes({ facts, lp, receipt, mentions }: {
  facts?: Fact[];
  lp?: Snapshot['lp'];
  receipt: { kind?: string; creator?: string | null; launch?: { signature: string }; buyers?: { wallet: string; buy: { signature: string; time?: string | null }; laterSale: { signature: string } | null }[] } | null;
  mentions: Mentions | null;
}) {
  const posts = (mentions?.matches ?? []).map(post => ({
    url: 'https://x.com/i/web/status/' + post.id,
    createdAt: post.createdAt,
    claims: post.claims,
  }));
  const rows = compareClaims(posts, chainFromEvidence({ facts, lp, receipt: receipt?.kind === 'receipt' ? receipt : null })) as Array<{ claim: string; chain: string; postUrl: string; evidenceHref: string | null; status?: string }>;
  const timing = posts.flatMap(post => {
    const row = shillTiming(post, receipt?.buyers);
    return row ? [row] : [];
  }).slice(0, 3);
  if (!rows.length && !timing.length) return null;
  return <div className="pot-claims">
    {rows.map(row => {
      const tone = row.status === 'match' ? 'safe' : row.status === 'mismatch' ? 'risk' : 'idle';
      const word = row.status === 'match' ? 'Matches' : row.status === 'mismatch' ? 'Differs' : 'Not checked';
      return <div key={row.postUrl + row.claim} className="pot-claim" data-tone={tone} data-status={row.status || 'unchecked'}>
        <div className="pot-claim__top"><span className="pot-eyebrow">Claim</span><Pill tone={tone} label={word} /></div>
        <div className="pot-claim__pair">
          <div className="pot-claim__side"><span>Project says</span><b>{row.claim}</b></div>
          <div className="pot-claim__side"><span>Chain shows</span><b>{row.chain}</b></div>
        </div>
        <small><a href={row.postUrl} target="_blank" rel="noopener noreferrer">Post</a>
          {row.evidenceHref ? <> <a href={row.evidenceHref} target="_blank" rel="noopener noreferrer">{row.evidenceHref.includes('/tx/') ? 'Tx' : 'Evidence'}</a></> : null}
        </small>
      </div>;
    })}
    {timing.map(row => <p key={row.postUrl + row.line}>{row.line}.{' '}
      <a href={row.postUrl} target="_blank" rel="noopener noreferrer">Post ↗</a>
      {row.buys.map(buy => <a key={buy.href} href={buy.href} target="_blank" rel="noopener noreferrer"> Tx ↗</a>)}
    </p>)}
  </div>;
}

function rememberMint(mint: string) {
  if (window.location.pathname === '/t/' + mint) return;
  replaceMintSearchUrl(mint);
}

function replaceMintSearchUrl(mint = '') {
  const { pathname, search, hash } = window.location;
  const next = mintQuickSearchUrl({ pathname, search, hash }, mint);
  if (pathname + search + hash !== next) window.history.replaceState(window.history.state, '', next);
}

type TokenInfo = {
  kind: 'info'; name: string | null; symbol: string | null; imageUrl: string | null;
  holders: { count: number; lastUpdated: string; top10: number | null } | null;
  categories?: string[]; socials?: { label: string; url: string }[];
  gtScore: number | null; gtDetails: Record<string, number>; endpoint: string; fetchedAt: string; cacheAgeSec: number;
  attribution?: string; sourceUrl?: string; tier?: string; plan?: string; gtVerified?: boolean;
  twitterHandle?: string | null; website?: string | null; telegram?: string | null; discord?: string | null;
  launchpad?: { completedAt?: string | null } | null;
  mintAuthority: 'yes' | 'no' | null; freezeAuthority: 'yes' | 'no' | null; developerHolding: number | null; developerAddress?: string | null;
};
type HolderRow = { address: string; owner: string; percent: number; type: string; display: string | null; href: string };
type SearchHit = { mint: string; pool: string; name: string; symbol: string; liquidityUsd: number; poolCreatedAt: string; listed?: boolean };

export default function MintQuickCheck({ featured = false, initialMint = '', showApi = false, xSignIn = false, xHandle = '' }: { featured?: boolean; initialMint?: string; showApi?: boolean; xSignIn?: boolean; xHandle?: string }) {
  const [input, setInput] = useState(initialMint);
  const [checkedMint, setCheckedMint] = useState('');
  const depthState = useMarketDepth(featured ? checkedMint : null);
  const [receiptCleared, setReceiptCleared] = useState(false);
  const [selected, setSelected] = useState<TrendingSelection | null>(null);
  const [result, setResult] = useState<Checked | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [market, setMarket] = useState<Snapshot | null>(null);
  const [poolIdentity, setPoolIdentity] = useState<PoolIdentity | null>(null);
  const [poolPartials, setPoolPartials] = useState<PoolPartial[]>([]);
  const [marketDone, setMarketDone] = useState(false);
  const [social, setSocial] = useState<Mentions | null>(null);
  const [socialDone, setSocialDone] = useState(false);
  const [launchDone, setLaunchDone] = useState(false);
  const [bundle, setBundle] = useState<{ title: string; href: string; alert: boolean; launchWindow?: boolean; createdAt?: string } | null>(null);
  const [creatorHold, setCreatorHold] = useState<{ amountText: string; href: string; slot: number; unavailable?: string } | null>(null);
  const [apiOn, setApiOn] = useState(showApi);
  const [apiLabels, toggleApiLabels] = useShowApi();
  const [info, setInfo] = useState<TokenInfo | null>(null);
  const [infoNote, setInfoNote] = useState('');
  const [holders, setHolders] = useState<{ rows: HolderRow[]; links: { from: string; to: string; href: string; label: string }[]; linksChecked: number; linksSampled: number; rawTop10: number; excludedTop10: number; endpoint: string; fetchedAt: string; cacheAgeSec: number } | null>(null);
  const [holderNote, setHolderNote] = useState('');
  const [matches, setMatches] = useState<SearchHit[] | null>(null);
  const [sharedTicker, setSharedTicker] = useState(false);
  const [receipt, setReceipt] = useState<{
    id?: string; creator?: string | null; kind?: string; createdAt?: string;
    launch?: { signature: string; slot: number };
    buyers?: { wallet: string; buy: { signature: string; time?: string | null }; laterSale: { signature: string } | null }[];
    slotBuys?: number[] | null;
  } | null>(null);
  const [example, setExample] = useState<ReturnType<typeof exampleReading>>(null);
  const [trending, setTrending] = useState<'pending' | 'ready' | 'unavailable'>('pending');
  const [explanation, setExplanation] = useState<Explanation | null>(null);
  const [depthOpen, setDepthOpen] = useState(false);
  const updateMarket = useCallback((value: Snapshot | null, identity: PoolIdentity | null = null, partials: PoolPartial[] = []) => {
    setMarket(value);
    setPoolIdentity(identity);
    setPoolPartials(partials);
    setMarketDone(true);
  }, []);
  const updateSocial = useCallback((value: Mentions | null) => { setSocial(value); setSocialDone(true); }, []);
  const completeLaunch = useCallback(() => setLaunchDone(true), []);
  const active = featured && Boolean(checkedMint);
  const savedExample = featured && !active ? showSavedExample(example, trending) : null;
  const receiptMint = verdictReceiptMint(checkedMint, initialMint, receiptCleared);
  const sourcesReading = busy || !marketDone || !launchDone;
  const resultsHeading = useRef<HTMLHeadingElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  const explainedKey = useRef('');
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (active) resultsHeading.current?.focus({ preventScroll: true });
  }, [active]);
  useEffect(() => {
    if (!featured || typeof matchMedia !== 'function') return undefined;
    const media = matchMedia('(min-width:1024px)');
    let current: AbortController | null = null;
    const stop = bindExampleGate(media, (matches: boolean) => {
      current?.abort();
      current = new AbortController();
      const signal = current.signal;
      if (!matches) { setExample(null); return; }
      void fetch('/api/mint-investigation?report=abr', { signal, cache: 'no-store' }).then(async response => {
        const data: unknown = await response.json();
        if (!signal.aborted) setExample(response.ok ? exampleReading(data) : null);
      }).catch(() => { if (!signal.aborted) setExample(null); });
    });
    return () => {
      current?.abort();
      stop();
    };
  }, [featured]);
  const started = useRef(false);
  useEffect(() => {
    if (!initialMint || started.current) return;
    started.current = true;
    void check(initialMint);
  }, [initialMint]);
  useEffect(() => {
    if (problem && !result) {
      setMarketDone(true);
      setSocialDone(true);
      setLaunchDone(true);
    }
  }, [problem, result]);

  function reset() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setCheckedMint('');
    setReceiptCleared(true);
    setResult(null);
    setProblem('');
    setSelected(null);
    setPoolIdentity(null);
    setPoolPartials([]);
    setCreatorHold(null);
    setInfo(null);
    setInfoNote('');
    setHolders(null);
    setHolderNote('');
    setMatches(null);
    setInput('');
    replaceMintSearchUrl();
    requestAnimationFrame(() => document.getElementById('quick-mint-address')?.focus());
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = input.trim();
    const mint = mintFromQuery(raw);
    if (mint) { void check(mint); return; }
    void search(raw);
  }

  async function search(query: string) {
    setMatches(null);
    setSharedTicker(false);
    if (!/^[A-Za-z0-9][A-Za-z0-9 .$-]{0,31}$/.test(query)) { setProblem(messages.invalid); return; }
    setProblem('');
    try {
      const response = await fetch('/api/token-search?q=' + encodeURIComponent(query), { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const data: unknown = await response.json();
      if (response.ok && data && typeof data === 'object' && 'kind' in data && data.kind === 'matches' && Array.isArray((data as { candidates?: unknown }).candidates)) {
        const body = data as { candidates?: SearchHit[]; sharedTicker?: boolean };
        const rows = (body.candidates || []).filter(row => row && typeof row.mint === 'string');
        setMatches(rows);
        setSharedTicker(Boolean(body.sharedTicker));
        if (!rows.length) setProblem('No Solana pool matched that name.');
        return;
      }
      setProblem('Search source unavailable.');
    } catch {
      setProblem('Search source unavailable.');
    }
  }

  function toggleApi() {
    const next = !apiOn;
    setApiOn(next);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('api', '1');
    else url.searchParams.delete('api');
    window.history.replaceState(window.history.state, '', url.pathname + url.search);
  }

  async function check(mint: string, picked: TrendingSelection | null = null) {
    if (pending.current) return;
    setProblem('');
    setResult(null);
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) { setProblem(messages.invalid); return; }
    const controller = new AbortController();
    pending.current = controller;
    setMarket(null);
    setPoolIdentity(null);
    setPoolPartials([]);
    setMarketDone(false);
    setSocial(null);
    setSocialDone(false);
    setLaunchDone(false);
    setBundle(null);
    setCreatorHold(null);
    setInfo(null);
    setInfoNote('');
    setHolders(null);
    setHolderNote('');
    setMatches(null);
    setDepthOpen(false);
    setReceipt(null);
    setExplanation(null);
    explainedKey.current = '';
    setCheckedMint(mint);
    setSelected(picked);
    rememberMint(mint);
    setBusy(true);
    try {
      const response = await fetch('/api/mint-quick-check?mint=' + encodeURIComponent(mint), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        cache: 'no-store',
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403 || response.redirected) {
        setProblem(messages.signin);
        return;
      }
      const data: unknown = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && isChecked(data)) setResult(data);
      else {
        const kind = data && typeof data === 'object' && 'kind' in data ? data.kind : '';
        const minutes = data && typeof data === 'object' && 'retryMinutes' in data ? Number(data.retryMinutes) : 1;
        const sourceDown = data && typeof data === 'object' && 'unavailable' in data && data.unavailable === 'source unavailable';
        setProblem(sourceDown ? 'source unavailable' : kind === 'limited' ? demoCapacityMessage(minutes) : typeof kind === 'string' && Object.hasOwn(messages, kind) ? messages[kind] : messages.unavailable);
      }
    } catch {
      if (!controller.signal.aborted) setProblem(messages.unavailable);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pending.current === controller) pending.current = null;
    }
  }

  useEffect(() => {
    if (!checkedMint) return;
    const stop = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/token-info?mint=' + encodeURIComponent(checkedMint), { cache: 'no-store', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]) });
        const data: unknown = await response.json();
        if (stop.signal.aborted) return;
        if (response.ok && data && typeof data === 'object' && (data as { kind?: string }).kind === 'info') setInfo(data as TokenInfo);
        else setInfoNote('CoinGecko token info is unavailable.');
      } catch {
        if (!stop.signal.aborted) setInfoNote('CoinGecko token info is unavailable.');
      }
      try {
        const response = await fetch('/api/holders?mint=' + encodeURIComponent(checkedMint), { cache: 'no-store', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]) });
        const data: unknown = await response.json();
        if (stop.signal.aborted) return;
        if (response.ok && data && typeof data === 'object' && (data as { kind?: string }).kind === 'holders' && Array.isArray((data as { rows?: unknown }).rows)) setHolders(data as NonNullable<typeof holders>);
        else setHolderNote('CoinGecko top holders are unavailable.');
      } catch {
        if (!stop.signal.aborted) setHolderNote('CoinGecko top holders are unavailable.');
      }
    }
    void load();
    return () => stop.abort();
  }, [checkedMint]);
  useEffect(() => {
    if (!result || !checkedMint || !launchDone) return;
    const receiptId = receipt?.id && /^[0-9a-f]{64}$/.test(receipt.id) ? receipt.id : '';
    const key = checkedMint + ':' + receiptId;
    if (explainedKey.current === key) return;
    explainedKey.current = key;
    const controller = new AbortController();
    const query = '/api/explain?mint=' + encodeURIComponent(checkedMint) + (receiptId ? '&receipt=' + receiptId : '');
    void fetch(query, { signal: controller.signal, cache: 'no-store' }).then(async response => {
      const data: unknown = await response.json();
      if (controller.signal.aborted || !response.ok || !data || typeof data !== 'object') return;
      const body = data as Partial<Explanation>;
      if (response.status === 429 || (body.source !== 'grok' && body.source !== 'template') || !Array.isArray(body.sentences) || body.sentences.length === 0) {
        setExplanation(null);
        return;
      }
      const sentences = body.sentences.filter(row => row && typeof row.text === 'string' && Array.isArray(row.factIds) &&
        row.factIds.every(id => typeof id === 'string'));
      if (!sentences.length) { setExplanation(null); return; }
      setExplanation({ source: body.source, sentences, facts: Array.isArray(body.facts) ? body.facts : [] });
    }).catch(() => { if (!controller.signal.aborted) setExplanation(null); });
    return () => controller.abort();
  }, [result, checkedMint, launchDone, receipt?.id]);
  useEffect(() => {
    if (!featured && result) setLaunchDone(true);
  }, [featured, result]);
  const accountMissing = problem === messages.missing;
  const reading = plainReading(readingFacts({ facts: result?.facts, lp: market?.lp, bundle, receipt }).map(fact => (
    fact.alert && /creation slot|first slots|opening buy/i.test(fact.title || '') ? { ...fact, launchWindow: true } : fact
  )), { launchedAt: bundle?.createdAt || receipt?.createdAt, now: Date.now() });
  const cells = safetyCells({
    facts: result?.facts || [],
    checked: Boolean(result),
    lp: market?.lp,
    symbol: info?.symbol || '',
    holderCount: info?.holders?.count,
    holderApi: info ? info.endpoint + ' · fetched ' + info.fetchedAt + ' · cache age ' + info.cacheAgeSec + 's' : null,
    topShare: result?.facts.some(fact => fact.id === 'holder-top' || fact.source === 'Solana token holders') ? null : info?.holders?.top10,
    topShareHref: info?.sourceUrl || null,
    topShareApi: info ? info.endpoint + ' · fetched ' + info.fetchedAt + ' · cache age ' + info.cacheAgeSec + 's' : null,
    recent: bundle?.createdAt ? launchIsRecent(bundle.createdAt) : false,
    holding: creatorHold?.amountText
      ? { ...creatorHold, supplyUi: uiSupply(result?.account?.supply, result?.account?.decimals) }
      : developerHoldingFromInfo(info),
    launch: bundle?.createdAt ? { recent: launchIsRecent(bundle.createdAt), title: bundle.title, href: bundle.href, createdAt: bundle.createdAt, alert: bundle.alert === true } : null,
  });
  const aligned = result ? alignVerdict(reading.headline, cells, market?.lp, { countLp: marketDone, unreadPool: poolPartials.length > 0, partials: poolPartials }) : null;
  const shownHeadline = aligned ? aligned.headline : busy ? 'Reading finalized Solana data…' : accountMissing ? 'No account was found' : 'Mint finding unavailable';
  const shownVerdict = aligned ? aligned.pill : verdictPresentation(shownHeadline);
  const hero = aligned ? (aligned.hero || presentHero(reading.heroFigure, aligned.headline, aligned.failedCount)) : null;
  const strip = heroStrip(market?.lp, receipt);
  const lead = result && (result.facts.find(fact => fact.alert) || result.facts[0]);
  const concentration = result?.facts.find(fact => fact.source === 'Solana token holders');
  const other = result?.facts.filter(fact => fact !== lead && fact !== concentration) ?? [];
  return <section className={featured ? styles.landing + ' pot-cockpit' : styles.check} aria-labelledby="mint-check-heading">
    <div className={savedExample ? 'pot-home-split' : undefined}>
    <div>
    <header hidden={active} className={featured ? undefined : styles.hero}>
      {featured ? <div className="pot-home">
        <span className="pot-eyebrow" style={{ color: 'var(--pot-brand-500)' }}>Solana token investigation</span>
        <h1 id="mint-check-heading">Check a Solana token <span style={{ color: 'var(--pot-text-3)' }}>before you buy it.</span></h1>
        <p className="pot-hero__sub" style={{ fontSize: '1rem' }}>Paste a mint, a name or a ticker. You get one verdict, the checks behind it and a receipt for every number.</p>
        <div className="pot-seg" role="group" aria-label="Check">
          <button type="button" aria-pressed="true">Token check</button>
          <a href="/wallet">Wallet health</a>
        </div>
      </div> : <>
        <span className={styles.eyebrow}>SOLANA · QUICK CHECK</span>
        <h1 id="mint-check-heading">Check a token</h1>
        <p>See what the chain confirms before you dig deeper.</p>
      </>}
    </header>
    <form hidden={active} className={featured ? 'pot-search' : styles.form} onSubmit={submit}>
      {featured ? <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg> : <label htmlFor="quick-mint-address">Solana mint address</label>}
      {featured ? <>
        <input id="quick-mint-address" value={input} onChange={event => setInput(event.target.value)}
          placeholder="Mint, name or ticker" maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-label="Solana mint address, name or ticker" />
        <button type="submit" className="pot-btn pot-btn--brand" style={{ minHeight: 44 }} disabled={busy}>{busy ? 'Checking…' : 'Check'}</button>
      </> : <div>
        <input id="quick-mint-address" value={input} onChange={event => setInput(event.target.value)}
          placeholder="Paste the mint address" maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        <button type="submit" className="primary-button" disabled={busy}>{busy ? 'Checking…' : 'Check token'}</button>
      </div>}
    </form>
    {featured && !active ? <nav className="pot-demos" aria-label="Try a mint">
      {([['JUP', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'], ['SOL', 'So11111111111111111111111111111111111111112'], ['USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v']] as const).map(([label, mint]) => <a key={mint} href={'/?mint=' + mint} onClick={event => { event.preventDefault(); setInput(mint); void check(mint); }}>{label}</a>)}
    </nav> : null}
    {featured && !active ? <div className="pot-trending"><TrendingExample disabled={busy} onStatus={setTrending} onCheck={picked => {
      setInput(picked.mint);
      void check(picked.mint, picked);
    }} /></div> : null}
    </div>
    {savedExample ? <ExampleCard reading={savedExample} /> : null}
    </div>
    {receiptMint && !active ? <p className="pot-credit"><a className="pot-link" href={'/receipt/' + receiptMint}>Verdict receipt</a></p> : null}
    {matches && matches.length > 0 && <ul className={styles.matches}>
      {sharedTicker && <li>More than one token uses this ticker. Pick the mint you mean.</li>}
      {matches.filter(row => isMintAddress(row.mint)).map(row => <li key={row.pool}><a href={'/t/' + row.mint}>
        {row.symbol || row.name} {row.mint.slice(0, 4)}…{row.mint.slice(-4)} · ${Math.round(row.liquidityUsd).toLocaleString('en-US')} liquidity · {ageLabel(row.poolCreatedAt) || row.poolCreatedAt.slice(0, 10)}
        {row.listed ? ' · CoinGecko listed' : ''}
      </a></li>)}
    </ul>}
    <div aria-live="polite">
      {!featured && busy && <p className={styles.meta}>Reading finalized Solana records…</p>}
      {!active && problem && <p className={styles.problem}>{problem}</p>}
      {active && <article className={styles.investigation + (featured ? ' pot-terminal' : '')} aria-label="Mint check result">
        <h2 ref={resultsHeading} tabIndex={-1} className="pot-sr">Token check result</h2>
        {featured ? <div className="pot-command">
          {(busy || !marketDone || !launchDone) ? <p className="pot-live" role="status"><span className="pot-live__dot" aria-hidden="true" />{!result ? 'Reading the mint account' : !marketDone ? 'Reading the pool' : 'Reading launch evidence'}</p> : <span className="pot-command__ready">Checked</span>}
          <button type="button" className="pot-btn pot-btn--sm" onClick={reset}>New search</button>
          {receiptMint ? <a className="pot-btn pot-btn--sm" href={'/receipt/' + receiptMint}>Verdict receipt</a> : null}
        </div> : null}
        {!featured && <div className={styles.caseHeader}>
          <a href={'https://solscan.io/token/' + checkedMint} target="_blank" rel="noopener noreferrer" aria-label="View exact mint on Solscan">
            <code>{checkedMint.slice(0, 8)}…{checkedMint.slice(-6)}</code> ↗
          </a>
          <button type="button" className={styles.marketButton} onClick={reset}>New search</button>
        </div>}
        <TokenFirstLook
          mint={checkedMint}
          header={mintHeader({
            mint: checkedMint,
            chain: result?.account || (problem === 'source unavailable' ? { unavailable: true } : null),
            info: info ? { ...info, kind: 'info' } : infoNote ? { kind: 'unavailable' } : null,
            created: receipt?.createdAt ? { at: receipt.createdAt, source: 'chain' } : null,
            checkedAt: result?.checkedAt,
          })}
          name={info?.name || selected?.name || ''}
          symbol={info?.symbol || selected?.symbol || ''}
          imageUrl={info?.imageUrl || null}
          initials={(info?.symbol || selected?.symbol || '').slice(0, 2)}
          figures={identityFigures({
            mint: checkedMint,
            market,
            identity: poolIdentity,
            supplyUi: uiSupply(result?.account?.supply, result?.account?.decimals),
            holderCount: info?.holders?.count,
            holderEndpoint: info?.endpoint,
            holderFetchedAt: info?.fetchedAt,
            holderCacheAge: info?.cacheAgeSec,
            holderCredit: info?.attribution || COINGECKO_CREDIT,
            partials: poolPartials,
          })}
          coverage={coverageWithLp(result?.coverage, market?.lp)}
          headline={shownHeadline}
          verdictTone={shownVerdict.tone}
          verdictLabel={shownVerdict.label}
          hideSentence={shownVerdict.hideSentence}
          hero={hero}
          strip={strip}
          split={holders && Number.isFinite(holders.rawTop10) && Number.isFinite(holders.excludedTop10) && holders.rawTop10 >= holders.excludedTop10 ? { wallets: holders.excludedTop10, programs: Math.round((holders.rawTop10 - holders.excludedTop10) * 100) / 100 } : null}
          checkedAt={result?.checkedAt}
          reasons={result ? reading.reasons : []}
          advice={result ? READING_ADVICE : ''}
          cells={cells}
          apiOn={apiOn}
          onToggle={toggleApi}
          labelsOn={apiLabels}
          onLabelsToggle={toggleApiLabels}
          disagreements={sourceDisagreements({ facts: result?.facts || [], info }).map(row => ({ ...row, status: 'mismatch' }))}
          gt={info?.gtScore != null ? { score: info.gtScore, details: info.gtDetails, api: info.endpoint + ' · fetched ' + info.fetchedAt + ' · cache age ' + info.cacheAgeSec + 's', attribution: info.attribution, sourceUrl: info.sourceUrl, fetchedAt: info.fetchedAt, provider: info.attribution === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko' } : null}
          spotlight={featured && checkedMint ? <XSpotlight mint={checkedMint} onComplete={updateSocial} /> : null}
          chart={featured && result ? <DepthChart depth={depthState.depth} windowKey={depthState.windowKey} setWindowKey={depthState.setWindowKey} pool={market?.pool} wsol={checkedMint === WSOL} labelsOn={apiLabels} /> : null}
          lower={featured && result ? <>
            <div className="pot-cols pot-cols--6-6 pot-depth-split">
              <DepthPools depth={depthState.depth} pool={market?.pool} wsol={checkedMint === WSOL} labelsOn={apiLabels} />
              <DepthTrades depth={depthState.depth} labelsOn={apiLabels} />
            </div>
            {holders ? <HolderMap rows={holders.rows} links={holders.links} linksChecked={holders.linksChecked} linksSampled={holders.linksSampled} rawTop10={holders.rawTop10} excludedTop10={holders.excludedTop10} api={apiOn ? holders.endpoint + ' · fetched ' + holders.fetchedAt + ' · cache age ' + holders.cacheAgeSec + 's' : null} labelsOn={apiLabels} provider={holders.endpoint.includes('/onchain/') ? 'CoinGecko' : 'GeckoTerminal'} asOf={holders.fetchedAt} aside={info?.gtScore != null ? <GtScoreCard gt={{ score: info.gtScore, details: info.gtDetails, api: info.endpoint + ' · fetched ' + info.fetchedAt + ' · cache age ' + info.cacheAgeSec + 's', attribution: info.attribution, sourceUrl: info.sourceUrl, fetchedAt: info.fetchedAt, provider: info.attribution === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko' }} labelsOn={apiLabels} /> : null} /> : null}
          </> : null}
        />
        {!featured && info?.holders ? <p className={styles.meta}>Holder count {info.holders.count.toLocaleString('en-US')} as of <time dateTime={info.holders.lastUpdated}>{info.holders.lastUpdated}</time>{info.holders.top10 !== null ? ' · top 10 ' + info.holders.top10.toFixed(2) + '%' : ''}. <a href={info.sourceUrl || 'https://www.coingecko.com/en/api'} target="_blank" rel="noopener noreferrer">{info.attribution || COINGECKO_CREDIT}</a><ApiCaption on={apiLabels} figureKey="holders" provider={info.attribution === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko'} asOf={info.holders.lastUpdated} />{info.holders.top10 !== null ? <ApiCaption on={apiLabels} figureKey="holders" provider={info.attribution === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko'} asOf={info.holders.lastUpdated} /> : null}</p> : !featured && infoNote ? <p>{infoNote}</p> : null}
        {!featured && info?.categories?.length ? <p className={styles.meta}>Categories · {info.categories.join(' · ')}</p> : null}
        {problem && !accountMissing && <span className={styles.meta}>{problem}</span>}
        {accountMissing && <span className={styles.meta}>{messages.missing}</span>}

        {!featured && <ExplanationBlock explanation={explanation} />}
        {result && <LiveLaunchReceipt key={checkedMint + '-launch'} mint={checkedMint} symbol={info?.symbol || ''} auto compact silent={featured} onComplete={completeLaunch} onSignal={setBundle} onHolding={setCreatorHold} onReceipt={setReceipt} />}
        {featured && receipt?.createdAt ? <LaunchWindow createdAt={receipt.createdAt} signature={receipt.launch?.signature} slot={receipt.launch?.slot} slotBuys={receipt.slotBuys} /> : null}
        {receipt ? <CreatorFunding value={(receipt as { creatorFunding?: unknown }).creatorFunding} /> : null}
        {!featured && accountMissing && <p className={styles.meta}>No mint account was found, so launch evidence was not requested.</p>}

        {featured && result ? <div hidden><MintMarketSnapshot key={checkedMint} mint={checkedMint} auto onComplete={updateMarket} /></div> : null}
        {featured ? <button type="button" className="pot-btn" style={{ width: '100%', justifyContent: 'space-between' }} aria-pressed={apiOn} onClick={toggleApi}>Sources for every figure</button> : null}
        {!featured && <p className={styles.caseStatus} role="status">{sourcesReading ? 'Investigating · Reading chain and market' : 'Investigation complete · See sources and coverage below'}</p>}
        {!featured && <div className={styles.caseDetails}>
          <details open><summary><span>Holders</span><small>{result ? result.facts.length + ' verified checks' : busy ? 'Reading…' : 'Holder source unavailable'}</small></summary>
            <ul>{result?.facts.map(fact => <li key={fact.title}><strong>{asOfText(fact.title, fact.asOf)}</strong><Evidence fact={fact} /></li>)}</ul>
            <ul className={styles.meta}>{result?.coverage.filter(item => !item.startsWith('Launch funding')).map(item => <li key={item}>{item}</li>)}</ul>
            <details className={styles.why}><summary>Why?</summary><p>Warnings come from observed on-chain checks. Confidence counts verified mint settings, holder data from the same slot, and a cited launch transaction.</p></details>
            {holders ? <HolderMap rows={holders.rows} links={holders.links} linksChecked={holders.linksChecked} linksSampled={holders.linksSampled} rawTop10={holders.rawTop10} excludedTop10={holders.excludedTop10} api={apiOn ? holders.endpoint + ' · fetched ' + holders.fetchedAt + ' · cache age ' + holders.cacheAgeSec + 's' : null} labelsOn={apiLabels} provider={holders.endpoint.includes('/onchain/') ? 'CoinGecko' : 'GeckoTerminal'} asOf={holders.fetchedAt} /> : holderNote ? <p>{holderNote}</p> : null}
          </details>
          <details><summary><span>Security</span><small>Authorities, LP, and launch buys</small></summary>
            <ul>{result?.facts.filter(fact => fact.alert || /expected for|non-transferable|frozen|close authority|Confidential|paused/i.test(fact.title)).map(fact => <li key={fact.title}><strong>{asOfText(fact.title, fact.asOf)}</strong><Evidence fact={fact} /></li>)}</ul>
            {market?.lp?.unavailable ? <p>LP lock: source unavailable</p> : market?.lp ? <p>{market.lp.reason}{market.lp.href ? <> <a href={market.lp.href} target="_blank" rel="noopener noreferrer">Evidence ↗</a></> : null}</p> : null}
          </details>
          <details open><summary><span>Market</span><small>{market ? market.source + ' · Pool snapshot' : marketDone ? selected ? 'Trending sample' : 'Market source unavailable' : 'Reading…'}</small></summary>
            {selected && <p className={styles.meta}>Top-line market data: <a href={'https://www.geckoterminal.com/solana/pools/' + selected.pool} target="_blank" rel="noopener noreferrer">{selected.source} pool ↗</a>{' · '}<time dateTime={new Date(selected.observedAt).toISOString()}>{new Date(selected.observedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</time></p>}
            {result && <MintMarketSnapshot key={checkedMint} mint={checkedMint} auto onComplete={updateMarket} />}
            <details onToggle={event => { if (event.currentTarget.open) setDepthOpen(true); }}>
              <summary>Price, pools, and trades</summary>
              {depthOpen && result ? <MarketDepth mint={checkedMint} pool={market?.pool} wsol={checkedMint === WSOL} labelsOn={apiLabels} /> : null}
            </details>
          </details>
          <details><summary><span>Social</span><small>{social ? social.matches.length + (social.partial ? ' matches · Sample' : ' exact matches') : socialDone ? 'Not available' : 'On demand'}</small></summary>
            {result && <MintXMentions key={checkedMint + '-x'} mint={checkedMint} onComplete={updateSocial} />}
            <ClaimNotes facts={result?.facts} lp={market?.lp} receipt={receipt} mentions={social} />
          </details>
          <details>
            <summary>How this reading is made</summary>
            <p>One reading. Two or more concern facts is high concern. One concern, or a watch, is some concerns. Expected issuer powers do not raise it. Early-block buyers count only in the first 7 days after launch. The thresholds are in the methodology note shipped with this build.</p>
          </details>
        </div>}
      </article>}
      {!featured && result && lead && <article className={styles.result} aria-label="Mint check result">
        {selected && <>
          <p className={styles.resultName}>{selected.name || selected.symbol}</p>
          <p className={styles.meta}>
            <a href={'https://www.geckoterminal.com/solana/pools/' + selected.pool} target="_blank" rel="noopener noreferrer">Selected trending pool ↗</a>
            {' · 1h volume '}{selected.volume1hUsd.toLocaleString('en-US', { style:'currency', currency:'USD', maximumFractionDigits:0 })}
            {' · '}{selected.source}{' · Observed '}<time dateTime={new Date(selected.observedAt).toISOString()}>
              {new Date(selected.observedAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit', timeZoneName:'short'})}
            </time>
          </p>
        </>}
        <span className={styles.eyebrow}>{shownHeadline}</span>
        <h2>{shownHeadline}</h2>
        <p>{READING_ADVICE}</p>
        {reading.reasons.map(reason => {
          const links = Array.isArray(reason.links) && reason.links.length ? reason.links : reason.href ? [reason.href] : [];
          return <p key={reason.title}>{asOfText(reason.title, reason.asOf)}{' '}
            {reason.proof === 'third-party' ? <span className="pot-third-party">third-party · {reason.thirdParty}</span> : links.length ? links.map(href => <a key={href} href={href} target="_blank" rel="noopener noreferrer">{links.length > 1 ? 'Account ↗' : 'Evidence ↗'}</a>) : <span>source unavailable</span>}
          </p>;
        })}
        <ExplanationBlock explanation={explanation} />
        <h2>{lead.title}</h2>
        <Evidence fact={lead} />
        <p className={styles.meta}>Checked <time dateTime={result.checkedAt}>{new Date(result.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</time> · <code title={checkedMint}>{checkedMint.slice(0, 8)}…{checkedMint.slice(-6)}</code></p>
        {concentration && <div className={styles.concentration}>
          <strong>{concentration.title}</strong>
          <Evidence fact={concentration} />
        </div>}
        <p className={styles.coverage}>{result.coverage.join(' ')}</p>
        <MintMarketSnapshot key={checkedMint} mint={checkedMint} />
        <MintXMentions key={checkedMint + '-x'} mint={checkedMint} onComplete={updateSocial} />
        <ClaimNotes facts={result.facts} lp={market?.lp} receipt={receipt} mentions={social} />
        {other.length > 0 && <details><summary>More verified checks</summary>
          <ul>{other.map(fact => <li key={fact.title}><strong>{asOfText(fact.title, fact.asOf)}</strong><Evidence fact={fact} /></li>)}</ul>
        </details>}
      </article>}
    </div>
    {featured && !active ? <section className="pot-card pot-card--raised" style={{ background: 'radial-gradient(420px 220px at 100% 0, rgba(182,215,156,.16), transparent 70%), linear-gradient(180deg, var(--pot-surface-1), #0F1513)', borderColor: 'rgba(182,215,156,.28)' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <span className="pot-cell__ico" style={{ width: 40, height: 40, borderRadius: 12, color: 'var(--pot-brand-500)', background: 'rgba(182,215,156,.12)' }}><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /></svg></span>
        <div><span className="pot-eyebrow" style={{ color: 'var(--pot-brand-500)' }}>New · Wallet health</span><h2 className="pot-card__title" style={{ fontSize: '1.25rem', marginTop: 4 }}>See what your wallet is exposed to</h2></div>
      </div>
      <p className="pot-hero__sub" style={{ marginBottom: 14 }}>Connect a wallet for a security briefing: risky tokens you hold, approvals that can move your funds, owner changes and fake tokens, each with on-chain evidence.</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="pot-btn pot-btn--brand" onClick={() => openWalletPicker()}>Connect wallet</button>
        {xSignIn && !xHandle ? <a className="pot-btn pot-btn--brand" href="/api/auth/x"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.727-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>Sign in with X</a> : null}
        <a className="pot-btn" href="/wallet">Paste an address instead</a>
      </div>
      <p className="pot-cell__note" style={{ marginTop: 12 }}>Your first 3 health checks each day are on us. The Scanner is part of Pro.</p>
    </section> : null}
    {featured && !active ? <section className="pot-principles">
      <div className="pot-card"><span className="pot-cell__ico" style={{ width: 36, height: 36, borderRadius: 11, color: 'var(--pot-brand-500)', marginBottom: 12 }}><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg></span><h3 className="pot-card__title" style={{ marginBottom: 6 }}>Every figure has a receipt</h3><p className="pot-hero__sub" style={{ fontSize: 14 }}>Tap any number to see the account, transaction or CoinGecko path behind it.</p></div>
      <div className="pot-card"><span className="pot-cell__ico" style={{ width: 36, height: 36, borderRadius: 11, color: 'var(--pot-brand-500)', marginBottom: 12 }}><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="m9 12 2 2 4-4" /></svg></span><h3 className="pot-card__title" style={{ marginBottom: 6 }}>Colour never works alone</h3><p className="pot-hero__sub" style={{ fontSize: 14 }}>Green, amber, red and grey always come with an icon and a word.</p></div>
      <div className="pot-card"><span className="pot-cell__ico" style={{ width: 36, height: 36, borderRadius: 11, color: 'var(--pot-brand-500)', marginBottom: 12 }}><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0" /><circle cx="12" cy="12" r="3" /></svg></span><h3 className="pot-card__title" style={{ marginBottom: 6 }}>Not checked is said out loud</h3><p className="pot-hero__sub" style={{ fontSize: 14 }}>If we could not read something, the page says so instead of guessing.</p></div>
    </section> : null}
    {!featured && <a className={styles.example} href="/mint-investigation?report=abr">See a saved investigation example ↗</a>}
  </section>;
}

function ExampleCard({ reading }: { reading: NonNullable<ReturnType<typeof exampleReading>> }) {
  return <aside className="pot-example pot-card pot-card--raised" aria-label="Example reading">
    <div className="pot-card__head">
      <span className="pot-eyebrow">Example reading</span>
      <time dateTime={reading.observedAt}>Saved {reading.saved}</time>
    </div>
    <p><b>ABR</b> <span style={{ color: 'var(--pot-text-3)' }}>saved reading, not a live check</span></p>
    <p className="pot-mono" style={{ fontSize: 12, color: 'var(--pot-text-3)' }}>{reading.mint}</p>
    <h2 className="pot-hero__title" style={{ fontSize: '1.25rem' }}>{reading.buys} cited buy receipts</h2>
    <p className="pot-hero__sub">Slots {reading.slotStart.toLocaleString('en-US')}–{reading.slotEnd.toLocaleString('en-US')} in the saved ABR sample.</p>
    {reading.sol != null ? <p className="pot-cell__note">Quoted SOL on those receipts: {reading.sol}</p> : null}
    <a className="pot-link" href={reading.href}>Open the saved receipts</a>
  </aside>;
}

const solscanLink = /^https:\/\/solscan\.io\/(?:tx|account|token)\/[1-9A-HJ-NP-Za-km-z]{32,88}$/;

function CreatorFunding({ value }: { value: unknown }) {
  if (!value || typeof value !== 'object') return null;
  const row = value as { status?: string; reason?: string; funders?: unknown; priorMints?: unknown };
  if (row.status === 'unavailable' && row.reason === 'source unavailable') {
    return <section className="pot-card" aria-label="Creator funding"><h2 className="pot-card__title">Creator funding</h2><p>source unavailable</p></section>;
  }
  if (row.status !== 'ok') return null;
  const funders = Array.isArray(row.funders) ? row.funders.filter((item): item is { source: string; href: string; account: string; lamports: string } => {
    const funder = item as { source?: string; href?: string; account?: string; lamports?: string };
    return Boolean(funder && typeof funder.source === 'string' && funder.source.length >= 32 && solscanLink.test(funder.href || '') && solscanLink.test(funder.account || '') && /^\d+$/.test(funder.lamports || ''));
  }).slice(0, 4) : [];
  const prior = Array.isArray(row.priorMints) ? row.priorMints.filter((item): item is { mint: string; href: string; tx: string } => {
    const mint = item as { mint?: string; href?: string; tx?: string };
    return Boolean(mint && typeof mint.mint === 'string' && mint.mint.length >= 32 && solscanLink.test(mint.href || '') && solscanLink.test(mint.tx || ''));
  }).slice(0, 4) : [];
  if (!funders.length && !prior.length) return null;
  return <section className="pot-card" aria-label="Creator funding">
    <h2 className="pot-card__title">Creator funding</h2>
    {funders.map(funder => <p key={funder.href}>Funded by <a href={funder.account} target="_blank" rel="noopener noreferrer">{funder.source.slice(0, 4)}…{funder.source.slice(-4)}</a> before launch. <a href={funder.href} target="_blank" rel="noopener noreferrer">Signature</a></p>)}
    {prior.length ? <p>Prior launches {prior.map(mint => <a key={mint.href} href={mint.href} target="_blank" rel="noopener noreferrer">{mint.mint.slice(0, 4)}…{mint.mint.slice(-4)}</a>)}</p> : null}
  </section>;
}

function heroStrip(lp: { status?: string; unavailable?: string; reason?: string; poolSupply?: string; bars?: { pct: number; emphasis?: boolean; label?: string }[] } | null | undefined, receipt: { createdAt?: string; slotBuys?: number[] | null } | null) {
  const bars = Array.isArray(lp?.bars) ? lp.bars.filter(bar => Number.isFinite(bar.pct) && bar.pct > 0).slice(0, 12) : [];
  if (lp?.poolSupply && bars.length && lpIsChecked(lp)) return { kind: 'lp' as const, bars };
  const slots = receipt?.slotBuys;
  if (receipt?.createdAt && launchIsRecent(receipt.createdAt) && Array.isArray(slots) && slots.length === 12 && slots.every(count => Number.isSafeInteger(count) && count >= 0) && slots.some(count => count > 0)) {
    return { kind: 'launch' as const, counts: slots };
  }
  return null;
}

function LaunchWindow({ createdAt, signature, slot, slotBuys }: { createdAt: string; signature?: string; slot?: number; slotBuys?: number[] | null }) {
  const model = launchWindowModel({ createdAt, signature, slot, slotBuys });
  if (!model || (model.kind === 'bars' && model.links.length === 0)) return null;
  const external = { target: '_blank', rel: 'noopener noreferrer' } as const;
  if (model.kind === 'date') return <Card>
    <CardHead title="Launch" />
    <p>{model.text}{model.href ? <> <a className="pot-link" href={model.href} {...external}>Creation receipt<Icon name="external" /></a></> : null}</p>
  </Card>;
  return <Card>
    <CardHead title="Launch window" />
    <p className="pot-hero__sub">{model.sentence}</p>
    <BarStrip counts={model.counts} />
    {model.links.length ? <div className="pot-links" style={{ marginTop: 12 }}>{model.links.map(link => <a key={link.href} className="pot-link" href={link.href} {...external}>{link.label}<Icon name="external" /></a>)}</div> : null}
  </Card>;
}
