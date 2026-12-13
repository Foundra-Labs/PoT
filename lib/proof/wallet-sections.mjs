import { knownIssuer } from './known-issuers.mjs';
import { countLabel, countPhrase, countWord, joinClauses } from './count-label.mjs';

/** A known issuer mint with its own freeze or mint authority. Matched by address, never by symbol. */
export function expectedIssuerHolding(row) {
  return Boolean(row && (row.expectedIssuer === true || (row.level === 'Known issuer' && knownIssuer(row.mint))));
}

/**
 * Pull allowlisted issuer holdings out of the risky list and out of the watch count.
 * A cached briefing may still mark them amber; the displayed counts follow the rows.
 */
export function presentWalletBriefing(briefing) {
  const rows = Array.isArray(briefing?.risky) ? briefing.risky : [];
  const carried = (Array.isArray(briefing?.expected) ? briefing.expected : []).filter(expectedIssuerHolding);
  const pulled = rows.filter(expectedIssuerHolding);
  const seen = new Set(carried.map(row => row.mint));
  const expected = [...carried, ...pulled.filter(row => !seen.has(row.mint))];
  const counts = { green: 0, amber: 0, red: 0, grey: 0, ...(briefing?.counts || {}) };
  const pulledWatch = pulled.filter(row => !row.impersonation && (row.tone === 'red' || row.tone === 'amber'));
  if (pulled.length) {
    const amberRows = pulled.filter(row => row.tone === 'amber').length;
    counts.amber = Math.max(0, Number(counts.amber) - amberRows);
    counts.green = Number(counts.green) + amberRows;
  }
  const flagged = Number.isFinite(briefing?.flagged)
    ? Math.max(0, briefing.flagged - pulledWatch.length)
    : flaggedHoldings(rows.filter(row => !expectedIssuerHolding(row)));
  return { ...briefing, risky: rows.filter(row => !expectedIssuerHolding(row)), expected, counts, flagged };
}

/** Copy for an empty wallet section. A down source is Not checked, never Clean. */
export function emptySection(briefing, key) {
  const checked = Number.isFinite(briefing?.checked) ? briefing.checked : 0;
  const coverage = Array.isArray(briefing?.coverage) ? briefing.coverage : [];
  const coverageOk = coverage.length > 0 && coverage.every(row => row?.status === 'ok');
  const priceOk = briefing?.priceStatus === 'ok';
  const mintOk = briefing?.mintStatus === 'ok';
  const listingOk = briefing?.listingStatus === 'ok' || briefing?.listingStatus === 'hidden';
  const airdropOk = briefing?.airdropStatus === 'ok';
  const holdingsOk = priceOk && mintOk && coverageOk;
  const sourcesOk = holdingsOk && listingOk && airdropOk;
  if (sourcesOk && checked === 0 && Number(briefing?.total) === 0) {
    return { tone: 'grey', label: 'None', text: 'No tokens to check' };
  }
  if (key === 'authorities' && briefing?.authorityStatus === 'partial') {
    const n = Number.isSafeInteger(briefing.accountsChecked) ? briefing.accountsChecked : 0;
    return { tone: 'grey', label: 'Info', text: 'Checked newest ' + n + ' accounts' };
  }
  if (key === 'authorities' && briefing?.authorityStatus === 'unavailable') {
    return { tone: 'grey', label: 'Not checked', text: 'Owner changes were not read' };
  }
  const ready = checked > 0 && {
    risky: holdingsOk,
    approvals: coverageOk,
    authorities: coverageOk && briefing.authorityStatus === 'ok',
    fakes: holdingsOk && listingOk,
    clean: holdingsOk && listingOk && airdropOk,
  }[key] === true;
  const noun = {
    risky: 'risky tokens',
    approvals: 'approvals',
    authorities: 'authority changes',
    fakes: 'fake or impersonation tokens',
    clean: 'fully checked tokens',
  }[key];
  if (!ready) return { tone: 'grey', label: 'Not checked', text: 'Not checked: source unavailable' };
  if (key === 'authorities') return { tone: 'green', label: 'Clean', text: 'No authority changes in recent transactions.' };
  return { tone: 'green', label: 'Clean', text: 'No ' + noun + ' found in the ' + countLabel(checked, 'checked token', 'checked tokens') + '.' };
}

/** Named reads that did not return. One entry per failed source, not per section. */
export function failedSources(briefing) {
  const failed = [];
  if (briefing?.priceStatus === 'unavailable') failed.push('prices');
  if (briefing?.listingStatus === 'unavailable') failed.push('token names');
  if (briefing?.mintStatus === 'unavailable') failed.push('mint accounts');
  if (briefing?.airdropStatus === 'unavailable') failed.push('airdrop check');
  if (briefing?.authorityStatus === 'unavailable') failed.push('owner changes');
  for (const row of briefing?.coverage || []) {
    if (row?.status !== 'ok') failed.push('token program');
  }
  return failed;
}

