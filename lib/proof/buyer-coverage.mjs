/** Explicit sample size, window, and partial-coverage flags for unique-buyer counts. */

const UNITS = new Set(['transactions', 'signatures', 'blocks', 'pools']);
const BASES = new Set(['unique-buyers-in-sample', 'newly-seen-in-sample', 'newly-created-account']);
export const WINDOW_SECONDS = Object.freeze({ m5: 300, h1: 3600, h24: 86400 });

const countOrNull = value => {
  if (value == null || value === '') return null;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};
const instant = value => {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (Math.abs(value) < 1e12 ? value * 1000 : value) : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const stamp = iso => iso ? iso.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC') : null;
const clean = (value, max = 280) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
const labelFor = unit => unit === 'pools' ? 'Pools' : unit.charAt(0).toUpperCase() + unit.slice(1);

function sizeClause(examined, available, unit) {
  const name = labelFor(unit);
  if (examined == null) return `${name} examined: not returned.`;
  if (available == null) return `${name} examined: ${examined.toLocaleString('en-US')}. This read does not include a total beyond it.`;
  return `${name} examined: ${examined.toLocaleString('en-US')} of ${available.toLocaleString('en-US')}.`;
}

function windowClause(coveredStart, coveredEnd, requestedStart, requestedEnd) {
  const covered = coveredStart && coveredEnd
    ? `Window covered: ${stamp(coveredStart)} to ${stamp(coveredEnd)}.`
    : coveredEnd
      ? `Window covered: through ${stamp(coveredEnd)}.`
      : coveredStart
        ? `Window covered: from ${stamp(coveredStart)}.`
        : '';
  const requested = requestedStart && requestedEnd
    ? ` Requested window: ${stamp(requestedStart)} to ${stamp(requestedEnd)}.`
    : '';
  return covered + requested;
}

/**
 * Build the coverage record for a unique-buyer count or ranking.
 * Partial is true when the read is sampled, truncated, rate-limited, capped,
 * shorter than the requested window, missing a reported count, or a provider errored.
 */
export function uniqueBuyerCoverage(input = {}) {
  const unit = UNITS.has(input.unit) ? input.unit : 'transactions';
  const countBasis = BASES.has(input.countBasis) ? input.countBasis : 'unique-buyers-in-sample';
  const examined = countOrNull(input.examined);
  const available = countOrNull(input.available);
  const signaturesExamined = countOrNull(input.signaturesExamined);
  const signaturesAvailable = countOrNull(input.signaturesAvailable);
  const blocksRead = countOrNull(input.blocksRead);
  const blocksRequested = countOrNull(input.blocksRequested);
  const observedBuyers = countOrNull(input.observedBuyers);
  const invalid = [examined, available, signaturesExamined, signaturesAvailable, blocksRead, blocksRequested, observedBuyers].includes(undefined);
  const requestedStart = instant(input.requestedStart);
  const requestedEnd = instant(input.requestedEnd);
  const coveredStart = instant(input.coveredStart);
  const coveredEnd = instant(input.coveredEnd);
  const providerError = clean(input.providerError);
  const reasons = [];
  const add = (code, detail) => { if (!reasons.some(reason => reason.code === code)) reasons.push({ code, detail }); };

  if (invalid) add('provider-error', 'A reported sample size was not a usable count.');
  if (input.sampled) add('sampled', 'This is a bounded sample, not every buyer of the token.');
  if (input.truncated) add('truncated', clean(input.truncatedDetail) || 'The read stopped before the available records were included.');
  if (input.rateLimited) add('rate-limited', clean(input.rateLimitDetail) || 'The provider rate-limited this read.');
  if (input.capHit) add('cap', clean(input.capDetail) || 'A scan cap was reached before the requested history was read.');
  if (providerError) add('provider-error', providerError);
  if (!invalid && examined != null && available != null && examined < available) add('truncated', `${examined.toLocaleString('en-US')} of ${available.toLocaleString('en-US')} ${unit} were examined.`);
  if (!invalid && examined != null && available != null && examined > available) add('provider-error', 'The reported sample is larger than the reported total.');
  if (!invalid && signaturesExamined != null && signaturesAvailable != null && signaturesExamined < signaturesAvailable) {
    add('truncated', `${signaturesExamined.toLocaleString('en-US')} of ${signaturesAvailable.toLocaleString('en-US')} signatures were examined.`);
  }
  if (!invalid && blocksRead != null && blocksRequested != null && blocksRead < blocksRequested) {
    add('provider-error', `${blocksRequested - blocksRead} of ${blocksRequested} requested blocks were not read.`);
  }
  const windowShort = requestedStart && requestedEnd && coveredStart && coveredEnd &&
    (Date.parse(coveredStart) > Date.parse(requestedStart) || Date.parse(coveredEnd) < Date.parse(requestedEnd));
  if (input.shortWindow || windowShort) add('short-window', clean(input.shortWindowDetail) || 'The time actually covered is shorter than the requested window.');
  if (coveredStart && coveredEnd && Date.parse(coveredEnd) < Date.parse(coveredStart)) add('provider-error', 'The covered window ends before it starts.');
  if (examined === null && !invalid) add('unknown-sample', 'Sample size was not returned.');
  if (Array.isArray(input.rows) && input.rows.some(row => row?.buyersReported === false)) {
    add('unreported', 'Unique-buyer counts were not reported for every token. A missing count is not zero.');
  }
  const rankingShown = countOrNull(input.rankingShown);
  const rankingTotal = countOrNull(input.rankingTotal);
  if (!invalid && rankingShown != null && rankingTotal != null && rankingTotal > rankingShown) {
    add('cap', `The ranking shows ${rankingShown.toLocaleString('en-US')} of ${rankingTotal.toLocaleString('en-US')} tokens in this sample.`);
  }

  let comparable = true;
  let comparisonNote = clean(input.comparisonNote, 320) || 'Every ranked token uses this same coverage.';
  if (Array.isArray(input.rows)) {
    if (!input.rows.length) comparisonNote = 'No tokens are in this ranking.';
    else {
      const keys = input.rows.map(row => [row?.buyersReported === false ? 'missing' : 'reported', row?.coveredStart ?? '', row?.coveredEnd ?? '', row?.partial ? 'partial' : 'same'].join('|'));
      const unreported = input.rows.some(row => row?.buyersReported === false);
      if (new Set(keys).size > 1) {
        comparable = false;
        comparisonNote = 'These tokens were not counted with the same coverage. Do not compare their unique-buyer figures as if the counts were complete.';
      } else if (unreported) comparisonNote = 'Unique-buyer counts were not reported. Missing counts are not zero.';
      else comparisonNote = 'Tokens in this ranking share the same unique-buyer coverage. The counts are still limited to that coverage.';
    }
  }

  const partial = reasons.length > 0;
  const complete = !partial && examined !== null && (available == null || examined === available);
  const countLabel = countBasis === 'newly-created-account' ? 'Newly created accounts'
    : countBasis === 'newly-seen-in-sample' ? 'Newly seen in this sample'
      : complete ? 'Unique buyers' : 'Unique buyers in this sample';
  const basisNote = countBasis === 'newly-created-account'
    ? 'Counted only where a successful system create instruction was observed.'
    : countBasis === 'newly-seen-in-sample'
      ? 'First appearance in this sample is not evidence the account was newly created.'
      : complete
        ? 'Each buying wallet is counted once for the covered window.'
        : 'Each buying wallet is counted once inside this sample. The figure is not a complete unique-buyer total.';
  const countSentence = observedBuyers != null ? `${countLabel}: ${observedBuyers.toLocaleString('en-US')}.`
    : input.buyersUnreported ? `${countLabel}: not reported. A missing count is not zero.`
      : `${countLabel}.`;
  const signatures = signaturesExamined == null ? ''
    : signaturesAvailable == null
      ? ` Signatures examined: ${signaturesExamined.toLocaleString('en-US')}.`
      : ` Signatures examined: ${signaturesExamined.toLocaleString('en-US')} of ${signaturesAvailable.toLocaleString('en-US')}.`;
  const blocks = blocksRead == null ? ''
    : blocksRequested == null
      ? ` Blocks read: ${blocksRead.toLocaleString('en-US')}.`
      : ` Blocks read: ${blocksRead.toLocaleString('en-US')} of ${blocksRequested.toLocaleString('en-US')}.`;
  const limitNote = clean(input.limitNote, 360);
  const partialText = partial
    ? `Partial coverage: ${reasons.map(reason => reason.detail).join(' ')}`
    : 'Coverage is complete for this window.';
  const rankText = partial ? ' This ranking does not present the count as complete.' : '';
  const statement = [
    countSentence,
    basisNote,
    sizeClause(invalid ? null : examined, invalid ? null : available, unit) + signatures + blocks,
    windowClause(coveredStart, coveredEnd, requestedStart, requestedEnd),
    limitNote,
    partialText,
    comparisonNote + rankText,
  ].filter(Boolean).join(' ');

  return {
    examined: invalid ? null : examined,
    available: invalid ? null : available,
    unit,
    signaturesExamined: invalid ? null : signaturesExamined,
    signaturesAvailable: invalid ? null : signaturesAvailable,
    blocksRead: invalid ? null : blocksRead,
    blocksRequested: invalid ? null : blocksRequested,
    observedBuyers: invalid ? null : observedBuyers,
    window: { requestedStart, requestedEnd, coveredStart, coveredEnd },
    partial,
    reasons,
    statement,
    countBasis,
    countLabel,
    complete,
    comparable,
    comparisonNote,
  };
}

/** Shared finalized-block sample behind the buyer leaderboard. */
export function blockSampleCoverage(sample = {}, extra = {}) {
  const listed = Array.isArray(sample.blocks) ? sample.blocks : [];
  const times = listed.map(block => block?.time).filter(time => Number.isFinite(time));
  const requested = countOrNull(sample.requested);
  const unreadable = countOrNull(sample.unreadable);
  const missing = unreadable != null ? unreadable : requested != null ? Math.max(0, requested - listed.length) : 0;
  const read = requested != null ? Math.max(0, requested - missing) : listed.length;
  const transactions = sample.transactionsExamined == null ? null : countOrNull(sample.transactionsExamined);
  const signatures = sample.signaturesExamined == null ? null : countOrNull(sample.signaturesExamined);
  const fullyRead = requested != null && missing === 0 && requested > 0;
  return uniqueBuyerCoverage({
    examined: transactions,
    available: fullyRead && transactions != null ? transactions : null,
    unit: 'transactions',
    signaturesExamined: signatures,
    signaturesAvailable: fullyRead && signatures != null ? signatures : null,
    blocksRead: read,
    blocksRequested: requested === undefined ? null : requested,
    sampled: true,
    providerError: missing > 0 ? `${missing} of ${requested ?? read + missing} requested finalized blocks could not be read.` : null,
    coveredStart: times.length ? Math.min(...times) : extra.coveredStart ?? null,
    coveredEnd: times.length ? Math.max(...times) : extra.coveredEnd ?? null,
    rankingShown: extra.shown,
    rankingTotal: extra.ranked,
    limitNote: sample.plan?.slots?.length
      ? `Wallets seen buying in ${read} of ${sample.plan.slots.length} evenly sampled slots. These counts are lower bounds.`
      : extra.limitNote,
    comparisonNote: extra.comparisonNote || 'Every token on this board was counted from the same block sample.',
    observedBuyers: extra.observedBuyers,
    countBasis: 'unique-buyers-in-sample',
  });
}

/** Saved mint evidence that records slots but not the transactions inside them. */
export function savedBuyerCoverage(chain = {}) {
  const slots = Array.isArray(chain.slots) ? chain.slots.length : 0;
  const requested = countOrNull(chain.requested);
  return blockSampleCoverage({
    blocks: [],
    requested: requested === undefined ? slots : requested,
    unreadable: requested != null ? Math.max(0, requested - slots) : 0,
  }, {
    observedBuyers: countOrNull(chain.buyers) === undefined ? null : chain.buyers,
    coveredEnd: chain.observedAt,
    limitNote: 'This saved buyer sample lists returned slots. It does not record how many transactions were inside those blocks.',
    comparisonNote: 'This is one token from a shared block sample.',
  });
}

function rowWindow(row, windowKey, start, end) {
  const created = Number.isFinite(row?.createdAt) && row.createdAt > 0 ? row.createdAt : null;
  const buyers = row?.txns?.[windowKey]?.buyers ?? row?.buyers;
  const buyersReported = Number.isSafeInteger(buyers) && buyers >= 0;
  const coveredStart = created != null && start != null ? Math.max(created, start) : start;
  const short = created != null && start != null && created > start;
  return { buyersReported, coveredStart, coveredEnd: end, partial: short || !buyersReported };
}

/**
 * Provider pool ranking. Unique-buyer figures are wallet counts for the requested window, when the source reports them.
 * @param {{
 *   checkedAt?: number|null, partial?: boolean, poolsScanned?: number|null, poolsAvailable?: number|null,
 *   windowKey?: string, rows?: any[], rateLimited?: boolean, providerError?: string|null,
 *   shown?: number|null, qualified?: number|null, rateLimitDetail?: string|null,
 * }} [input]
 */
export function rankedBuyerCoverage(input = {}) {
  const {
    checkedAt, partial = false, poolsScanned = null, poolsAvailable = null, windowKey = 'h24', rows = [],
    rateLimited = false, providerError = null, shown = null, qualified = null, rateLimitDetail = null,
  } = input;
  const seconds = WINDOW_SECONDS[windowKey] ?? null;
  const end = Number.isFinite(checkedAt) ? checkedAt : null;
  const start = end != null && seconds != null ? end - seconds : null;
  const mapped = (Array.isArray(rows) ? rows : []).map(row => rowWindow(row, windowKey, start, end));
  const short = mapped.some(row => row.partial && row.buyersReported && row.coveredStart != null && start != null && row.coveredStart > start);
  const missingAge = (Array.isArray(rows) ? rows : []).some(row => !(Number.isFinite(row?.createdAt) && row.createdAt > 0));
  const varies = new Set(mapped.map(row => row.coveredStart ?? '')).size > 1;
  return uniqueBuyerCoverage({
    examined: poolsScanned,
    available: poolsAvailable,
    unit: 'pools',
    sampled: true,
    rateLimited,
    rateLimitDetail,
    providerError: providerError || (partial ? 'At least one market source did not return.' : null),
    requestedStart: start,
    requestedEnd: end,
    coveredStart: varies ? null : mapped[0]?.coveredStart ?? start,
    coveredEnd: varies ? null : end,
    shortWindow: short,
    shortWindowDetail: 'At least one pool is younger than the requested window, so its unique-buyer count covers less time.',
    rows: mapped,
    rankingShown: shown ?? mapped.length,
    rankingTotal: qualified ?? mapped.length,
    limitNote: missingAge && mapped.length ? 'Pool age was missing for at least one token, so its covered window may be shorter than the requested window.' : null,
  });
}

/** One exact pool on the token view. */
export function marketWindowBuyerCoverage(market, windowKey = 'h24', status = 'complete') {
  if (!market || typeof market !== 'object') return null;
  const buyers = market.txns?.[windowKey]?.buyers;
  const reported = Number.isSafeInteger(buyers) && buyers >= 0;
  const coverage = rankedBuyerCoverage({
    checkedAt: market.checkedAt,
    partial: status === 'partial' || status === 'unavailable',
    poolsScanned: 1,
    windowKey,
    rows: [{ createdAt: market.createdAt, txns: market.txns, buyers }],
    providerError: status === 'unavailable' ? 'The market source did not return for this pool.' : null,
    shown: 1,
    qualified: 1,
  });
  return uniqueBuyerCoverage({
    ...coverage,
    observedBuyers: reported ? buyers : null,
    buyersUnreported: !reported,
    comparisonNote: 'This count is for one pool, not a ranking across tokens.',
    rows: undefined,
    rankingShown: null,
    rankingTotal: null,
    sampled: true,
    providerError: status === 'unavailable' ? 'The market source did not return for this pool.'
      : status === 'partial' ? 'The market source returned partial data.'
        : !reported ? 'The market source did not report a unique-buyer count for this window. That is not zero.' : null,
    coveredStart: coverage.window.coveredStart,
    coveredEnd: coverage.window.coveredEnd,
    requestedStart: coverage.window.requestedStart,
    requestedEnd: coverage.window.requestedEnd,
    examined: 1,
    available: null,
    unit: 'pools',
    shortWindow: coverage.reasons.some(reason => reason.code === 'short-window'),
  });
}

/**
 * Token investigation sample: decoded mint- or wallet-address transactions.
 * @param {{
 *   decoded?: number|null, window?: string|null, generatedAt?: string|null,
 *   eventStart?: number|string|null, eventEnd?: number|string|null,
 *   warnings?: string[], filtersActive?: boolean, observedBuyers?: number|null,
 * }} [input]
 */
export function tokenScanBuyerCoverage(input = {}) {
  const {
    decoded = null, window = null, generatedAt = null, eventStart = null, eventEnd = null,
    warnings = [], filtersActive = false, observedBuyers = null,
  } = input;
  const unavailable = (Array.isArray(warnings) ? warnings : []).find(text => typeof text === 'string' && /unavailable/i.test(text));
  return uniqueBuyerCoverage({
    examined: decoded,
    unit: 'transactions',
    signaturesExamined: decoded,
    sampled: true,
    capHit: typeof window === 'string' && /up to/i.test(window),
    truncated: Boolean(filtersActive),
    truncatedDetail: 'Filters are applied, so this buyer count is not the full decoded sample.',
    providerError: unavailable || null,
    coveredStart: eventStart,
    coveredEnd: eventEnd || generatedAt,
    observedBuyers,
    limitNote: typeof window === 'string' ? window : null,
    comparisonNote: 'Buying wallets are counted once inside this token sample.',
  });
}

const HISTORY_LIMIT = 2000;
/** Opening buyers from a deep launch scan. */
export function deepLaunchBuyerCoverage(report) {
  if (!report || typeof report !== 'object') return null;
  const status = report.status;
  const buyers = Array.isArray(report.buyers) ? report.buyers.length : null;
  return uniqueBuyerCoverage({
    examined: report.decoded,
    unit: 'transactions',
    signaturesExamined: report.fetched,
    signaturesAvailable: status === 'limit' ? HISTORY_LIMIT : null,
    sampled: true,
    capHit: status === 'limit',
    capDetail: `The scan stopped at ${HISTORY_LIMIT.toLocaleString('en-US')} indexed mint-address rows.`,
    truncated: status === 'stalled' || status === 'scanning',
    truncatedDetail: status === 'scanning'
      ? 'The scan is still running, so opening buyers are incomplete.'
      : 'Index pagination stopped before the mint-address history was exhausted.',
    coveredEnd: report.asOf,
    observedBuyers: buyers,
    limitNote: 'Opening buyers are wallets with a decoded buy in slots +0 through +24. Mint-address history can miss token-account activity. Reaching the end of indexed pages is still not a complete buyer census.',
    comparisonNote: 'Opening-buyer counts are for this mint only.',
  });
}

/** Prefer a stored coverage record, and derive one for older buyer-sample receipts. */
export function ensureBuyerCoverage(chain) {
  if (chain?.buyerCoverage?.statement && typeof chain.buyerCoverage.partial === 'boolean') return chain.buyerCoverage;
  return savedBuyerCoverage(chain || {});
}
