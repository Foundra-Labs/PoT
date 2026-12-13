import { countLabel } from './count-label.mjs';
import { freshStored, storedFactsKey, storedLpKey } from './explain-packet.mjs';
import { launchReceiptKey } from './launch-funding.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { chainTopFact, designTone, formatCompactUsd, formatTokenPrice, presentHero, toneCounts, top10Verdict } from './readout.mjs';
import { classifyReason } from './reason-proof.mjs';
import { launchIsRecent, plainReading, readingFacts } from './scanner-summary.mjs';
import { allowlistedImage, COINGECKO_CREDIT, GECKOTERMINAL_CREDIT, tokenInfoKey } from './token-info.mjs';
import { alignVerdict, safetyCells } from './token-page.mjs';
import { canonicalJson, sha256 } from './store.mjs';

const SHOWN_LP = new Set(['burned', 'locked', 'withdrawable', 'withdrawn']);
const CHECK_ORDER = ['lp', 'top10', 'mint', 'freeze', 'creator', 'token2022', 'early', 'holders'];

function clock(iso) {
  const time = Date.parse(iso || '');
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  return String(date.getUTCHours()).padStart(2, '0') + ':' + String(date.getUTCMinutes()).padStart(2, '0') + ' UTC';
}

function shortMint(mint) {
  return mint && mint.length > 10 ? mint.slice(0, 4) + '…' + mint.slice(-4) : mint || '';
}

function countRow(fact) {
  const proof = classifyReason(fact);
  if (proof.proof === 'third-party') return { unknown: true, level: 'unknown', title: fact?.title || '' };
  return fact;
}

function cited(evidence) {
  return typeof evidence === 'string' && evidence.trim() ? evidence.trim() : '';
}

/** Visible receipt evidence. Solscan addresses stay links; the URL string does not. */
export function evidenceView(evidence) {
  const raw = typeof evidence === 'string' ? evidence : '';
  const links = [];
  const text = raw.replace(/https:\/\/solscan\.io\/(?:account|tx|token)\/([1-9A-HJ-NP-Za-km-z]{32,88})/g, (href, id) => {
    links.push({ href, label: id.slice(0, 4) + '…' + id.slice(-4) });
    return ' ';
  }).replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
  return { text, links };
}

function receiptLiquidity(market) {
  if (!market || market.unavailable || market.kind === 'unavailable') return null;
  const warnings = Array.isArray(market.vaultWarnings) ? market.vaultWarnings : [];
  const drained = warnings.some(row => row?.status === 'drained');
  const imbalanced = warnings.some(row => row?.status === 'imbalanced');
  const observed = typeof market.vaultObservedAt === 'string' && Number.isFinite(Date.parse(market.vaultObservedAt)) ? market.vaultObservedAt : '';
  const vaults = typeof market.vaultApi === 'string' ? market.vaultApi.trim() : '';
  const evidence = [vaults, observed ? 'as of ' + observed : ''].filter(Boolean).join(' · ');
  if (!evidence) return null;
  const flag = drained ? 'Drained' : imbalanced ? 'Imbalanced' : '';
  const asOf = observed ? 'as of ' + clock(observed) : '';
  if (market.liquiditySource === 'vaults') {
    const value = formatCompactUsd(market.vaultLiquidityUsd);
    if (!value) return null;
    return { label: 'Liquidity', value: flag ? value + ' · ' + flag : value, evidence, ...(asOf ? { asOf } : {}) };
  }
  if (market.liquiditySource === 'warning' && flag) return { label: 'Liquidity', value: flag, evidence, ...(asOf ? { asOf } : {}) };
  return null;
}