/**
 * Five or more failed reads collapse to one card. Fewer failures stay in their sections.
 * @returns {{ title: string, reason: string } | null}
 */
export function couldNotRead(briefing) {
  const failed = failedSources(briefing);
  if (failed.length < 5) return null;
  return {
    title: "We couldn't read this wallet right now",
    reason: failed.join(', ') + ': source unavailable',
  };
}

/** Some reads failed, but not enough to replace the briefing with one card. */
export function partialRead(briefing) {
  const failed = failedSources(briefing);
  if (!failed.length || failed.length >= 5) return null;
  return { reason: failed.join(', ') + ': source unavailable' };
}

export function sourceNotes(briefing) {
  const notes = [];
  if (briefing?.priceStatus === 'unavailable') notes.push('Prices: source unavailable');
  if (briefing?.listingStatus === 'unavailable') notes.push('CoinGecko names: source unavailable');
  if (briefing?.mintStatus === 'unavailable') notes.push('Mint accounts: source unavailable');
  for (const row of briefing?.coverage || []) {
    if (row?.status !== 'ok') notes.push('Token program: source unavailable');
  }
  if (briefing?.airdropStatus === 'unavailable') notes.push('Airdrop check: source unavailable');
  return notes;
}

export function checkedLine(briefing) {
  if (!Number.isFinite(briefing?.checked) || !Number.isFinite(briefing?.total)) return '';
  return briefing.checked + ' of ' + briefing.total + ' checked';
}

/** Five decimal SOL. 2039280 lamports is 0.00204 SOL. A positive amount is never shown as zero. */
export function formatAccountSol(lamports) {
  let value;
  try { value = BigInt(lamports); } catch { return ''; }
  if (value <= 0n) return '';
  const rounded = (value + 5_000n) / 10_000n;
  if (rounded <= 0n) {
    const raw = value.toString().padStart(10, '0');
    return raw.slice(0, -9) + '.' + raw.slice(-9).replace(/0+$/, '');
  }
  const text = rounded.toString().padStart(6, '0');
  const frac = text.slice(-5).replace(/0+$/, '');
  return text.slice(0, -5) + '.' + (frac || '0');
}

/** Read-only rent figure. The chip uses the same formatter as each row, on the exact lamport total. */
export function rentLine(rent) {
  if (!rent || rent.status !== 'ok') return '';
  const accounts = Number(rent.accounts);
  if (!Number.isInteger(accounts) || accounts < 1) return '';
  if (typeof rent.lamports !== 'string' || !/^\d+$/.test(rent.lamports)) return '';
  const sol = formatAccountSol(rent.lamports);
  if (!sol) return '';
  return sol + ' SOL reclaimable · ' + countLabel(accounts, 'empty account', 'empty accounts');
}

/** "as of HH:MM UTC" from an ISO read time. A missing clock is blank. */
export function rentAsOf(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso)) return '';
  return 'as of ' + iso.slice(11, 16) + ' UTC';
}

/** Shown under a real rent figure. An unread figure has no explainer. */
export function rentHint(rent) {
  if (!rentLine(rent)) return '';
  return 'Closing empty accounts returns the rent.';
}

function isRedOwner(row) {
  return row?.kind === 'owner' && row.inbound !== true;
}

/** Concerns, delegate approvals, and owner changes that are not an inbound transfer. */
export function attentionCount(briefing) {
  const red = Number(briefing?.counts?.red) || 0;
  const approvals = Array.isArray(briefing?.delegates) ? briefing.delegates.length : 0;
  const owners = (briefing?.authorities || []).filter(isRedOwner).length;
  return red + approvals + owners;
}

function hasWatch(briefing) {
  if ((Number(briefing?.counts?.amber) || 0) > 0) return true;
  return (briefing?.authorities || []).some(row => row && !isRedOwner(row));
}

/**
 * Green only when every source returned, at least one token was checked, and nothing is a watch.
 * Failed reads and an empty check stay idle. Watch rows stay watch.
 */
export function walletHeroTone(briefing) {
  if (attentionCount(briefing) > 0) return 'risk';
  if (hasWatch(briefing)) return 'watch';
  const checked = Number.isFinite(briefing?.checked) ? briefing.checked : 0;
  if (failedSources(briefing).length > 0 || checked <= 0 || briefing?.partials?.length) return 'idle';
  return 'safe';
}

export function attentionHeadline(count) {
  return countWord(count, 'thing', 'things') + ' ' + (Number(count) === 1 ? 'needs' : 'need') + ' attention now';
}

