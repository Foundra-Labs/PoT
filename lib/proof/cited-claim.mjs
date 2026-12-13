import { POLICY } from './policy.mjs';

/** User-facing claim with the evidence that is allowed to support it. */
const POST = /^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{13,20}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,88}$/;
const LABELS = { observed: 'Observed', inferred: 'Inferred', unknown: 'Unknown', unverified: 'Unverified' };
const SENSITIVE = [
  ['ownership', /\b(owns|owned|ownership|beneficial owner)\b/i],
  ['control', /\b(controls|controlled|common control)\b/i],
  ['coordination', /\b(coordinated|coordination|colluded|collusion|cabal)\b/i],
  ['intent', /\b(intent|intended|motive)\b/i],
];
const TRADE = /\b(bought|sold|buys|sells|buy|sell|traded|trading|swapped|swap|accumulated|accumulation|distributed|distribution)\b/i;
const SOCIAL = /\b(posted|tweeted|announced|shilled)\b/i;
const DENIAL = /\b(does not|do not|did not|cannot|can't|never|not|no|without|unproven|unknown)\b/i;

const UNVERIFIED = {
  ownership: 'Unverified. Ownership is not established.',
  control: 'Unverified. Control is not established.',
  coordination: 'Unverified. Coordination is not established.',
  intent: 'Unverified. Intent is not established.',
  trade: 'Unverified. This trading claim has no post or transaction citation.',
  post: 'Unverified. This social claim has no post or transaction citation.',
  'account-age': 'Unverified. First appearance in this sample is not evidence the account was newly created.',
  default: 'Unverified. This claim has no post or transaction citation.',
};

export const NEWLY_SEEN_LABEL = 'Newly seen in this sample';
export const NEWLY_CREATED_LABEL = 'Newly created account';
const NEWLY_SEEN_NOTE = 'First appearance in this sample is not evidence the account was newly created.';

export function citationTime(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export function utcLabel(value) {
  const iso = citationTime(value) || (typeof value === 'string' ? value : '');
  if (!iso) return null;
  return iso.replace(/\.\d{3}Z$/, ' UTC').replace('T', ' ').replace(/Z$/, ' UTC');
}

export function normalizeCitation(input) {
  if (!input || typeof input !== 'object') return null;
  const at = citationTime(input.at);
  if (!at) return null;
  const postUrl = typeof input.postUrl === 'string' && POST.test(input.postUrl) ? input.postUrl : null;
  const signature = typeof input.signature === 'string' && SIGNATURE.test(input.signature) ? input.signature : null;
  if (!postUrl && !signature) return null;
  return { postUrl, signature, at };
}

function clauses(sentence) {
  return String(sentence).split(/\b(?:and|but)\b|[,;]/);
}

function clauseAsserts(sentence, pattern) {
  return clauses(sentence).some(clause => pattern.test(clause) && !DENIAL.test(clause));
}

export function assertedSubject(sentence) {
  if (typeof sentence !== 'string') return null;
  for (const [subject, pattern] of SENSITIVE) {
    if (clauseAsserts(sentence, pattern)) return subject;
  }
  return null;
}

function assertsTrade(sentence) {
  return clauseAsserts(sentence, TRADE);
}

function assertsSocial(sentence) {
  return clauseAsserts(sentence, SOCIAL);
}

function hasEvidence(value) {
  if (!value) return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function ruleById(id, policy = POLICY) {
  return (policy.rules || POLICY.rules).find(rule => rule.id === id) || null;
}

function collectCitations(list) {
  const citations = [];
  const seen = new Set();
  for (const raw of list || []) {
    const citation = normalizeCitation(raw);
    if (!citation) continue;
    const key = (citation.signature || '') + '|' + (citation.postUrl || '') + '|' + citation.at;
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push(citation);
  }
  return citations;
}

/**
 * Trading and social claims stay Unverified without a post URL or transaction
 * signature and a UTC time. Ownership, control, coordination, and intent stay
 * Unverified unless the named policy rule lists that subject and real evidence
 * is attached. Current published rules do not list those subjects.
 */
export function assessClaim(input = {}, policy = POLICY) {
  const citations = collectCitations(input.citations);
  const subject = typeof input.subject === 'string' ? input.subject : null;
  const sensitive = SENSITIVE.some(([name]) => name === subject);
  const rule = input.policyRule ? ruleById(input.policyRule, policy) : null;
  const ruleStatus = rule && (rule.status === 'observed' || rule.status === 'inferred') ? rule.status : null;
  const requested = input.requestedStatus === 'observed' || input.requestedStatus === 'inferred' || input.requestedStatus === 'unknown'
    ? input.requestedStatus : null;
  const supportsSubject = Boolean(sensitive && rule && Array.isArray(rule.subjects) && rule.subjects.includes(subject));
  let status = 'unverified';
  let asserted = false;
  if (sensitive) {
    if (supportsSubject && ruleStatus && hasEvidence(input.evidence) && citations.length) {
      status = ruleStatus;
      asserted = true;
    }
  } else if (input.policyRule) {
    if (ruleStatus && hasEvidence(input.evidence) && citations.length) {
      status = ruleStatus;
      asserted = true;
    }
  } else if ((input.kind === 'trading' || input.kind === 'social' || input.kind === 'chain') && citations.length && requested) {
    status = requested;
    asserted = true;
  }
  const text = asserted
    ? String(input.text || '').trim()
    : (UNVERIFIED[subject] || (input.kind === 'social' ? UNVERIFIED.post : input.kind === 'trading' ? UNVERIFIED.trade : UNVERIFIED.default));
  return {
    kind: input.kind || 'trading',
    subject,
    status,
    label: LABELS[status],
    text,
    citations: asserted ? citations : [],
    policyRule: asserted && rule ? rule.id : null,
    asserted,
  };
}

export function renderClaim(input) {
  const claim = input && typeof input.asserted === 'boolean' && input.label && input.status ? input : assessClaim(input || {});
  const citations = (claim.citations || []).map(citation => {
    const iso = citationTime(citation.at) || citation.iso || null;
    return {
      href: citation.href || (citation.signature ? 'https://solscan.io/tx/' + citation.signature : citation.postUrl),
      label: citation.label || (citation.signature ? citation.signature.slice(0, 4) + '…' + citation.signature.slice(-4) : 'Post'),
      iso,
      at: citation.at && String(citation.at).includes('UTC') ? citation.at : utcLabel(iso),
      signature: citation.signature || null,
      postUrl: citation.postUrl || null,
    };
  }).filter(citation => citation.href && citation.at);
  return { ...claim, citations };
}

export function renderClaimText(input) {
  const view = renderClaim(input);
  if (!view.asserted) return view.text;
  const cites = view.citations.map(citation => (citation.signature || citation.postUrl) + ' · ' + citation.at).join('; ');
  return view.label + '. ' + view.text + (cites ? ' ' + cites : '');
}

const ASSERTION = /\b(bought|sold|buys|sells|coordinated|coordination|owns|ownership|controls|controlled|intent)\b/i;

/** True when a rendered claim shows evidence, or an explicit Unverified label and no assertion. */
export function claimRenderOk(view) {
  if (!view?.label || !LABELS[view.status] || view.label !== LABELS[view.status]) return false;
  if (view.status === 'unverified') {
    if (view.citations?.length) return false;
    if (!view.text?.startsWith('Unverified')) return false;
    if (ASSERTION.test(view.text) && !DENIAL.test(view.text)) return false;
    return true;
  }
  if (view.asserted && (view.kind === 'trading' || view.kind === 'social' || view.kind === 'chain')) {
    if (!view.citations?.length) return false;
    if (view.citations.some(citation => !citation.at || (!citation.signature && !citation.postUrl && !citation.href))) return false;
  }
  if (SENSITIVE.some(([name]) => name === view.subject) && view.asserted && !view.policyRule) return false;
  return true;
}

export function accountAgeLabel(basis, citations = []) {
  if (basis === 'newly-created-account' || basis === 'created') {
    const claim = assessClaim({
      kind: 'trading',
      subject: 'account-age',
      text: 'A successful system create instruction was observed for this account.',
      requestedStatus: 'observed',
      citations,
    });
    if (!claim.asserted) return { label: 'Unverified', status: 'unverified', note: UNVERIFIED['account-age'] };
    return { label: NEWLY_CREATED_LABEL, status: 'observed', note: 'Counted only where a successful system create instruction was observed.' };
  }
  if (basis === 'newly-seen-in-sample' || basis === 'newly-seen' || basis === 'new') {
    return { label: NEWLY_SEEN_LABEL, status: 'observed', note: NEWLY_SEEN_NOTE };
  }
  return { label: 'Unverified', status: 'unverified', note: 'Account age was not classified.' };
}

export function relationshipClaim(finding, citations = []) {
  return assessClaim({
    kind: 'relationship',
    subject: null,
    text: (ruleById(finding?.rule)?.meaning || finding?.limitation || 'A published relationship rule matched this sample.'),
    policyRule: finding?.rule,
    citations,
    evidence: finding || null,
  });
}

function sentences(text) {
  return String(text || '').split(/(?<=[.!?])\s+/).map(part => part.trim()).filter(Boolean);
}

function mentioned(sentence, allowed, pattern) {
  const found = [];
  for (const match of sentence.matchAll(pattern)) {
    const value = match[1] || match[0];
    if (allowed.has(value)) found.push(value);
  }
  return found;
}

function hasUtc(sentence) {
  return /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(sentence);
}

function appendTime(sentence, time) {
  const iso = citationTime(time);
  if (!iso || hasUtc(sentence)) return sentence;
  const label = utcLabel(iso);
  return sentence.replace(/[.!?]?$/, mark => ` (${label})${mark && /[.!?]/.test(mark) ? mark : '.'}`);
}

/**
 * Drop trading or social sentences that lack an allowed post or signature,
 * and replace ownership, control, coordination, and intent sentences with
 * Unverified unless a supporting policy rule and citation are both present.
 */
export function guardModelClaims(text, options = {}) {
  const allowedPosts = new Set(options.allowedPosts || []);
  const allowedSignatures = new Set(options.allowedSignatures || []);
  const times = options.citationTimes || {};
  const supported = new Set(options.supportedRules || []);
  const removed = [];
  const kept = [];
  for (const sentence of sentences(text)) {
    const created = /\bnewly created account\b|\baccount was newly created\b|\bfresh wallet\b|\bbrand-new wallet\b/i.test(sentence);
    if (created && !/\bnot evidence\b|\bsystem create\b|\bcreate instruction\b/i.test(sentence)) {
      removed.push(sentence);
      kept.push(UNVERIFIED['account-age']);
      continue;
    }
    if (/\bnewly seen\b/i.test(sentence) && !/in this sample/i.test(sentence)) {
      kept.push(sentence.replace(/\bnewly seen\b/i, NEWLY_SEEN_LABEL));
      continue;
    }
    const subject = assertedSubject(sentence);
    const trading = assertsTrade(sentence);
    const social = assertsSocial(sentence);
    if (!subject && !trading && !social) {
      kept.push(sentence);
      continue;
    }
    const posts = mentioned(sentence, allowedPosts, /https?:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{13,20}/g);
    const signatures = mentioned(sentence, allowedSignatures, /(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{80,88})(?![1-9A-HJ-NP-Za-km-z])/g);
    const cited = posts.length + signatures.length > 0;
    const time = posts.map(url => times[url]).find(Boolean) || signatures.map(signature => times[signature]).find(Boolean);
    const timed = hasUtc(sentence) || Boolean(citationTime(time));
    if (subject) {
      const ruleId = [...supported].find(id => sentence.includes(id));
      const rule = ruleId ? ruleById(ruleId) : null;
      if (cited && timed && rule && Array.isArray(rule.subjects) && rule.subjects.includes(subject) && hasEvidence(options.evidence)) {
        kept.push(appendTime(sentence, time));
      } else {
        removed.push(sentence);
        kept.push(UNVERIFIED[subject]);
      }
      continue;
    }
    if (!cited || !timed) {
      removed.push(sentence);
      continue;
    }
    kept.push(appendTime(sentence, time));
  }
  const unique = [];
  for (const line of kept) {
    if (unique.at(-1) === line && line.startsWith('Unverified')) continue;
    unique.push(line);
  }
  let body = unique.join(' ').replace(/\s+/g, ' ').trim();
  if (removed.length && !body.includes('Unverified')) {
    body = (body ? body + ' ' : '') + 'Unverified. Claims without a post or transaction citation were removed.';
  }
  return { text: body, removed };
}

export function claimFromReceipt(receipt = {}) {
  const citations = [];
  if (receipt.signature && receipt.time) citations.push({ signature: receipt.signature, at: receipt.time });
  const linked = typeof receipt.sourceUrl === 'string' ? /https:\/\/solscan\.io\/tx\/([1-9A-HJ-NP-Za-km-z]{80,88})/.exec(receipt.sourceUrl) : null;
  if (linked && receipt.time) citations.push({ signature: linked[1], at: receipt.time });
  const summary = typeof receipt.summary === 'string' ? receipt.summary : '';
  const subject = assertedSubject(summary);
  const times = Object.fromEntries(citations.filter(row => row.signature).map(row => [row.signature, row.at]));
  const guarded = guardModelClaims(summary, {
    allowedSignatures: citations.map(row => row.signature).filter(Boolean),
    citationTimes: times,
    evidence: receipt,
  });
  if (subject) {
    const named = POLICY.rules.find(rule => summary.includes(rule.id));
    return assessClaim({
      kind: 'relationship', subject, text: summary, requestedStatus: receipt.status, citations,
      policyRule: named?.id || null, evidence: receipt.signature ? receipt : null,
    });
  }
  if (assertsTrade(summary) || assertsSocial(summary)) {
    return assessClaim({
      kind: assertsSocial(summary) && !assertsTrade(summary) ? 'social' : 'trading',
      subject: assertsSocial(summary) && !assertsTrade(summary) ? 'post' : 'trade',
      text: guarded.text || summary,
      requestedStatus: receipt.status === 'observed' || receipt.status === 'inferred' ? receipt.status : 'unknown',
      citations,
    });
  }
  const status = receipt.status === 'observed' || receipt.status === 'inferred' || receipt.status === 'unknown' ? receipt.status : 'unknown';
  return {
    kind: 'record', subject: null, status, label: LABELS[status], text: guarded.text || summary,
    citations: [], policyRule: null, asserted: status === 'observed' || status === 'inferred',
  };
}

export function presentPattern(wave = {}) {
  const citations = (wave.signatures || []).slice(0, 3).map(signature => ({ signature, at: wave.from }));
  return {
    trade: assessClaim({
      kind: 'trading', subject: 'trade',
      text: wave.bias === 'sell' ? 'Repeated sells in this sample.' : 'Repeated buys in this sample.',
      requestedStatus: wave.inferred ? 'inferred' : 'observed',
      citations,
    }),
    intent: assessClaim({
      kind: 'relationship', subject: 'intent', text: 'The wallets intended this pattern.', citations,
    }),
  };
}

export function presentFinding(finding = {}, events = []) {
  const times = new Map();
  for (const event of events || []) {
    if (event?.signature && event?.time) times.set(event.signature, event.time);
  }
  const citations = (finding.receipts || []).slice(0, 4).map(signature => ({ signature, at: times.get(signature) || finding.time || null }));
  const blob = `${finding.title || ''} ${finding.text || ''}`;
  const subject = assertedSubject(blob) || (/\bcohort\b|\bentered in one slot\b/i.test(blob) ? 'coordination' : null);
  return {
    trade: assessClaim({
      kind: 'trading', subject: 'trade', text: finding.text || '',
      requestedStatus: finding.status === 'observed' || finding.status === 'inferred' ? finding.status : 'unknown',
      citations,
    }),
    sensitive: subject ? assessClaim({
      kind: 'relationship', subject, text: blob, citations,
      policyRule: finding.policyRule || null, evidence: finding.evidence || null,
    }) : null,
  };
}