/** Old sealed rows cited the pool reserve. They must not render under the Liquidity label. */
export function presentStoredReceipt(model) {
  if (!model || !Array.isArray(model.figures)) return model;
  return {
    ...model,
    figures: model.figures.map(row => {
      if (row?.label !== 'Liquidity') return row;
      const evidence = String(row.evidence || '');
      if (/vaults|solscan\.io\/account\//.test(evidence) || row.asOf) return row;
      return { ...row, label: 'Pool reserve' };
    }),
  };
}

function marketCited(market) {
  if (!market || market.unavailable || market.kind === 'unavailable' || market.kind === 'no-pool' || market.kind === 'invalid') return '';
  const source = typeof market.source === 'string' ? market.source.trim() : '';
  const pool = typeof market.pool === 'string' ? market.pool.trim() : '';
  return [source, pool ? 'pool ' + pool : ''].filter(Boolean).join(' · ');
}

/** A figure is shown only when a read produced it. Holders and liquidity stay hidden without a source. */
export function receiptFigures({ lp, market, info } = {}) {
  const figures = [];
  if (lp) {
    const evidence = cited(lp.poolHref) || cited(lp.href);
    if (lp.unavailable) figures.push({ label: 'LP', value: 'source unavailable', ...(evidence ? { evidence } : {}) });
    else if (SHOWN_LP.has(lp.status)) {
      const share = lp.poolSupply && lp.ladder?.wallets;
      const value = lp.status !== 'withdrawable' ? lp.status
        : share ? (share.includes('%') ? share : share + '%') + ' wallet-held' : 'wallet-held';
      figures.push({ label: 'LP', value, ...(evidence ? { evidence } : {}) });
    }
  }
  if (market) {
    const evidence = marketCited(market);
    const price = formatTokenPrice(market.priceUsd);
    if (market.unavailable || market.kind === 'unavailable') figures.push({ label: 'Price', value: 'source unavailable' });
    else if (price) figures.push({ label: 'Price', value: price, ...(evidence ? { evidence } : {}) });
    else if (market.priceUsd != null) figures.push({ label: 'Price', value: 'source unavailable' });
    const liquidity = receiptLiquidity(market);
    if (liquidity) figures.push(liquidity);
  }
  const count = info?.holders?.count;
  const updated = typeof info?.holders?.lastUpdated === 'string' ? info.holders.lastUpdated : '';
  const endpoint = typeof info?.endpoint === 'string' ? info.endpoint.trim() : '';
  if (Number.isSafeInteger(count) && count >= 0 && (endpoint || updated)) {
    const evidence = [info.attribution || 'Data by CoinGecko API', endpoint, updated ? 'as of ' + updated : ''].filter(Boolean).join(' · ');
    figures.push({ label: 'Holders', value: count.toLocaleString('en-US'), evidence });
  }
  for (const partial of Array.isArray(market?.partials) ? market.partials : []) {
    if (!partial || typeof partial.label !== 'string' || !partial.label) continue;
    const stamp = typeof partial.asOf === 'string' && Number.isFinite(Date.parse(partial.asOf)) ? 'as of ' + clock(partial.asOf) : '';
    figures.push({
      label: partial.provider || 'Pool figures',
      value: partial.label,
      evidence: partial.label,
      source: 'partial',
      ...(stamp ? { asOf: stamp } : {}),
    });
  }
  return figures.filter(row => row.value && row.value !== 'N/A' && !/placeholder/i.test(row.value) && (row.label === 'LP' || row.label === 'Price' || row.evidence || row.source === 'partial'));
}

/** Visible provider credits for figures this receipt actually shows. */
export function receiptDataCredits({ market, info } = {}) {
  const credits = [];
  const add = (label, href) => { if (label && !credits.some(row => row.href === href)) credits.push({ label, href }); };
  const infoCredit = info?.attribution;
  if (infoCredit === GECKOTERMINAL_CREDIT || info?.tier === 'geckoterminal' || info?.plan === 'geckoterminal') add(GECKOTERMINAL_CREDIT, 'https://www.geckoterminal.com');
  else if (info && (info.holders || infoCredit)) add(COINGECKO_CREDIT, 'https://www.coingecko.com/en/api');
  if (market?.source === 'GeckoTerminal') add(GECKOTERMINAL_CREDIT, 'https://www.geckoterminal.com');
  if (market?.source === 'CoinGecko') add(COINGECKO_CREDIT, 'https://www.coingecko.com/en/api');
  return credits;
}

function mintWasRead(facts) {
  return facts.some(fact => {
    if (!fact || typeof fact.title !== 'string' || classifyReason(fact).proof === 'third-party') return false;
    if (fact.source === 'Solana mint account') return true;
    return /^(No mint or freeze authority|Mint authority is active|Freeze authority is active|A permanent delegate|A transfer hook|A transfer fee|This mint is non-transferable|New token accounts start frozen|A mint close authority|Confidential transfer|This mint can be paused)/.test(fact.title);
  });
}

function unreadClause(cell) {
  const blob = (cell.value || '') + ' ' + (cell.reason || '');
  if (/liquidity positions are nfts/i.test(blob)) return 'LP is NFT positions';
  const raw = String(cell.reason || cell.value || '').replace(/\s+/g, ' ').trim().replace(/[.;]$/, '');
  if (!raw || /^source unavailable$/i.test(raw)) return (cell.label || 'Check') + ' source unavailable';
  return raw;
}

function rowTitle(cell, facts, lp, tone) {
  if (cell.id === 'mint') {
    const fact = facts.find(row => /^Mint authority is active/.test(row?.title || ''));
    if (fact) return fact.title;
    return cell.value ? 'Mint authority: ' + cell.value : (cell.reason || 'Mint authority');
  }
  if (cell.id === 'freeze') {
    const fact = facts.find(row => /^Freeze authority is active/.test(row?.title || ''));
    if (fact) return fact.title;
    return cell.value ? 'Freeze authority: ' + cell.value : (cell.reason || 'Freeze authority');
  }
  if (cell.id === 'lp') {
    if (cell.value && /not checked|nft/i.test(cell.value)) return cell.value;
    if (typeof lp?.reason === 'string' && lp.reason && (lp.status === 'withdrawable' || lp.status === 'withdrawn')) return lp.reason;
    return cell.value ? 'LP: ' + cell.value : (cell.reason || 'LP');
  }
  if (cell.id === 'top10') {
    if (cell.thirdParty) return cell.value ? 'Third-party figure (CoinGecko): ' + cell.value : 'Third-party figure (CoinGecko)';
    if (tone === 'risk') {
      const largest = facts.find(row => row?.id === 'holder-largest' || row?.source === 'Solana largest token accounts');
      if (largest?.title) return largest.title;
    }
    const fact = facts.find(row => chainTopFact(row));
    if (fact?.title) return fact.title;
    return cell.value ? 'Top 10 holders: ' + cell.value : (cell.reason || 'Top 10 holders');
  }
  if (cell.id === 'holders') return cell.value ? 'Holders: ' + cell.value : (cell.reason || 'Holders');
  if (cell.id === 'token2022') return cell.value ? 'Token-2022: ' + cell.value : (cell.reason || 'Token-2022');
  if (cell.id === 'creator') return cell.value ? 'Creator holding: ' + cell.value : (cell.reason || 'Creator holding');
  if (cell.id === 'early') return cell.value || cell.reason || 'Early-block buyers';
  return cell.value || cell.reason || cell.label;
}

function earlyBuyerLaunch(receipt, recent) {
  if (!receipt || typeof receipt.createdAt !== 'string') return null;
  const rows = Array.isArray(receipt.earlyBundle?.buys) ? receipt.earlyBundle.buys : [];
  const buys = rows.filter(row => row && typeof row.wallet === 'string' && typeof row.signature === 'string' && typeof row.slot === 'number');
  const signature = buys[0]?.signature || (typeof receipt.launch?.signature === 'string' ? receipt.launch.signature : '');
  const href = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature) ? 'https://solscan.io/tx/' + signature : null;
  const crowded = recent && buys.length >= 2;
  return {
    recent,
    createdAt: receipt.createdAt,
    href,
    title: crowded ? buys.length + ' wallets other than the creation fee payer bought in the creation slot or the next 3 slots' : null,
    alert: crowded,
  };
}