function accountsRead(briefing) {
  const coverage = Array.isArray(briefing?.coverage) ? briefing.coverage : [];
  return coverage.length > 0 && coverage.every(row => row?.status === 'ok');
}

/**
 * One line under the wallet figure. Each clause needs its source to have returned.
 * An unread source is left out, including a zero that would stand in for it.
 */
export function walletHeroSummary(briefing) {
  if (!briefing) return '';
  const readAccounts = accountsRead(briefing);
  const readMints = briefing.mintStatus === 'ok' && readAccounts;
  const readNames = readMints && (briefing.listingStatus === 'ok' || briefing.listingStatus === 'hidden');
  const holdings = (briefing.risky || []).filter(row => !expectedIssuerHolding(row));
  const findings = [];
  const say = (count, singular, plural) => countPhrase(count, singular, plural, findings.length === 0);
  const delegates = Array.isArray(briefing.delegates) ? briefing.delegates : null;
  if (readAccounts && delegates) {
    const unlimited = delegates.length > 0 && delegates.every(row => String(row.amount) === '18446744073709551615');
    if (delegates.length > 0) findings.push(say(delegates.length, unlimited ? 'unlimited approval' : 'approval', unlimited ? 'unlimited approvals' : 'approvals'));
  }
  const counted = briefing.counts && Number.isFinite(Number(briefing.flagged));
  if (readNames) {
    const fakes = counted
      ? Math.max(0, Number(briefing.counts.red) + Number(briefing.counts.amber) - Number(briefing.flagged))
      : holdings.filter(row => row.impersonation).length;
    if (fakes > 0) findings.push(say(fakes, 'fake token', 'fake tokens'));
  }
  if (readMints) {
    const risky = counted
      ? Number(briefing.flagged)
      : holdings.filter(row => !row.impersonation && (row.tone === 'red' || row.tone === 'amber')).length;
    if (risky > 0) findings.push(say(risky, 'risky token', 'risky tokens'));
  }
  const checked = [];
  if (readMints && Number(briefing.checked) > 0) checked.push(countLabel(briefing.checked, 'token', 'tokens'));
  if (readAccounts && delegates && delegates.length > 0) checked.push(countLabel(delegates.length, 'approval', 'approvals'));
  const head = joinClauses(findings);
  const tail = checked.length ? joinClauses(checked) + ' checked.' : '';
  return [head ? head + '.' : '', tail].filter(Boolean).join(' ');
}

/** Keep the first page's coverage when a later page omits it. */
export function mergeWalletPage(current, data, offset) {
  if (!(offset && current)) return data;
  return {
    ...data,
    risky: [...(current.risky || []), ...(data.risky || [])],
    holdings: current.holdings,
    expected: current.expected,
    delegates: current.delegates,
    partials: current.partials?.length ? current.partials : data.partials,
    authorities: current.authorities,
    authorityStatus: current.authorityStatus || data.authorityStatus,
    checks: current.checks,
    coverage: current.coverage,
    rent: current.rent || data.rent,
    flagged: Number.isFinite(data?.flagged) ? data.flagged : current.flagged,
  };
}

/** Every holding the page should draw: unread prices, plus grey rows that arrive on a later page. */
export function shownHoldings(briefing) {
  const risky = Array.isArray(briefing?.risky) ? briefing.risky : [];
  const holdings = Array.isArray(briefing?.holdings) ? briefing.holdings : [];
  const expected = new Set((Array.isArray(briefing?.expected) ? briefing.expected : []).map(row => row?.mint).filter(Boolean));
  const flagged = new Set(risky.filter(row => row?.impersonation || row?.tone === 'red' || row?.tone === 'amber').map(row => row.mint));
  const quiet = risky.filter(row => row && !row.impersonation && row.tone !== 'red' && row.tone !== 'amber' && !expected.has(row.mint));
  const seen = new Set(quiet.map(row => row.mint));
  const unread = holdings.filter(row => row?.pricesUnread === 'prices not read' && !flagged.has(row.mint) && !expected.has(row.mint) && !seen.has(row.mint));
  return [...unread, ...quiet];
}

/** Flagged holdings that are not also listed as impersonators. */
export function flaggedHoldings(rows) {
  return (rows || []).filter(row => !row?.impersonation && (row.tone === 'red' || row.tone === 'amber')).length;
}

/** Priced rows whose dollar figure came from CoinGecko or GeckoTerminal. DEX Screener is not that credit. */
export function walletShareSources(rows) {
  const sources = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.usdText !== 'string' || row.usdText[0] !== '$') continue;
    const source = row.source === 'CoinGecko' || row.source === 'GeckoTerminal' ? row.source : '';
    if (!source || seen.has(source)) continue;
    seen.add(source);
    sources.push(source);
  }
  return sources;
}
