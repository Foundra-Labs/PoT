import { applyHolderThresholds, designTone, heroFigure } from './readout.mjs';
import { classifyReason, evidenceHref } from './reason-proof.mjs';

export const READING_ADVICE = 'This is not investment advice.';
export const LAUNCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const LAUNCH_BAR_EMPTY = 'No buys in the first 12 slots.';
export const LAUNCH_BAR_EARLY = 'Launch';
export const LAUNCH_BAR_LATER = 'Later';

export function launchIsRecent(createdAt, now = Date.now()) {
  const time = Date.parse(createdAt || '');
  if (!Number.isFinite(time)) return false;
  const age = now - time;
  return age >= 0 && age < LAUNCH_WINDOW_MS;
}

const launchSignature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/**
 * Twelve launch slots, or one dated line for an older mint.
 * A failed or incomplete slot read returns null so the card stays hidden.
 * @param {{ createdAt?: string, signature?: string, slot?: number, slotBuys?: number[] | null, now?: number }} [input]
 * @returns {null | { kind: 'date', text: string, href: string | null } | { kind: 'bars', counts: number[], sentence: string, links: { label: string, href: string }[] }}
 */
export function launchWindowModel({ createdAt, signature, slot, slotBuys, now = Date.now() } = {}) {
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) return null;
  const href = launchSignature.test(signature || '') ? 'https://solscan.io/tx/' + signature : null;
  if (!launchIsRecent(createdAt, now)) return { kind: 'date', text: 'Launched ' + createdAt.slice(0, 10) + '.', href };
  const countsOk = Array.isArray(slotBuys) && slotBuys.length === 12 && slotBuys.every(count => Number.isSafeInteger(count) && count >= 0);
  const slotOk = Number.isSafeInteger(slot) && slot >= 0;
  if (!href || !slotOk || !countsOk) return null;
  const end = slot + 11;
  const links = [
    { label: 'Launch transaction', href },
    { label: 'Launch slot', href: 'https://solscan.io/block/' + slot },
    { label: 'Slot ' + end.toLocaleString('en-US'), href: 'https://solscan.io/block/' + end },
  ];
  const empty = slotBuys.every(count => count === 0);
  return {
    kind: 'bars',
    counts: slotBuys.slice(),
    sentence: empty ? LAUNCH_BAR_EMPTY : 'Unique buying wallets in each of the first 12 slots.',
    links,
  };
}

export function creatorHoldingLine(amount, symbol) {
  if (typeof amount !== 'string' || !amount || typeof symbol !== 'string' || !symbol.trim()) return null;
  return 'Creator wallet holds ' + amount + ' ' + symbol.trim();
}

function bundleBuys(receipt) {
  const rows = receipt?.earlyBundle?.buys;
  if (!Array.isArray(rows)) return [];
  return rows.filter(row => row && typeof row.wallet === 'string' && typeof row.signature === 'string' && typeof row.slot === 'number');
}

/** The same fact list the token page gives plainReading: mint facts, a withdrawn or withdrawable LP, and the bundle signal. */
export function readingFacts({ facts, lp, bundle, receipt } = {}) {
  const rows = applyHolderThresholds(facts);
  if (lp?.status === 'withdrawn' || lp?.status === 'withdrawable') {
    const wallets = typeof lp.ladder?.wallets === 'string' ? lp.ladder.wallets : '';
    const largest = typeof lp.ladder?.largest === 'string' ? lp.ladder.largest : '';
    const single = /^\d+(?:\.\d+)?$/.test(largest) && largest === wallets && largest !== '0';
    const share = single ? largest : wallets;
    const measured = /^\d+(?:\.\d+)?$/.test(share) && share !== '0' && !/%/.test(lp.reason || '');
    const reason = lp.reason || (lp.status === 'withdrawn' ? 'Liquidity withdrawn' : 'LP is withdrawable');
    rows.push({
      title: measured ? share + '% of the LP can be withdrawn by ' + (single ? 'one wallet' : 'wallets') + '. ' + reason : reason,
      status: lp.status,
      href: lp.href,
      alert: true,
    });
  }
  const signal = bundle?.title ? bundle : null;
  const buys = signal ? [] : bundleBuys(receipt);
  if (signal) rows.push({ alert: true, title: signal.title, href: signal.href, detail: '', source: 'Solana', slot: 1 });
  else if (buys.length >= 2) {
    rows.push({
      alert: true,
      title: buys.length + ' wallets other than the creation fee payer bought in the creation slot or the next 3 slots',
      href: 'https://solscan.io/tx/' + buys[0].signature,
      detail: '',
      source: 'Solana',
      slot: 1,
    });
  }
  return rows;
}

export function demoCapacityMessage(retryMinutes) {
  const minutes = Number.isSafeInteger(retryMinutes) && retryMinutes > 0 && retryMinutes <= 1440 ? retryMinutes : 1;
  return 'Demo capacity reached, try again in ' + minutes + ' min';
}

function shownReasons(picked, rows) {
  const third = rows.filter(row => row.proof === 'third-party');
  const onChain = picked.filter(row => row.proof !== 'third-party');
  const issuer = onChain.length > 0 && onChain.every(row => row.expected);
  if (issuer) return [...onChain, ...third];
  const reserve = onChain.length > 0 ? 1 : 0;
  const thirdShown = third.slice(0, Math.max(0, 3 - reserve));
  const room = Math.max(reserve, 3 - thirdShown.length);
  return [...onChain.slice(0, room), ...thirdShown].slice(0, 3);
}