function measuredValue(cell) {
  if (!cell || cell.gap === 'failed') return false;
  const value = typeof cell.value === 'string' ? cell.value.trim() : '';
  return Boolean(value) && !/not checked|source unavailable/i.test(value);
}

function shareOf(cell) {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(typeof cell?.value === 'string' ? cell.value.trim() : '');
  return match ? Number(match[1]) : null;
}

/** Pill word and colour for one grid row. A measured value is never "Not read". */
export function rowPill(cell, largest) {
  if (!measuredValue(cell)) return { tone: 'idle', label: 'Not read', measured: false };
  if (cell.id === 'holders') return { tone: 'idle', label: 'Info', measured: true };
  const share = cell.id === 'top10' ? shareOf(cell) : null;
  if (share != null && cell.onChain === true) {
    const verdict = top10Verdict(share);
    const alert = cell.alert === true || (verdict && verdict.alert) || (largest && designTone(largest) === 'risk');
    const watch = cell.watch === true || cell.level === 'watch' || (verdict && verdict.watch);
    if (cell.expected === true) return { tone: 'watch', label: 'Watch', measured: true };
    if (alert) return { tone: 'risk', label: 'Concern', measured: true };
    if (watch) return { tone: 'watch', label: 'Watch', measured: true };
    return { tone: 'safe', label: 'Clean', measured: true };
  }
  const tone = designTone(cell);
  if (tone === 'risk') return { tone, label: 'Concern', measured: true };
  if (tone === 'watch') return { tone, label: 'Watch', measured: true };
  if (tone === 'safe') return { tone, label: 'Clean', measured: true };
  return { tone: 'idle', label: 'Info', measured: true };
}

