import { countWord } from './count-label.mjs';
import { LP_LOCK_UNREAD, lpNftUnread } from './lp-checked.mjs';

/** Status colors for the token card. Grey means the check did not return a value. */
export const TONE = Object.freeze({ safe: 'green', caution: 'amber', risk: 'red', unknown: 'grey' });
export const SHARE_CAUTION = 20;
export const SHARE_RISK = 50;

/** Percent in a holder line such as "64.63%". */
export function sharePercent(value) {
  const match = /(\d+(?:\.\d+)?)%/.exec(typeof value === 'string' ? value : '');
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/** Existing top-10 bands. 50 and above is a concern, 20 and above is a watch, below that is clean. */
export function top10Verdict(share) {
  if (!Number.isFinite(share)) return null;
  if (share >= SHARE_RISK) return { alert: true, watch: false };
  if (share >= SHARE_CAUTION) return { alert: false, watch: true };
  return { alert: false, watch: false };
}

/** A same-slot getTokenLargestAccounts fact. CoinGecko and GeckoTerminal rows are not this read. */
export function chainTopFact(fact) {
  if (!fact || typeof fact !== 'object') return false;
  const source = typeof fact.source === 'string' ? fact.source : '';
  if (/CoinGecko|GeckoTerminal/i.test(source)) return false;
  const api = typeof fact.api === 'string' ? fact.api : '';
  if (/getTokenLargestAccounts/i.test(api)) return true;
  return fact.id === 'holder-top' || source === 'Solana token holders';
}

/**
 * The live reading and the top-10 pill share these bands.
 * A CoinGecko row is left untouched so it cannot become a concern.
 */
export function applyHolderThresholds(facts) {
  return (Array.isArray(facts) ? facts : []).map(fact => {
    if (!fact || fact.expected === true || !chainTopFact(fact)) return fact;
    if (!/^Top \d+ token accounts hold /.test(fact.title || '')) return fact;
    const verdict = top10Verdict(sharePercent(fact.title));
    if (!verdict) return fact;
    if (verdict.alert) return { ...fact, alert: true, level: fact.level === 'watch' ? undefined : fact.level };
    if (verdict.watch) return { ...fact, alert: false, level: 'watch' };
    return { ...fact, alert: false };
  });
}
/** Ratio applies above this reserve. Pools under it are too small to call spoofed. */
const LIQUIDITY_FLOOR = 25_000;
const LIQUIDITY_VOLUME_MULTIPLE = 1000;
const SUB = '₀₁₂₃₄₅₆₇₈₉';
/** Quote mints a headline pool may use: wSOL, USDC, USDT, USD1, PYUSD.
 * USD1: CoinGecko usd1-wlfi solana contract, finalized getAccountInfo mint, 6 decimals
 * (https://api.coingecko.com/api/v3/coins/usd1-wlfi).
 * PYUSD: CoinGecko paypal-usd solana contract, same finalized mint read, 6 decimals
 * (https://api.coingecko.com/api/v3/coins/paypal-usd).
 */
export const QUOTE_MINTS = Object.freeze([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
]);
const QUOTE_SET = new Set(QUOTE_MINTS);

export function allowlistedQuote(mint) {
  return QUOTE_SET.has(mint);
}

/**
 * Same flags as plainReading. Red is a concern (alert, not expected).
 * Amber is expected or watch. Green is only an explicit clean check.
 * @param {{ id?: string, value?: string | null, title?: string, alert?: boolean, expected?: boolean, watch?: boolean, level?: string, status?: string | null, unknown?: boolean }} check
 */
export function readoutTone(check) {
  if (!check || check.unknown === true || check.level === 'unknown') return 'grey';
  const alert = check.alert === true || check.level === 'concern' || check.status === 'withdrawn' || check.status === 'withdrawable';
  const expected = check.expected === true;
  const watch = check.watch === true || check.level === 'watch';
  if (expected) return 'amber';
  if (alert) return 'red';
  if (watch) return 'amber';
  const value = typeof check.value === 'string' ? check.value.trim() : '';
  const title = typeof check.title === 'string' ? check.title.trim() : '';
  const text = (value || title).toLowerCase();
  if (!text) return 'grey';
  const id = check.id;
  if ((id === 'mint' || id === 'freeze' || /authority/.test(text)) && /revoked|not set|no mint or freeze authority/.test(text)) return 'green';
  if ((id === 'lp' || check.status === 'burned' || check.status === 'locked') && (check.status === 'burned' || check.status === 'locked' || text === 'burned' || text === 'locked')) return 'green';
  if ((id === 'token2022' || /flag/.test(text)) && /^none\b|no extension|none in the mint/.test(text)) return 'green';
  if (id === 'top10' && check.onChain === true) {
    const share = sharePercent(value);
    if (share == null) return 'grey';
    if (share >= SHARE_RISK) return 'red';
    if (share >= SHARE_CAUTION) return 'amber';
    return 'green';
  }
  if (id === 'creator' && check.thirdParty !== true && value) {
    const share = creatorSupplyShare(check);
    if (share == null) return 'grey';
    if (share >= SHARE_RISK) return 'red';
    if (share >= SHARE_CAUTION) return 'amber';
    return 'green';
  }
  return 'grey';
}

/** Supply share for a finished creator balance. A balance without a share stays informational. */
export function creatorSupplyShare(check) {
  if (!check || check.id !== 'creator' || check.thirdParty === true) return null;
  const stored = check.supplyPercent;
  if (typeof stored === 'number' && Number.isFinite(stored) && stored >= 0 && stored <= 100) return stored;
  return sharePercent(check.value);
}

function outsideRiskCounts(check) {
  if (check?.counted === false || check?.thirdParty === true) return true;
  return lpNftUnread(check);
}

export function toneCounts(checks) {
  const counts = { green: 0, amber: 0, red: 0, grey: 0 };
  for (const check of Array.isArray(checks) ? checks : []) {
    if (outsideRiskCounts(check)) continue;
    const tone = readoutTone(check);
    const weight = Number.isInteger(check?.weight) && check.weight > 0 ? check.weight : 1;
    counts[tone] += weight;
  }
  return counts;
}

/** View tone. Colour still comes from readoutTone, which reads alert and expected flags. */
export function designTone(check) {
  const tone = readoutTone(check);
  if (tone === 'green') return 'safe';
  if (tone === 'amber') return 'watch';
  if (tone === 'red') return 'risk';
  return 'idle';
}

/** The word that must sit beside the icon. Holder count is informational, not a verdict. */
export function toneLabel(check) {
  if (check?.thirdParty === true) return 'Info';
  if (lpNftUnread(check)) return 'Info';
  const tone = designTone(check);
  if (tone === 'safe') return 'Clean';
  if (tone === 'watch') return 'Watch';
  if (tone === 'risk') return 'Concern';
  if (check?.id === 'holders' && check?.value) return 'Info';
  if (check?.id === 'top10' && sharePercent(check?.value) != null) return 'Info';
  if (check?.id === 'creator' && check?.value && check?.thirdParty !== true && creatorSupplyShare(check) == null) return 'Info';
  return 'Not checked';
}

/** The Info pill does not mean the lock was verified. NFT pools keep this note. */
export function lpUnreadNote(check) {
  return lpNftUnread(check) ? LP_LOCK_UNREAD : '';
}

export function claimTone(status) {
  if (status === 'match') return { tone: 'safe', label: 'Matches' };
  if (status === 'mismatch') return { tone: 'risk', label: 'Differs' };
  return { tone: 'idle', label: 'Not checked' };
}

function percentIn(title) {
  const match = /(?:(less than|more than|[<>])\s*)?(\d+(?:\.\d+)?)%/i.exec(typeof title === 'string' ? title : '');
  if (!match) return null;
  const bound = match[1]?.toLowerCase();
  if (bound === 'less than' || bound === '<') return '<' + match[2];
  if (bound === 'more than' || bound === '>') return '>' + match[2];
  return match[2];
}

function lpFigureTitle(pick, pct) {
  if (pick.status === 'withdrawn') return 'Liquidity withdrawn';
  if (pick.lpWalletCount !== 1) return 'LP shares held in wallets';
  const majority = !pct.startsWith('<') && Number(pct.replace(/^>/, '')) > 50;
  return majority ? 'One wallet holds most of the LP shares' : 'LP shares held by one wallet';
}

function heroRank(row) {
  const title = row?.title || '';
  if (row?.status === 'withdrawn' || row?.status === 'withdrawable') return 0;
  if (/^(\d+) wallets other than the creation fee payer bought/.test(title)) return 1;
  if (/^Mint authority is active/.test(title)) return 2;
  if (/top \d+ token accounts hold|one token account holds/i.test(title)) return 3;
  return 4;
}

const IDLE_COUNT_SENTENCE = 'Not enough evidence to call it safe. Open any grey card to see why.';
const CLEAN_SENTENCE = 'Nothing concerning in what we checked';

function figureFrom(pick) {
  const tone = designTone(pick);
  const title = pick.title;
  const pct = percentIn(title);
  const early = /^(\d+) wallets other than the creation fee payer bought/.exec(title);
  const scored = tone === 'risk' || tone === 'watch';
  if (scored && early) {
    return {
      value: early[1],
      unit: countWord(Number(early[1]), 'wallet', 'wallets'),
      title: 'bought in the first 3 slots',
      sentence: pick.href ? 'Other than the creation fee payer. Each wallet has a receipt.' : 'Other than the creation fee payer.',
      tone,
    };
  }
  if (scored && /^Mint authority is active/.test(title)) {
    return { value: 'Live', unit: null, title: 'Mint authority is live', sentence: title, tone };
  }
  const lp = pick.status === 'withdrawable' || pick.status === 'withdrawn';
  const concentration = Boolean(pct && /top \d+|token accounts hold|reported supply|mint supply/i.test(title));
  if (scored && pct && (lp || concentration)) {
    return {
      value: pct,
      unit: '%',
      title: lp
        ? lpFigureTitle(pick, pct)
        : (/one token account holds/i.test(title) ? 'One token account holds a large share' : 'Top holders are concentrated'),
      sentence: title,
      tone,
    };
  }
  return { value: null, unit: null, title, sentence: title, tone };
}

/**
 * The giant figure on the verdict card.
 * Ladder: highest-severity concern, then the most important watch, then the unchecked count, then all clean.
 * A percent or wallet count becomes a figure only from a concern or a watch. An all-clean reading has no figure.
 * @param {Array<{title?:string,alert?:boolean,expected?:boolean,watch?:boolean,level?:string,status?:string,lpWalletCount?:number,unknown?:boolean,href?:string}>} rows
 * @param {string} [headline]
 * @param {{ notChecked?: number }} [options]
 */
export function heroFigure(rows, headline = '', options = {}) {
  const notChecked = Number.isInteger(options?.notChecked) && options.notChecked > 0 ? options.notChecked : 0;
  const list = (Array.isArray(rows) ? rows : []).filter(row => row && typeof row.title === 'string' && row.title && row.unknown !== true && row.level !== 'unknown');
  const concerns = list.filter(row => (row.alert === true || row.level === 'concern' || row.status === 'withdrawn' || row.status === 'withdrawable') && row.expected !== true);
  const watches = list.filter(row => concerns.indexOf(row) === -1 && (row.expected === true || row.watch === true || row.level === 'watch'));
  const ranked = items => [...items].sort((a, b) => heroRank(a) - heroRank(b));
  const pick = ranked(concerns)[0] || ranked(watches)[0] || null;
  if (!pick) {
    if (notChecked > 0) {
      return { value: String(notChecked), unit: countWord(notChecked, 'check', 'checks') + ' not read', title: 'Not enough evidence', sentence: IDLE_COUNT_SENTENCE, tone: 'idle' };
    }
    if (headline === 'No major flags found in checked evidence') {
      return { value: null, unit: null, title: CLEAN_SENTENCE, sentence: CLEAN_SENTENCE, tone: 'safe' };
    }
    if (typeof headline === 'string' && headline.startsWith('Not enough evidence')) {
      return { value: null, unit: null, title: 'Not enough evidence', sentence: null, tone: 'idle' };
    }
    return { value: null, unit: null, title: null, sentence: null, tone: 'idle' };
  }
  return figureFrom(pick);
}

/**
 * Apply the idle-count step when the page headline was downgraded or some checks were not read.
 * A concern or watch figure from the fact list stays. Its tone is the fact's tone.
 */
export function presentHero(hero, shownHeadline, notChecked = 0) {
  if (hero && (hero.tone === 'risk' || hero.tone === 'watch')) return hero;
  const count = Number.isInteger(notChecked) && notChecked > 0 ? notChecked : 0;
  const downgraded = typeof shownHeadline === 'string' && shownHeadline.startsWith('Not enough evidence');
  if (count > 0) return heroFigure([], 'Not enough evidence', { notChecked: count });
  if (downgraded) return heroFigure([], shownHeadline);
  return hero;
}

/** A claim agrees with the chain, disagrees, or was not checked. */
export function claimStatus(id, chain = {}) {
  if (id === 'lp-burned') {
    const lp = chain.lp;
    if (!lp || lp.unavailable) return 'unchecked';
    const reason = typeof lp.reason === 'string' ? lp.reason : '';
    const checked = lp.status === 'burned' || lp.status === 'locked' || lp.status === 'withdrawable' || lp.status === 'withdrawn';
    if (!checked || lp.status === 'not-verified' || /nft|not decoded|not checked/i.test(reason)) return 'unchecked';
    // A mixed pool can include a direct burn or a reserved minimum. Neither proves the scope of the claim.
    const burned = lp.ladder?.burned;
    if ((lp.status === 'withdrawable' || lp.status === 'locked') && burned && burned !== '0') return 'unchecked';
    return lp.status === 'burned' ? 'match' : 'mismatch';
  }
  if (id === 'mint-revoked') {
    if (chain.mintAuthority === 'absent') return 'match';
    if (chain.mintAuthority === 'active') return 'mismatch';
    return 'unchecked';
  }
  if (id === 'dev-held') {
    if (!chain.creatorChecked || !chain.creatorSampled) return 'unchecked';
    return chain.creatorSale ? 'mismatch' : 'match';
  }
  return 'unchecked';
}

/** Liquidity is implausible when it dwarfs volume above the spoof floor. */
export function liquidityImplausible(liquidityUsd, volumeUsd) {
  if (!Number.isFinite(liquidityUsd) || liquidityUsd < 0) return true;
  if (liquidityUsd < LIQUIDITY_FLOOR) return false;
  if (volumeUsd == null || !Number.isFinite(volumeUsd)) return false;
  if (volumeUsd <= 0) return true;
  return liquidityUsd > volumeUsd * LIQUIDITY_VOLUME_MULTIPLE;
}

/**
 * Flag a thin-volume pool, and any non-allowlisted quote that outsizes the best allowlisted pool.
 * @param {Array<{ liquidityUsd: number, volumeUsd?: number | null, quoteMint?: string }>} rows
 */
function poolVolume(row) {
  const value = row?.volumeUsd ?? row?.volume24hUsd;
  return Number.isFinite(value) ? value : null;
}

function poolPrice(row) {
  return Number.isFinite(row?.priceUsd) && row.priceUsd > 0 ? row.priceUsd : null;
}

export function flagPools(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const allowlisted = list.filter(row => allowlistedQuote(row.quoteMint) && !liquidityImplausible(row.liquidityUsd, poolVolume(row)));
  const best = allowlisted.reduce((max, row) => Math.max(max, row.liquidityUsd), 0);
  const traded = list.filter(row => allowlistedQuote(row.quoteMint) && poolVolume(row) > 0 && poolPrice(row));
  const anchor = traded.reduce((pick, row) => !pick || poolVolume(row) > poolVolume(pick) ? row : pick, null);
  const anchorPrice = poolPrice(anchor);
  return list.map(row => {
    const ratio = liquidityImplausible(row.liquidityUsd, poolVolume(row));
    const knownQuote = typeof row.quoteMint === 'string' && row.quoteMint.length > 0;
    const fakeQuote = knownQuote && !allowlistedQuote(row.quoteMint) && (allowlisted.length === 0 || row.liquidityUsd > best);
    const price = poolPrice(row);
    const times = anchor && anchorPrice && price && row !== anchor ? price / anchorPrice : 1;
    const outlier = times >= 10 || times <= 0.1;
    return { ...row, flagged: Boolean(ratio || fakeQuote || outlier) };
  });
}

const subscript = count => String(count).replace(/\d/g, digit => SUB[digit]);
const compactUsd = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', notation: 'compact',
  maximumFractionDigits: 1, maximumSignificantDigits: 3,
});