function reasonLinks(fact, href) {
  const links = [];
  for (const value of Array.isArray(fact?.links) ? fact.links : []) {
    const link = evidenceHref(value);
    if (link && !links.includes(link)) links.push(link);
  }
  if (href && !links.includes(href)) links.unshift(href);
  return links;
}

function reasonEvidence(fact) {
  const proof = classifyReason(fact);
  if (proof.proof === 'evidence') return { title: fact.title, href: proof.href, links: reasonLinks(fact, proof.href), unavailable: null, proof: 'evidence', thirdParty: '' };
  if (proof.proof === 'third-party') return { title: fact.title, href: null, links: [], unavailable: null, proof: 'third-party', thirdParty: proof.thirdParty };
  return { title: fact.title, href: null, links: [], unavailable: 'source unavailable', proof: '', thirdParty: '' };
}

/**
 * Deterministic headline for a token page. Missing evidence never becomes a clear bill.
 * @param {Array<{title?:string,alert?:boolean,level?:string,href?:string,status?:string,launchWindow?:boolean,detail?:string,source?:string,slot?:number,createdAt?:string}>} facts
 */
export function plainReading(facts, options = {}) {
  const recent = options.launchedAt ? launchIsRecent(options.launchedAt, options.now ?? Date.now()) : options.launchedAt === undefined;
  const rows = (Array.isArray(facts) ? facts : []).flatMap(fact => {
    if (!fact || typeof fact.title !== 'string' || !fact.title) return [];
    if (fact.launchWindow === true && !recent) return [];
    const evidence = reasonEvidence(fact);
    const thirdParty = evidence.proof === 'third-party';
    const asOf = typeof fact.asOf === 'string' && Number.isFinite(Date.parse(fact.asOf)) ? fact.asOf : null;
    return [{
      ...evidence,
      status: typeof fact.status === 'string' ? fact.status : null,
      asOf,
      alert: thirdParty ? false : (fact.alert === true || fact.level === 'concern' || fact.status === 'withdrawn' || fact.status === 'withdrawable'),
      expected: thirdParty ? false : fact.expected === true,
      watch: thirdParty ? false : fact.level === 'watch',
      unknown: thirdParty || fact.level === 'unknown',
    }];
  });
  const known = rows.filter(row => !row.unknown);
  const concerns = known.filter(row => row.alert && !row.expected);
  const watches = known.filter(row => row.watch && !row.expected);
  const expected = known.filter(row => row.expected);
  const headline = !known.length ? 'Not enough evidence'
    : concerns.length >= 2 ? 'High concern'
    : concerns.length || watches.length ? 'Some concerns'
    : expected.length ? 'Issuer-controlled token: expected issuer powers shown'
    : 'No major flags found in checked evidence';
  const picked = expected.length && !concerns.length && !watches.length
    ? expected
    : (concerns.length || watches.length ? [...concerns, ...watches] : known).slice(0, 3);
  return {
    headline,
    reasons: shownReasons(picked, rows).map(row => ({
      title: row.title, href: row.href, links: row.links, asOf: row.asOf, unavailable: row.unavailable, tone: designTone(row), proof: row.proof, thirdParty: row.thirdParty,
    })),
    advice: READING_ADVICE,
    heroFigure: heroFigure(known, headline),
  };
}

/**
 * The launch label clears when the read settles. Featured pages do not wait for a funding panel they do not show.
 * @param {{ native?: boolean, problem?: string, result?: { createdAt?: string } | null, silent?: boolean, automaticFunding?: boolean, now?: number }} [input]
 */
export function launchEvidenceSettled(input = {}) {
  const native = input.native === true;
  const problem = typeof input.problem === 'string' ? input.problem : '';
  const result = input.result || null;
  const silent = input.silent === true;
  const automaticFunding = input.automaticFunding === true;
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  if (!native && !problem && !result) return false;
  const recent = result?.createdAt ? launchIsRecent(result.createdAt, now) : false;
  return !(!silent && automaticFunding && recent);
}

export function launchStatusLine(kind, status, retryMinutes) {
  if (kind === 'no-anchor') return 'Mint creation was not in the indexed sample.';
  if (kind === 'older') return 'This mint launched more than a week ago. The live launch panel focuses on recent mints.';
  if (status === 429) return demoCapacityMessage(retryMinutes);
  return 'Launch source unavailable.';
}

/**
 * The homepage highlights only a current market sample, never cached rows after a failed refresh.
 * @template T
 * @param {{data:{rows:T[]}|null, phase:'loading'|'ready'|'failed', stale:boolean}} board
 */
export function marketLeads(board) {
  if (board.stale || board.phase === 'failed' || !board.data) return [];
  return board.data.rows.slice(0, 3);
}

/**
 * A returned check is not a safety verdict; missing evidence never clears a concern.
 * @param {Array<{level:string,title:string}>} checks
 */
export function overviewFinding(checks) {
  const concerns = checks.filter(check => check.level === 'concern');
  if (concerns.length) return {
    tone: 'concern',
    title: concerns.length === 1 ? '1 concern flagged' : concerns.length + ' concerns flagged',
    detail: concerns.slice(0, 2).map(check => check.title).join(' · '),
  };
  if (checks.some(check => check.level === 'watch' || check.level === 'unknown')) return {
    tone: 'review', title: 'Evidence still needs review',
    detail: 'No concern was flagged by the returned checks, but some evidence is unresolved.',
  };
  if (checks.some(check => check.level === 'observed')) return {
    tone: 'observed', title: 'No concern in the returned checks',
    detail: 'This result does not establish that the token is safe.',
  };
  return {
    tone: 'review', title: 'Not enough evidence for a finding',
    detail: 'No completed risk checks are available for this token.',
  };
}