function readMeta(cell, profile) {
  const api = typeof cell.api === 'string' ? cell.api : '';
  const slot = /finalized slot (\d+)/.exec(api);
  const head = api ? api.split(' · ')[0] : '';
  const source = head.startsWith('/') ? (profile?.attribution || 'Data by CoinGecko API') : (head || null);
  const asOf = cell.id === 'holders' && typeof profile?.holders?.lastUpdated === 'string' ? profile.holders.lastUpdated
    : slot ? 'finalized slot ' + slot[1] : null;
  return { source, asOf };
}

/**
 * Full safety-grid breadth. The summary counts the same pill words the rows render.
 * Third-party rows are unknown and never clean. Window omissions are not checks.
 */
export function receiptChecks({ facts, lp, info, receipt } = {}) {
  const rows = Array.isArray(facts) ? facts : [];
  const third = [];
  const seen = new Set();
  for (const fact of rows) {
    if (classifyReason(fact).proof !== 'third-party' || typeof fact?.title !== 'string' || !fact.title || seen.has(fact.title)) continue;
    seen.add(fact.title);
    third.push({ id: 'third-party', title: fact.title, label: 'Info', tone: 'idle', href: null, thirdParty: true });
  }
  const started = mintWasRead(rows) || Boolean(lp && (lp.status || lp.reason || lp.unavailable));
  if (!started) {
    return { breadth: checkSummary(third), checks: third };
  }
  const profile = info && info.kind !== 'unavailable' ? info : null;
  const citedHolders = Boolean(profile?.endpoint || profile?.holders?.lastUpdated);
  const holderCount = citedHolders && Number.isSafeInteger(profile?.holders?.count) ? profile.holders.count : null;
  const holderApi = profile?.endpoint ? [profile.endpoint, profile.fetchedAt ? 'fetched ' + profile.fetchedAt : null, Number.isSafeInteger(profile.cacheAgeSec) ? 'cache age ' + profile.cacheAgeSec + 's' : null].filter(Boolean).join(' · ') : null;
  const onChainTop = rows.some(fact => chainTopFact(fact) && /^Top \d+ token accounts hold /.test(fact?.title || ''));
  const geckoShare = !onChainTop && Number.isFinite(profile?.holders?.top10) ? profile.holders.top10 : null;
  const recent = receipt?.createdAt ? launchIsRecent(receipt.createdAt) : false;
  const cells = safetyCells({
    facts: rows,
    checked: mintWasRead(rows),
    lp,
    symbol: typeof profile?.symbol === 'string' ? profile.symbol : '',
    holderCount,
    holderApi,
    topShare: geckoShare,
    topShareHref: null,
    topShareApi: geckoShare != null ? (holderApi || 'CoinGecko holders.top10') : null,
    recent,
    launch: earlyBuyerLaunch(receipt, recent),
  });
  const largest = cells.find(cell => cell.id === 'largest');
  const listed = cells.filter(cell => cell && cell.id !== 'largest' && cell.gap !== 'omission' && !(cell.id === 'early' && /^Launched \d{4}-\d{2}-\d{2}$/.test(cell.value || '')));
  listed.sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
  const checks = listed.map(cell => {
    const thirdParty = cell.thirdParty === true;
    const unreadTop = cell.id === 'top10' && !cell.onChain && !thirdParty;
    const pill = thirdParty
      ? { tone: 'idle', label: 'Info', measured: Boolean(cell.value) }
      : unreadTop
        ? { tone: 'idle', label: 'Not read', measured: false }
        : rowPill(cell, largest);
    const meta = thirdParty || unreadTop ? { source: thirdParty ? 'CoinGecko' : null, asOf: null } : readMeta(cell, profile);
    return {
      id: cell.id,
      title: rowTitle(cell, rows, lp, pill.tone),
      label: pill.label,
      tone: pill.tone,
      href: thirdParty || unreadTop ? null : (cell.href || null),
      thirdParty,
      measured: pill.measured,
      miss: pill.label === 'Not read' ? unreadClause(cell) : null,
      source: meta.source,
      asOf: meta.asOf,
    };
  });
  checks.push(...third);
  return { breadth: checkSummary(checks), checks, cells };
}

