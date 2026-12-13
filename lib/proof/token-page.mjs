import { LP_LOCK_UNREAD, lpIsChecked, lpNftUnread } from './lp-checked.mjs';
import { chainTopFact, formatCompactCount, formatCompactUsd, formatTokenPrice, sharePercent, SHARE_CAUTION, top10Verdict } from './readout.mjs';
import { COINGECKO_CREDIT, GECKOTERMINAL_CREDIT } from './token-info.mjs';

const EXTENSIONS = [
  'A permanent delegate is configured',
  'A transfer hook is configured',
  'A transfer fee is configured',
  'This mint is non-transferable',
  'New token accounts start frozen',
  'A mint close authority is set',
  'Confidential transfer is configured',
  'This mint can be paused',
];

function cell(id, label, value, href, reason, api, flags = {}) {
  const gap = flags.gap === 'failed' || flags.gap === 'omission' ? flags.gap : null;
  return {
    id, label, value: value || null, href: href || null, reason: value ? null : reason, api: api || null,
    expected: flags.expected === true, alert: flags.alert === true, watch: flags.watch === true,
    status: typeof flags.status === 'string' ? flags.status : null,
    gap,
    weight: Number.isInteger(flags.weight) && flags.weight > 0 ? flags.weight : 1,
    onChain: flags.onChain === true,
    thirdParty: flags.thirdParty === true,
    counted: flags.counted !== false,
    unknown: flags.unknown === true,
    supplyPercent: typeof flags.supplyPercent === 'number' && Number.isFinite(flags.supplyPercent) && flags.supplyPercent >= 0 && flags.supplyPercent <= 100 ? flags.supplyPercent : null,
  };
}