/** Grouped counts stay exact. A longer count uses compact notation so it stays one token. */
export function formatCompactCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const exact = value.toLocaleString('en-US');
  if (exact.length <= 7) return exact;
  const shown = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value).replace(/\s/g, '');
  return /^\d[\d.]*[KMBT]$/.test(shown) ? shown : exact;
}

/** Compact dollars with a hard cap, so a huge value cannot grow extra digits or a second suffix. */
export function formatCompactUsd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const sign = value < 0 ? -1 : 1;
  const magnitude = Math.min(Math.abs(value), 1e12);
  if (sign > 0 && magnitude > 0 && magnitude < 0.01) return '<$0.01';
  const shown = compactUsd.format(sign * magnitude).replace(/\s/g, '');
  return /^<?\$\d[\d.,]*[KMBT]?$/.test(shown) ? shown : null;
}

/** Significant digits. Tiny prices use a subscript zero count. Zero and non-finite values stay hidden. */
export function formatTokenPrice(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  let text;
  if (value >= 1000) {
    text = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 4 }).format(value);
  } else if (value >= 1) {
    const digits = value >= 100 ? 2 : 4;
    text = '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits });
  } else if (value >= 0.001) {
    const sig = Number(value.toPrecision(4));
    text = sig >= 0.1
      ? '$' + sig.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
      : '$' + String(sig);
  } else {
    const fixed = value.toFixed(12).replace(/0+$/, '');
    const tiny = /^0\.(0{3,})([1-9]\d*)$/.exec(fixed);
    text = tiny ? '$0.0' + subscript(tiny[1].length) + tiny[2].slice(0, 4) : '$' + fixed.replace(/\.$/, '');
  }
  if (!text || text === '$0' || /e/i.test(text)) return null;
  return text;
}

export function adjustSupply(raw, decimals) {
  if (typeof raw !== 'string' || !/^\d{1,20}$/.test(raw)) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const units = BigInt(raw);
  if (decimals === 0) return units.toLocaleString('en-US');
  const padded = raw.padStart(decimals + 1, '0');
  const whole = BigInt(padded.slice(0, -decimals)).toLocaleString('en-US');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}

export function ageLabel(iso, now = Date.now()) {
  const time = Date.parse(iso || '');
  if (!Number.isFinite(time) || time > now + 120_000) return null;
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 3600) return Math.max(1, Math.floor(seconds / 60)) + 'm';
  if (seconds < 86_400) return Math.floor(seconds / 3600) + 'h';
  if (seconds < 60 * 86_400) return Math.floor(seconds / 86_400) + 'd';
  return new Date(time).toISOString().slice(0, 10);
}