/** The line both surfaces render. It counts `label` on the same rows the pills use. */
export function checkSummary(checks) {
  const list = Array.isArray(checks) ? checks : [];
  if (!list.length) return null;
  let concern = 0;
  let watch = 0;
  let clean = 0;
  let info = 0;
  const unread = [];
  for (const row of list) {
    if (row?.label === 'Clean') clean += 1;
    else if (row?.label === 'Concern') concern += 1;
    else if (row?.label === 'Watch') watch += 1;
    else if (row?.label === 'Info' || row?.label === 'Unknown') info += 1;
    else if (row?.label === 'Not read') unread.push(row.miss || row.title);
  }
  return breadthLine({ total: concern + watch + clean + info + unread.length, concern, watch, clean, info, unread });
}

function breadthLine({ total, concern, watch, clean, info, unread }) {
  if (!total) return null;
  const bits = [countLabel(total, 'check', 'checks')];
  if (concern) bits.push(countLabel(concern, 'concern', 'concerns'));
  if (watch) bits.push(countLabel(watch, 'watch', 'watches'));
  if (clean) bits.push(countLabel(clean, 'clean', 'clean'));
  if (info) bits.push(countLabel(info, 'info', 'info'));
  if (unread.length) bits.push(countLabel(unread.length, 'not read', 'not read'));
  return bits.join(' · ');
}

/**
 * Live reading only. Third-party rows stay unknown, so they cannot paint the receipt green.
 * @param {{ mint?: string, facts?: any[], lp?: any, receipt?: any, info?: any, market?: any, checkedAt?: string | null, unavailable?: boolean }} input
 */