/** Leading token amount, such as "35,323.892708 BEAT". */
export function parseHoldingAmount(text) {
  const match = /^([\d,]+(?:\.\d+)?)/.exec(typeof text === 'string' ? text.trim() : '');
  if (!match) return null;
  const amount = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

/** Creator share of mint supply. A stored percent wins. Otherwise amount ÷ supply. */
export function creatorHoldingPercent(holding) {
  if (!holding || holding.thirdParty === true) return null;
  const stored = holding.supplyPercent;
  if (typeof stored === 'number' && Number.isFinite(stored) && stored >= 0 && stored <= 100) return stored;
  const fromText = sharePercent(holding.amountText);
  if (fromText != null) return fromText;
  const amount = parseHoldingAmount(holding.amountText);
  const supply = holding.supplyUi;
  if (amount == null || typeof supply !== 'number' || !Number.isFinite(supply) || supply <= 0) return null;
  const percent = amount / supply * 100;
  return Number.isFinite(percent) && percent >= 0 ? Math.min(100, percent) : null;
}

export function chainAuthorities(facts) {
  const titles = (Array.isArray(facts) ? facts : []).map(fact => fact?.title || '');
  const none = titles.some(title => title.startsWith('No mint or freeze authority'));
  const checked = none || titles.some(title => title.startsWith('Mint authority is active') || title.startsWith('Freeze authority is active'));
  if (!checked) return null;
  return {
    mint: !none && titles.some(title => title.startsWith('Mint authority is active')),
    freeze: !none && titles.some(title => title.startsWith('Freeze authority is active')),
  };
}

export function chainTop10(facts) {
  const title = (Array.isArray(facts) ? facts : []).find(fact => /^Top \d+ token accounts hold /.test(fact?.title || ''))?.title || '';
  const match = /hold (\d+\.\d+)%/.exec(title);
  return match ? Number(match[1]) : null;
}

/** @param {{ facts?: any[], info?: any, ourDeveloperPercent?: number | null }} input */
export function sourceDisagreements({ facts, info, ourDeveloperPercent = null }) {
  if (!info || info.kind !== 'info') return [];
  const rows = [];
  const chain = chainAuthorities(facts);
  if (chain) {
    for (const [key, label] of [['mint', 'Mint authority'], ['freeze', 'Freeze authority']]) {
      const gecko = key === 'mint' ? info.mintAuthority : info.freezeAuthority;
      if (gecko !== 'yes' && gecko !== 'no') continue;
      const chainSet = chain[key];
      if (chainSet === (gecko === 'yes')) continue;
      rows.push({
        id: key + '-authority',
        text: 'Sources disagree on ' + label.toLowerCase() + '. Solana account: ' + (chainSet ? 'active' : 'not set') + '. CoinGecko: ' + gecko + '.',
      });
    }
  }
  const ours = chainTop10(facts);
  const geckoTop = info.holders?.top10;
  if (ours !== null && geckoTop !== null && Math.abs(ours - geckoTop) > 5) {
    rows.push({
      id: 'top10',
      text: 'Top 10 differs by more than 5 points. Token accounts: ' + ours.toFixed(2) + '%. All wallet types, includes exchanges and treasury: ' + geckoTop.toFixed(2) + '%.',
    });
  }
  if (Number.isFinite(ourDeveloperPercent) && info.developerHolding !== null && Math.abs(ourDeveloperPercent - info.developerHolding) > 1) {
    rows.push({
      id: 'developer',
      text: 'Sources disagree on creator holding. Our balance read: ' + ourDeveloperPercent.toFixed(2) + '%. CoinGecko: ' + info.developerHolding.toFixed(2) + '%.',
    });
  }
  return rows;
}

export function safetyCells({ facts, lp, holding, symbol, holderCount, holderApi, launch, recent, checked, topShare, topShareHref, topShareApi }) {
  const titles = (Array.isArray(facts) ? facts : []).map(fact => fact?.title || '');
  const mintFact = (facts || []).find(fact => String(fact?.title || '').startsWith('Mint authority is active'));
  const freezeFact = (facts || []).find(fact => String(fact?.title || '').startsWith('Freeze authority is active'));
  const none = titles.some(title => title.startsWith('No mint or freeze authority'));
  const top = (facts || []).find(fact => fact?.id === 'holder-top' || fact?.source === 'Solana token holders');
  const extensions = (facts || []).filter(fact => EXTENSIONS.some(title => String(fact?.title || '').startsWith(title)));
  const slot = fact => fact?.slot ? 'getAccountInfo · finalized slot ' + fact.slot : null;
  const pending = 'Waiting on the Solana mint account.';
  const concern = fact => fact?.alert === true && fact?.expected !== true;
  const mintCell = !checked ? cell('mint', 'Mint authority', null, null, pending, null, { gap: 'failed' })
    : mintFact ? cell('mint', 'Mint authority', 'Present', mintFact.href, null, slot(mintFact), { expected: mintFact.expected === true, alert: concern(mintFact), watch: mintFact.level === 'watch' })
    : none || freezeFact ? cell('mint', 'Mint authority', 'Revoked', mintFact?.href || freezeFact?.href || null, null, slot(freezeFact))
    : cell('mint', 'Mint authority', null, null, 'Mint authority was absent from the Solana account.', null, { gap: 'failed' });
  const freezeCell = !checked ? cell('freeze', 'Freeze authority', null, null, pending, null, { gap: 'failed' })
    : freezeFact ? cell('freeze', 'Freeze authority', 'Present', freezeFact.href, null, slot(freezeFact), { expected: freezeFact.expected === true, alert: concern(freezeFact), watch: freezeFact.level === 'watch' })
    : none || mintFact ? cell('freeze', 'Freeze authority', 'Revoked', freezeFact?.href || mintFact?.href || null, null, slot(mintFact))
    : cell('freeze', 'Freeze authority', null, null, 'Freeze authority was absent from the Solana account.', null, { gap: 'failed' });
  let lpCell;
  if (!lp) lpCell = cell('lp', 'LP', null, null, 'This pool did not include an LP mint read.', null, { gap: 'failed' });
  else if (lp.unavailable) lpCell = cell('lp', 'LP', null, lp.href || null, 'source unavailable', null, { gap: 'failed' });
  else if (lpNftUnread(lp)) {
    lpCell = cell('lp', 'LP', 'Concentrated-liquidity pool (NFT positions)', lp.href || null, LP_LOCK_UNREAD, lp.slot ? 'getAccountInfo · finalized slot ' + lp.slot : null, { status: 'not-verified', counted: false });
    lpCell.reason = LP_LOCK_UNREAD;
  }
  else if (lp.status === 'burned' || lp.status === 'locked' || lp.status === 'withdrawable' || lp.status === 'withdrawn') {
    lpCell = cell('lp', 'LP', lp.status, lp.href || null, null, lp.slot ? 'getAccountInfo · finalized slot ' + lp.slot : null, { status: lp.status, alert: lp.status === 'withdrawn' || lp.status === 'withdrawable' });
  } else lpCell = cell('lp', 'LP', null, lp.href || null, lp.reason || 'This pool program is not decoded for an LP mint.', null, { status: 'not-verified', gap: 'failed' });
  if (lp && lpIsChecked(lp) && lp.ladder && lp.ladder.burned != null && lp.ladder.locked != null && lp.ladder.wallets != null) {
    lpCell.ladder = { burned: String(lp.ladder.burned), locked: String(lp.ladder.locked), wallets: String(lp.ladder.wallets) };
  }
  const share = Number.isFinite(topShare) ? topShare : null;
  const largest = (facts || []).find(fact => fact?.id === 'holder-largest' || fact?.source === 'Solana largest token accounts');
  const holderRead = fact => (typeof fact?.api === 'string' && fact.api) || (fact?.slot ? 'getTokenLargestAccounts · finalized slot ' + fact.slot : null);
  const largestCell = largest ? cell('largest', 'Largest holder', largest.title.replace(/^One token account holds /, '').replace(/ of the reported supply$/, ''), largest.href, null, holderRead(largest), { alert: concern(largest) }) : null;
  const topValue = top ? top.title.replace(/^Top \d+ token accounts hold /, '').replace(/ of mint supply$/, '') : '';
  const geckoTop = top && !chainTopFact(top) && /CoinGecko|GeckoTerminal/i.test(String(top.source || ''));
  let topCell;
  if (top && chainTopFact(top)) {
    const verdict = top10Verdict(sharePercent(topValue));
    topCell = cell('top10', 'Top 10 holders', topValue, top.href, null, holderRead(top), {
      alert: verdict ? verdict.alert : concern(top),
      watch: verdict ? verdict.watch : top.level === 'watch',
      onChain: true,
    });
  } else if (geckoTop || share !== null) {
    const shown = geckoTop ? (sharePercent(topValue) != null ? topValue : null) : share.toFixed(2) + '%';
    topCell = shown
      ? cell('top10', 'Third-party figure (CoinGecko)', shown, null, null, geckoTop ? holderRead(top) : (topShareApi || null), { thirdParty: true, counted: false, unknown: true })
      : cell('top10', 'Top 10 holders', null, null, largest ? null : 'Largest token accounts were not returned for this mint slot.', null, { gap: largest ? null : 'failed' });
  } else topCell = cell('top10', 'Top 10 holders', null, null, largest ? null : 'Largest token accounts were not returned for this mint slot.', null, { gap: largest ? null : 'failed' });
  const creatorPercent = holding?.amountText ? creatorHoldingPercent(holding) : null;
  const holdingCell = holding?.amountText
    ? cell(
      'creator',
      holding.thirdParty ? 'Third-party figure (CoinGecko)' : 'Creator holding',
      symbol ? holding.amountText + ' ' + symbol : holding.amountText,
      holding.href,
      null,
      holding.thirdParty ? 'CoinGecko token info' : (holding.slot ? 'getTokenAccountsByOwner · finalized slot ' + holding.slot : null),
      holding.thirdParty
        ? { thirdParty: true, counted: false, unknown: true }
        : { onChain: true, supplyPercent: creatorPercent },
    )
    : null;
  const holdersCell = Number.isSafeInteger(holderCount) ? cell('holders', 'Holder count', holderCount.toLocaleString('en-US'), null, null, holderApi || null)
    : cell('holders', 'Holder count', null, null, 'Holder count was absent from the token-info response.', null, { gap: 'failed' });
  const launchCell = launch?.recent && launch.title ? cell('early', 'Early-block buyers', launch.title, launch.href, null, 'getTransaction · finalized', { alert: launch.alert === true })
    : launch?.createdAt && !launch.recent ? cell('early', 'Early-block buyers', 'Launched ' + launch.createdAt.slice(0, 10), launch.href, null, 'getTransaction · finalized')
    : null;
  const concerns = extensions.filter(fact => concern(fact));
  const flagCells = !checked ? [cell('token2022', 'Token-2022 flags', null, null, pending, null, { gap: 'failed' })]
    : extensions.length ? [cell('token2022', 'Token-2022', extensions.map(fact => fact.title.replace(/, which is expected for .+$/, '')).join(' · '), extensions.find(fact => fact.href)?.href || null, null, slot(extensions[0]), { alert: concerns.length > 0, expected: concerns.length === 0 && extensions.every(fact => fact.expected === true), weight: Math.max(1, concerns.length) })]
    : [cell('token2022', 'Token-2022 flags', 'None in the mint account', (facts || []).find(fact => fact?.source === 'Solana mint account')?.href || null, null, slot((facts || []).find(fact => fact?.source === 'Solana mint account')))];
  const rows = [mintCell, freezeCell, lpCell, topCell, holdersCell, ...flagCells];
  if (largestCell) rows.push(largestCell);
  if (holdingCell) rows.push(holdingCell);
  if (launchCell) rows.push(launchCell);
  return rows;
}

/** The page uses the share-card downgrade when LP is missing or was not checked. An NFT position was not read; it does not replace a finished reading. */
export function pageHeadline(headline, lp) {
  if (lpNftUnread(lp)) return headline;
  if (!lpIsChecked(lp) && headline === 'No major flags found in checked evidence') {
    return 'Not enough evidence · LP not checked';
  }
  return headline;
}

/** Words verdictPresentation can put on the hero. Anything else is not a verdict label. */
export const VERDICT_LABELS = Object.freeze(['Not checked', 'High concern', 'Some concerns', 'Watch', 'Clean']);

/**
 * Pill and card tone follow the headline the page actually shows.
 * A downgraded "Not enough evidence" line is idle, never Clean.
 * @returns {{ tone: 'safe'|'watch'|'risk'|'idle', label: string, hideSentence: boolean }}
 */
export function verdictPresentation(headline) {
  const text = typeof headline === 'string' ? headline : '';
  if (text.startsWith('Not enough evidence')) return { tone: 'idle', label: 'Not checked', hideSentence: true };
  if (text === 'High concern' || text === 'Some concerns') return { tone: 'risk', label: text, hideSentence: false };
  if (text.startsWith('Issuer-controlled')) return { tone: 'watch', label: 'Watch', hideSentence: false };
  if (text.startsWith('No major flags found in checked evidence')) return { tone: 'safe', label: 'Clean', hideSentence: false };
  return { tone: 'idle', label: 'Not checked', hideSentence: true };
}

/**
 * Failed reads, not window omissions. `countLp` is false until the pool read has finished.
 * @param {{ countLp?: boolean }} [options]
 */
export function failedReadCount(cells, lp, options = {}) {
  const countLp = options.countLp !== false;
  const list = Array.isArray(cells) ? cells : [];
  let count = 0;
  let sawLp = false;
  for (const item of list) {
    if (!item) continue;
    if (item.id === 'lp' && lpNftUnread(item)) {
      sawLp = true;
      continue;
    }
    if (item.gap !== 'failed') continue;
    if (item.id === 'lp') {
      sawLp = true;
      if (!countLp) continue;
    }
    count += 1;
  }
  if (countLp && !sawLp && lp && !lpIsChecked(lp) && !lpNftUnread(lp) && !list.some(item => item?.id === 'lp')) count += 1;
  return count;
}

/** Same count the hero and the pill share. A window omission is not included. */
export function uncheckedChecks(cells, lp, options) {
  return failedReadCount(cells, lp, options);
}

/**
 * Pill and hero both follow this. A real failed read downgrades a clean bill.
 * A window omission does not.
 */
function thirdPartyConcentration(cells) {
  const top = (Array.isArray(cells) ? cells : []).find(cell => cell?.id === 'top10' && cell.thirdParty === true);
  const share = sharePercent(top?.value);
  const band = top10Verdict(share);
  if (!top || share == null || !band || (!band.alert && !band.watch) || share < SHARE_CAUTION) return null;
  const value = share.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return {
    value,
    unit: '%',
    title: 'Top holders are concentrated',
    sentence: 'Third-party figure (CoinGecko): top 10 hold ' + value + '%',
    tone: band.alert ? 'risk' : 'watch',
  };
}

export function alignVerdict(headline, cells, lp, options = {}) {
  const partials = Array.isArray(options.partials) ? options.partials.filter(row => row && typeof row.label === 'string' && row.label) : [];
  const failedCount = failedReadCount(cells, lp, options) + ((options.unreadPool || partials.length > 0) ? 1 : 0);
  const base = options.countLp === false ? headline : pageHeadline(headline, lp);
  const concentration = thirdPartyConcentration(cells);
  let shown = base === 'No major flags found in checked evidence' && concentration ? 'Some concerns' : base;
  let pill = verdictPresentation(shown);
  if (failedCount > 0 && pill.tone === 'safe') {
    shown = 'Not enough evidence';
    pill = { tone: 'idle', label: 'Not checked', hideSentence: true };
  }
  const hero = shown === 'Some concerns' && concentration ? concentration : null;
  return { headline: shown, pill, failedCount, hero };
}

export function tokenPageMetadata(mint, symbol) {
  const generic = 'Proof of Touch | Solana token check';
  const title = symbol ? symbol + ' | Proof of Touch' : generic;
  const image = mint ? 'https://proofoftouch.com/api/share-card?mint=' + mint : null;
  const openGraph = { title, description: 'Check a Solana token before you buy it.' };
  if (image) openGraph.images = [{ url: image }];
  return { title, description: openGraph.description, openGraph, robots: { index: false, follow: false } };
}

/** @returns {{ label: string, value: string, credit: string, api: string, source: 'coingecko' } | null} */
export function coingeckoFigure(label, value, endpoint, fetchedAt, cacheAgeSec, credit = COINGECKO_CREDIT) {
  if (value == null || value === '') return null;
  const age = Number.isSafeInteger(cacheAgeSec) && cacheAgeSec >= 0 ? cacheAgeSec + 's' : null;
  const api = [endpoint, fetchedAt ? 'fetched ' + fetchedAt : null, age ? 'cache age ' + age : null].filter(Boolean).join(' · ');
  return { label, value: String(value), credit, api, source: 'coingecko' };
}

function poolRead(row) {
  return row && (row.source === 'CoinGecko' || row.source === 'GeckoTerminal') ? row : null;
}

/** A rate limit or temporary outage that left pool figures unshown. */
export function poolProviderPartial(provider, status, asOf, options = {}) {
  const name = provider === 'DEX Screener' ? 'DEX Screener' : 'GeckoTerminal';
  if (options.proConfigured === true && options.proHealthy === true) return null;
  const why = status === 429 ? 'is rate-limited right now' : 'is unavailable right now';
  const stamp = typeof asOf === 'string' && Number.isFinite(Date.parse(asOf)) ? asOf : '';
  return { provider: name, label: name + ' ' + why + ', so pool figures are not shown', asOf: stamp };
}

function vaultWarning(list) {
  const rows = Array.isArray(list) ? list : [];
  if (rows.some(row => row?.status === 'drained')) return { tone: 'risk', label: 'Drained' };
  if (rows.some(row => row?.status === 'imbalanced')) return { tone: 'watch', label: 'Imbalanced' };
  return null;
}

/** Creator percent from CoinGecko token info. It is a third-party figure, not a Solana balance read. */
export function developerHoldingFromInfo(info) {
  if (!info || !Number.isFinite(info.developerHolding)) return null;
  if (typeof info.developerAddress !== 'string' || !info.developerAddress) return null;
  return {
    amountText: info.developerHolding.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%',
    href: 'https://solscan.io/account/' + info.developerAddress,
    slot: 0,
    thirdParty: true,
    source: 'CoinGecko',
  };
}

export function uiSupply(raw, decimals) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const units = BigInt(raw);
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const frac = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  const value = Number(frac ? whole.toString() + '.' + frac : whole.toString());
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Price, 24h change, and each stat that a live pool or holder read actually returned.
 * A DEX Screener snapshot is not used. Missing fields are omitted.
 */
export function identityFigures({
  mint, market, identity, holderCount, holderEndpoint, holderFetchedAt, holderCacheAge, holderCredit, partials, supplyUi,
} = {}) {
  const rows = [];
  const read = poolRead(market) || poolRead(identity);
  if (read && typeof mint === 'string' && mint) {
    const credit = read.source === 'GeckoTerminal' ? GECKOTERMINAL_CREDIT : COINGECKO_CREDIT;
    const provider = read.source === 'GeckoTerminal' ? 'GeckoTerminal' : 'CoinGecko';
    const endpoint = (read.source === 'GeckoTerminal' ? '/networks' : '/onchain/networks') + '/solana/tokens/' + mint + '/pools';
    const at = typeof read.checkedAt === 'string' ? read.checkedAt : '';
    const pushFigure = (figure, figureKey, figureProvider = provider) => {
      if (!figure) return;
      figure.figureKey = figureKey;
      figure.provider = figureProvider;
      figure.captionAsOf = at || null;
      rows.push(figure);
    };
    const add = (label, value) => pushFigure(coingeckoFigure(label, value, endpoint, at, 0, credit), 'pools');
    if (typeof read.priceUsd === 'number') add('Price', formatTokenPrice(read.priceUsd) || '');
    if (typeof read.change24h === 'number') {
      add('24h change', (read.change24h > 0 ? '+' : '') + read.change24h.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%');
    }
    if (typeof read.marketCapUsd === 'number') add('Market cap', formatCompactUsd(read.marketCapUsd) || '');
    else if (typeof read.priceUsd === 'number' && Number.isFinite(read.priceUsd) && read.priceUsd > 0 && Number.isFinite(supplyUi) && supplyUi > 0) {
      const dollars = formatCompactUsd(read.priceUsd * supplyUi);
      const provenance = 'Solana mint supply × ' + provider + ' price · ' + endpoint;
      pushFigure(coingeckoFigure('FDV', dollars || '', provenance, at, 0, 'Solana mint supply · ' + credit), 'fdv');
    }
    if (read.liquiditySource === 'vaults' || read.liquiditySource === 'warning' || read.liquiditySource === 'unknown') {
      const warning = vaultWarning(read.vaultWarnings);
      const observedAt = typeof read.vaultObservedAt === 'string' && Number.isFinite(Date.parse(read.vaultObservedAt)) ? read.vaultObservedAt : null;
      const api = [read.vaultApi || 'Pool vault balances were not priced.', observedAt ? 'fetched ' + observedAt : null].filter(Boolean).join(' · ');
      const dollars = read.liquiditySource === 'vaults' ? formatCompactUsd(read.vaultLiquidityUsd) : null;
      const value = dollars || (warning ? warning.label : 'Not enough evidence');
      rows.push({
        label: 'Liquidity',
        value,
        credit: 'on-chain via Solana RPC',
        api,
        href: dollars || warning ? read.vaultHref || null : null,
        source: 'chain',
        asOf: observedAt,
        warning,
        figureKey: 'vaults',
        provider: 'Solana RPC',
      });
    }
    const volumeText = formatCompactUsd(read.headlineVolume24hUsd) || '';
    const volumeEndpoint = read.volumeEndpoint || endpoint;
    if (read.volumeScope === 'token' && volumeText) {
      pushFigure(coingeckoFigure('24h volume', volumeText, volumeEndpoint, at, 0, credit), 'volumeToken', 'GeckoTerminal');
    } else if (read.volumeScope === 'pools' && volumeText) {
      const count = Number.isInteger(read.volumePoolCount) && read.volumePoolCount >= 2 ? read.volumePoolCount : null;
      pushFigure(coingeckoFigure(count ? 'Sum of top ' + count + ' pools' : 'Sum of returned pools', volumeText, volumeEndpoint, at, 0, credit), 'volumePools', 'GeckoTerminal');
    } else if (read.volumeScope === 'pool' && volumeText) {
      const named = typeof read.volumePoolName === 'string' && read.volumePoolName
        ? read.volumePoolName
        : (typeof read.volumePool === 'string' ? read.volumePool.slice(0, 4) + '…' + read.volumePool.slice(-4) : '');
      const poolNote = read.volumePool ? volumeEndpoint + ' · pool ' + read.volumePool : volumeEndpoint;
      pushFigure(coingeckoFigure('Top pool 24h volume' + (named ? ' · ' + named : ''), volumeText, poolNote, at, 0, credit), 'volumePools', 'GeckoTerminal');
    } else if (!read.volumeScope && typeof read.volume24hUsd === 'number') {
      const named = typeof read.source === 'string' && read.source ? read.source : 'Market source';
      pushFigure(coingeckoFigure(named + ' pool volume', formatCompactUsd(read.volume24hUsd) || '', endpoint + ' · one pool', at, 0, credit), 'pools');
    }
  }
  if (Number.isSafeInteger(holderCount) && holderCount >= 0) {
    const figure = coingeckoFigure(
      'Holders',
      formatCompactCount(holderCount) || '',
      holderEndpoint || '',
      holderFetchedAt || '',
      Number.isSafeInteger(holderCacheAge) ? holderCacheAge : 0,
      holderCredit || COINGECKO_CREDIT,
    );
    if (figure) {
      figure.figureKey = 'holders';
      figure.provider = (holderCredit || COINGECKO_CREDIT) === GECKOTERMINAL_CREDIT ? 'GeckoTerminal' : 'CoinGecko';
      figure.captionAsOf = holderFetchedAt || null;
      rows.push(figure);
    }
  }
  for (const partial of Array.isArray(partials) ? partials : []) {
    if (!partial || typeof partial.label !== 'string' || !partial.label) continue;
    const asOf = typeof partial.asOf === 'string' && Number.isFinite(Date.parse(partial.asOf)) ? partial.asOf : null;
    const dex = partial.provider === 'DEX Screener';
    rows.push({
      label: partial.provider || 'Pool figures',
      value: partial.label,
      credit: null,
      api: asOf ? 'as of ' + asOf : null,
      source: 'partial',
      asOf,
      figureKey: dex ? 'dexPairs' : 'pools',
      provider: dex ? 'DEX Screener' : 'GeckoTerminal',
      readStatus: /rate-limited/.test(partial.label) ? 'rate-limited' : 'unavailable',
    });
  }
  return rows;
}