export function buildVerdictReceipt(input = {}) {
  const mint = isMintAddress(input.mint) ? String(input.mint) : '';
  const facts = Array.isArray(input.facts) ? input.facts : [];
  const info = input.info && input.info.kind !== 'unavailable' ? input.info : null;
  const inputs = readingFacts({ facts, lp: input.lp, receipt: input.receipt });
  const reading = plainReading(inputs);
  const grid = receiptChecks({ facts, lp: input.lp, info, receipt: input.receipt });
  const marketPartials = Array.isArray(input.market?.partials) ? input.market.partials : [];
  const marketUnread = input.market?.unread === true || marketPartials.some(row => row && typeof row.label === 'string' && row.label);
  const aligned = alignVerdict(reading.headline, grid.cells, input.lp, {
    unreadPool: marketUnread,
    partials: marketPartials,
  });
  const counts = toneCounts(grid.cells);
  const measured = counts.red + counts.amber + counts.green > 0;
  const hero = aligned.hero || presentHero(reading.heroFigure || {}, aligned.headline, aligned.failedCount);
  const image = allowlistedImage(info?.imageUrl || info?.image || null);
  const unavailable = Boolean(input.unavailable) || facts.length === 0;
  const reasons = (reading.reasons || []).map(reason => {
    const thirdParty = reason.proof === 'third-party' || Boolean(reason.thirdParty);
    return {
      title: reason.title,
      href: thirdParty ? null : (reason.href || null),
      tone: thirdParty ? 'idle' : (reason.tone || 'idle'),
      label: thirdParty ? 'Info' : (reason.tone === 'safe' ? 'Clean' : reason.tone === 'watch' ? 'Watch' : reason.tone === 'risk' ? 'Concern' : 'Not checked'),
      thirdParty,
    };
  });
  return {
    mint,
    mintShort: shortMint(mint),
    name: typeof info?.name === 'string' && info.name.trim() ? info.name.trim() : null,
    symbol: typeof info?.symbol === 'string' && info.symbol.trim() ? info.symbol.trim() : null,
    image,
    headline: aligned.headline,
    tone: aligned.pill.tone,
    label: aligned.pill.label,
    figure: typeof hero.value === 'string' && hero.value ? hero.value : null,
    unit: typeof hero.unit === 'string' && hero.unit ? hero.unit : null,
    sentence: aligned.pill.hideSentence ? null : (typeof hero.sentence === 'string' && hero.sentence ? hero.sentence : aligned.headline),
    reasons,
    breadth: grid.breadth,
    checks: grid.checks,
    counts: measured ? counts : null,
    figures: receiptFigures({ lp: input.lp, market: input.market, info }),
    credits: receiptDataCredits({ market: input.market, info }),
    marketUnread,
    checkedAt: clock(input.checkedAt),
    observedAt: Number.isFinite(Date.parse(input.checkedAt ?? '')) ? new Date(input.checkedAt).toISOString() : null,
    unavailable,
    sharePath: mint ? '/receipt/' + mint : '/receipt',
  };
}

const verdictArchiveSchema = 'proof-of-touch-verdict-receipt/1';
const verdictArchiveLimit = 24_000;
export const verdictArchiveId = /^[0-9a-f]{64}$/;
const archiveKey = id => 'alpha-public-verdict:v1:' + id;

async function sealVerdict(model) {
  if (!isMintAddress(model?.mint) || model.unavailable || !Number.isFinite(Date.parse(model.observedAt ?? ''))) return null;
  const payload = { schema: verdictArchiveSchema, model };
  const canonical = canonicalJson(payload);
  if (new TextEncoder().encode(canonical).length > verdictArchiveLimit) return null;
  return { id: await sha256(canonical), payload };
}

export async function verdictSnapshotId(model) {
  return (await sealVerdict(model))?.id ?? null;
}

export async function saveVerdictSnapshot(store, mint, expectedId) {
  if (!isMintAddress(mint) || !verdictArchiveId.test(expectedId)) return false;
  if (await readVerdictSnapshot(store, mint, expectedId)) return true;
  const model = await loadStoredReceipt(store, mint);
  const partial = Array.isArray(model?.figures) && model.figures.some(row => row?.source === 'partial');
  if ((model?.label === 'Clean' || model?.tone === 'safe') && (model?.marketUnread || partial)) return false;
  const sealed = await sealVerdict(model);
  if (sealed?.id !== expectedId) return false;
  await store.putState(archiveKey(sealed.id), sealed.payload);
  return true;
}

export async function readVerdictSnapshot(store, mint, id) {
  if (!isMintAddress(mint) || !verdictArchiveId.test(id)) return null;
  const payload = await store.getState(archiveKey(id));
  if (payload?.schema !== verdictArchiveSchema || payload.model?.mint !== mint) return null;
  if ((await sealVerdict(payload.model))?.id !== id) return null;
  return presentStoredReceipt(payload.model);
}

export function validShareCardQuery(params) {
  const keys = [...params.keys()];
  if (!isMintAddress(params.get('mint'))) return false;
  if (keys.length === 1 && keys[0] === 'mint') return true;
  const version = params.get('v') ?? '';
  return keys.length === 2 && keys.includes('mint') && keys.includes('v') &&
    (!version || /^[a-z0-9-]{1,48}$/.test(version) || verdictArchiveId.test(version));
}

const REAL_VERDICTS = new Set(['High concern', 'Some concerns', 'Watch', 'Clean']);

/** Open Graph title. A real verdict wins over an idle Not checked label. */
export function receiptMetadataTitle(model) {
  const symbol = typeof model?.symbol === 'string' ? model.symbol.trim() : '';
  const headline = typeof model?.headline === 'string' ? model.headline.trim() : '';
  const label = typeof model?.label === 'string' ? model.label.trim() : '';
  const verdict = REAL_VERDICTS.has(headline) ? headline : REAL_VERDICTS.has(label) ? label : (label || 'Not checked');
  return (symbol ? symbol + ' · ' : '') + verdict + ' | Proof of Touch';
}

export function verdictCacheKey(model) {
  if (!model || model.unavailable) return '';
  const raw = [model.tone, model.label, model.figure || 'none'].filter(Boolean).join('-');
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

export function shareCardCacheKey(mint, verdict) {
  const key = String(verdict || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return mint + ':' + (key || 'unread');
}

/** Stored evidence only. A missing read stays unavailable instead of a made-up figure. */
export async function loadStoredReceipt(store, mint) {
  if (!isMintAddress(mint) || !store || typeof store.getState !== 'function') {
    return buildVerdictReceipt({ mint, facts: [], unavailable: true });
  }
  try {
    const now = Date.now();
    const [savedFacts, savedLp, savedReceipt, savedInfo] = await Promise.all([
      store.getState(storedFactsKey(mint)),
      store.getState(storedLpKey(mint)),
      store.getState(launchReceiptKey(mint)),
      store.getState(tokenInfoKey(mint)),
    ]);
    const freshFacts = freshStored(savedFacts, mint, now);
    const freshLp = freshStored(savedLp, mint, now);
    const facts = Array.isArray(freshFacts?.facts) ? freshFacts.facts : [];
    const info = savedInfo?.kind === 'info' && savedInfo.address === mint ? savedInfo : null;
    const receipt = savedReceipt?.kind === 'receipt' && savedReceipt.mint === mint ? savedReceipt : null;
    // A vault read with no partials is complete. Anything else, including a missing row, stays unread.
    const savedMarket = freshLp?.market;
    const partials = Array.isArray(savedMarket?.partials) ? savedMarket.partials : [];
    const vault = savedMarket?.liquiditySource === 'vaults' || savedMarket?.liquiditySource === 'warning';
    const market = vault && savedMarket.unread !== true && partials.length === 0
      ? savedMarket
      : { ...(savedMarket && typeof savedMarket === 'object' ? savedMarket : {}), unread: true, partials };
    return buildVerdictReceipt({
      mint,
      facts,
      lp: freshLp?.lp || null,
      market,
      receipt,
      info,
      checkedAt: freshFacts?.checkedAt || null,
      unavailable: facts.length === 0,
    });
  } catch {
    return buildVerdictReceipt({ mint, facts: [], unavailable: true });
  }
}
