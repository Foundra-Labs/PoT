import { deepLaunchBuyerCoverage, tokenScanBuyerCoverage } from './buyer-coverage.mjs';
import { assessClaim, guardModelClaims, presentFinding, relationshipClaim } from './cited-claim.mjs';
import { POLICY } from './policy.mjs';
import { sha256 } from './store.mjs';

export const INVESTIGATION_REPORT_FORMAT = 'proof-of-touch-investigation-report/1';
export const INVESTIGATION_SECTION_IDS = Object.freeze([
  'identity', 'roles', 'x-evidence', 'buyers', 'narrative', 'status', 'unverified', 'gaps', 'methodology', 'reproducibility',
]);

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,88}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const POST_URL = /^https:\/\/x\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{13,20}$/;
const HASH = /^[a-f0-9]{64}$/;
const MATCH = new Set(['exact-mint', 'both', 'cashtag-only']);
const EPISTEMIC = new Set(['observed', 'inferred', 'unknown']);

const clean = (value, max = 500) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  : '';
const utc = value => {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (Math.abs(value) < 1e12 ? value * 1000 : value) : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const stamp = iso => iso ? iso.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC') : null;
const unique = values => [...new Set(values.filter(Boolean))];
const countOrNull = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function tokens(text) {
  const found = [];
  const source = typeof text === 'string' ? text : '';
  for (const match of source.matchAll(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{32,88})(?![1-9A-HJ-NP-Za-km-z])/g)) found.push(match[1]);
  return found;
}

function citePost(url, at) {
  const time = utc(at);
  return time && POST_URL.test(url || '') ? { postUrl: url, at: time } : null;
}

function storedClaim(id, section, assessed, detail) {
  const citations = (assessed.citations || []).map(cite => ({
    postUrl: cite.postUrl || null,
    signature: cite.signature || null,
    at: cite.at,
    url: cite.signature ? 'https://solscan.io/tx/' + cite.signature : cite.postUrl,
  })).sort((a, b) => (a.url || '').localeCompare(b.url || ''));
  const text = clean(assessed.text, 700);
  return {
    id, section, detail: clean(detail || '', 240) || null,
    kind: assessed.kind, subject: assessed.subject || null, status: assessed.status, label: assessed.label,
    text, citations, asserted: Boolean(assessed.asserted), policyRule: assessed.policyRule || null,
    addresses: assessed.asserted ? unique(tokens(text).filter(value => ADDRESS.test(value))).sort() : [],
    reason: assessed.asserted ? null : text,
  };
}

function reportClaim({ id, section, detail, kind, subject, text, requestedStatus, citations, policyRule, evidence }) {
  return storedClaim(id, section, assessClaim({
    kind, subject, text: clean(text, 700), requestedStatus, citations, policyRule, evidence,
  }), detail);
}

function eventTime(tokenCase, signature) {
  const rows = [
    ...(Array.isArray(tokenCase.events) ? tokenCase.events : []),
    ...(Array.isArray(tokenCase.launches) ? tokenCase.launches : []),
    ...(Array.isArray(tokenCase.tips) ? tokenCase.tips : []),
    ...((tokenCase.funding?.groups || []).flatMap(group => group.receipts || [])),
  ];
  for (const row of rows) if (row?.signature === signature) {
    const time = utc(row.time);
    if (time) return time;
  }
  return null;
}

function citeSignature(tokenCase, signature) {
  const at = eventTime(tokenCase, signature);
  return at && SIGNATURE.test(signature || '') ? { signature, at } : null;
}

function buyerCoverageFor(tokenCase) {
  if (tokenCase.buyerCoverage?.statement && typeof tokenCase.buyerCoverage.partial === 'boolean') return tokenCase.buyerCoverage;
  const events = Array.isArray(tokenCase.events) ? tokenCase.events : [];
  const times = events.map(event => Date.parse(event?.time || '')).filter(time => Number.isFinite(time));
  const observedBuyers = new Set(events.filter(event => event?.side === 'buy' && event?.wallet).map(event => event.wallet)).size;
  return tokenScanBuyerCoverage({
    decoded: tokenCase.coverage?.decoded, window: tokenCase.coverage?.window, generatedAt: tokenCase.generatedAt,
    eventStart: times.length ? Math.min(...times) : null, eventEnd: times.length ? Math.max(...times) : null,
    warnings: tokenCase.warnings, observedBuyers,
  });
}

function openingCoverageFor(depth) {
  if (!depth || typeof depth !== 'object') return null;
  if (depth.buyerCoverage?.statement && typeof depth.buyerCoverage.partial === 'boolean') return depth.buyerCoverage;
  return deepLaunchBuyerCoverage(depth);
}

function buyerCitations(events, mint) {
  const byWallet = new Map();
  for (const event of events) {
    if (event?.side !== 'buy' || event?.mint !== mint || !ADDRESS.test(event.wallet || '')) continue;
    const item = citeSignature({ events: [event] }, event.signature);
    if (!item) continue;
    const prior = byWallet.get(event.wallet);
    if (!prior || item.at < prior.at) byWallet.set(event.wallet, item);
  }
  return [...byWallet.values()].sort((a, b) => a.at.localeCompare(b.at) || a.value.localeCompare(b.value));
}

function buyerClaim({ id, section, coverage, citations, label }) {
  const observed = coverage?.observedBuyers;
  const cited = citations.slice(0, 24);
  const extra = Math.max(0, citations.length - cited.length);
  const partialCite = extra > 0 || (observed != null && cited.length < observed);
  const requestedStatus = observed == null || partialCite ? 'unknown' : 'observed';
  const text = observed == null
    ? label + ' was not reported. A missing count is not zero.'
    : !cited.length
      ? `${label}: ${observed.toLocaleString('en-US')}. No buy signature in this sample has a UTC time to cite.`
      : partialCite
        ? `${label}: ${observed.toLocaleString('en-US')}. ${cited.length.toLocaleString('en-US')} buy signatures are cited. The rest of the count is not individually cited. ${coverage.basisNote || ''}`.trim()
        : `${label}: ${observed.toLocaleString('en-US')}. Each cited signature is one observed buy in this sample. ${coverage.basisNote || ''}`.trim();
  return reportClaim({ id, section, kind: 'trading', subject: 'trade', text, requestedStatus, citations: cited });
}

function readLaunch(tokenCase, mint) {
  const launches = Array.isArray(tokenCase.launches) ? tokenCase.launches : [];
  return launches.find(row => row?.mint === mint && SIGNATURE.test(row.signature || '') && utc(row.time))
    || launches.find(row => SIGNATURE.test(row?.signature || '') && utc(row?.time) && (!row.mint || row.mint === mint))
    || null;
}

function readXTable(tokenCase) {
  const table = tokenCase.xEvidence?.table || tokenCase.xEvidence;
  if (!table || typeof table !== 'object' || !Array.isArray(table.rows)) return null;
  const rows = [];
  for (const row of table.rows) {
    if (!row || typeof row !== 'object' || rows.length >= 20) break;
    const url = POST_URL.test(row.url || '') ? row.url : null;
    const at = utc(row.createdAt);
    if (!url || !at || !MATCH.has(row.matchType)) continue;
    const status = EPISTEMIC.has(row.establishes?.status) ? row.establishes.status : 'unknown';
    const linkSignature = row.link?.state === 'linked' && SIGNATURE.test(row.link.signature || '') ? row.link.signature : null;
    const collision = row.collision?.flag ? clean(row.collision.flag, 120) : null;
    rows.push({
      id: clean(String(row.id || url), 40), url, createdAt: at, handle: /^[A-Za-z0-9_]{1,15}$/.test(row.handle || '') ? row.handle : null,
      matchType: row.matchType, status, text: clean(row.establishes?.text, 500) || 'The post is in the retrieved sample.',
      linkSignature, linkText: clean(row.link?.text || row.link?.detail || '', 240), collision,
    });
  }
  const coverage = table.coverage && typeof table.coverage === 'object' ? table.coverage : {};
  return {
    rows,
    statement: clean(coverage.statement, 2000) || 'X evidence coverage was not recorded with this table.',
    window: coverage.window || null,
    tickerWindow: coverage.tickerWindow || null,
    collisionCheck: typeof coverage.collisionCheck === 'string' ? coverage.collisionCheck : null,
    cashtag: typeof coverage.cashtag === 'string' ? clean(coverage.cashtag, 16) : null,
    summary: tokenCase.xEvidence?.summary || null,
  };
}

function xClaims(table, tokenCase) {
  if (!table) return [];
  return table.rows.map(row => {
    const citations = [citePost(row.url, row.createdAt)];
    const chain = row.linkSignature ? citeSignature(tokenCase, row.linkSignature) : null;
    if (chain) citations.push(chain);
    const collision = row.collision ? ' ' + row.collision + '.' : '';
    const link = row.linkSignature && !chain ? ` Signature ${row.linkSignature} is named and has no sampled UTC time, so it is not a citation.` : '';
    return reportClaim({
      id: 'x:' + row.id, section: 'x-evidence', kind: 'social', subject: 'post',
      requestedStatus: row.status, citations, detail: row.matchType + (row.collision ? ' · ' + row.collision : ''),
      text: `${row.text}${collision}${link}`.trim(),
    });
  });
}

function roleClaims(tokenCase, launch) {
  if (!launch) return [reportClaim({
    id: 'role-creation-missing', section: 'roles', kind: 'chain', requestedStatus: 'unknown', citations: [],
    text: 'Creation transaction roles were not decoded in this snapshot.',
  })];
  const source = citeSignature({ launches: [launch] }, launch.signature) || { signature: launch.signature, at: utc(launch.time) };
  const signers = unique((Array.isArray(launch.signers) ? launch.signers : []).filter(value => ADDRESS.test(value)));
  const rows = [];
  if (ADDRESS.test(launch.creator || '')) rows.push(reportClaim({
    id: 'role-declared-creator', section: 'roles', kind: 'chain', requestedStatus: 'observed', citations: [source],
    text: `Declared creator ${launch.creator} is named in the creation instruction. That field is not a human identity or beneficial ownership.`,
  }));
  if (ADDRESS.test(launch.payer || '')) rows.push(reportClaim({
    id: 'role-fee-payer', section: 'roles', kind: 'chain', requestedStatus: 'observed', citations: [source],
    text: `Creation fee payer ${launch.payer}${signers.includes(launch.payer) ? ' signed the creation transaction' : ' is recorded on the creation transaction'}. Paying the fee is not a human identity.`,
  }));
  for (const signer of signers.filter(value => value !== launch.payer)) rows.push(reportClaim({
    id: 'role-signer:' + signer, section: 'roles', kind: 'chain', requestedStatus: 'observed', citations: [source],
    text: `Creation transaction signer ${signer}. A signer can be a mint key, a service, or a sponsored payer.`,
  }));
  return rows.length ? rows : [reportClaim({
    id: 'role-creation-empty', section: 'roles', kind: 'chain', requestedStatus: 'unknown', citations: [source],
    text: 'The creation transaction is in this snapshot and did not decode a creator, fee payer, or signer.',
  })];
}

function findingClaims(tokenCase) {
  const findings = Array.isArray(tokenCase.findings) ? tokenCase.findings.slice(0, 8) : [];
  if (!findings.length) return [reportClaim({
    id: 'finding-none', section: 'roles', kind: 'chain', requestedStatus: 'unknown', citations: [],
    text: 'No on-chain role finding was stored on this case.',
  })];
  const rows = [];
  findings.forEach((finding, index) => {
    const view = presentFinding(finding, tokenCase.events || []);
    rows.push(storedClaim('finding:' + index, 'roles', view.trade));
    if (view.sensitive) rows.push(storedClaim('finding:' + index + ':sensitive', 'roles', view.sensitive));
  });
  return rows;
}

function fundingClaims(tokenCase) {
  const groups = Array.isArray(tokenCase.funding?.groups) ? tokenCase.funding.groups.slice(0, 6) : [];
  return groups.map(group => {
    const receipts = Array.isArray(group.receipts) ? group.receipts : [];
    const citations = receipts.map(row => {
      const at = utc(row?.time) || eventTime(tokenCase, row?.signature);
      return at && SIGNATURE.test(row?.signature || '') ? { signature: row.signature, at } : null;
    }).filter(Boolean).slice(0, 12);
    return storedClaim('funding:' + clean(group.source || 'source', 50), 'roles', relationshipClaim({ rule: 'shared-funding', source: group.source, wallets: group.wallets }, citations));
  });
}

function xSummaryParagraph(summary, claims, mint) {
  if (!summary || summary.status == null) return null;
  if (summary.status === 'unconfigured') return 'Grok is not connected for the X table. The table stands without a model summary.';
  if (summary.status === 'skipped') return clean(summary.reason, 240) || 'The X table was not summarized.';
  if (summary.status === 'unavailable') return 'The stored X summary is unavailable. The table is unchanged.';
  if (summary.status !== 'available') return null;
  const accepted = acceptReportNarrative(summary.summary, summary.citations, { claims, subject: { mint } });
  if (!accepted.ok) return 'The stored X summary was left out because it cited something outside this report.';
  return 'X table summary: ' + accepted.summary;
}

function allowedCitations(claims) {
  const posts = new Set();
  const signatures = new Set();
  const times = {};
  for (const item of claims || []) {
    if (!item?.asserted) continue;
    for (const cite of item.citations || []) {
      if (cite.postUrl && POST_URL.test(cite.postUrl)) { posts.add(cite.postUrl); times[cite.postUrl] = cite.at; }
      if (cite.signature && SIGNATURE.test(cite.signature)) { signatures.add(cite.signature); times[cite.signature] = cite.at; }
    }
  }
  return { posts, signatures, times };
}

export function acceptReportNarrative(summary, citations, report) {
  if (typeof summary !== 'string' || !summary.trim() || summary.trim().length > 1600) return { ok: false, reason: 'Summary was empty or too long.' };
  const text = summary.trim();
  const { posts, signatures, times } = allowedCitations(report?.claims);
  const mention = value => {
    const url = String(value).replace(/[.,;:]+$/, '');
    if (posts.has(url)) return url;
    const signature = /https:\/\/solscan\.io\/tx\/([1-9A-HJ-NP-Za-km-z]{80,88})/.exec(url)?.[1];
    if (signature && signatures.has(signature)) return 'https://solscan.io/tx/' + signature;
    return null;
  };
  for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    if (!mention(match[0])) return { ok: false, reason: 'Summary cited a source outside this report.' };
  }
  for (const match of text.matchAll(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{80,88})(?![1-9A-HJ-NP-Za-km-z])/g)) {
    if (!signatures.has(match[1])) return { ok: false, reason: 'Summary named a signature that is not in this report.' };
  }
  const listed = citations === undefined ? [] : citations;
  if (!Array.isArray(listed) || listed.some(value => typeof value !== 'string' || !mention(value))) return { ok: false, reason: 'Citation list included a source outside this report.' };
  if (!posts.size && !signatures.size) return { ok: false, reason: 'Nothing in this report can be cited.' };
  const guarded = guardModelClaims(text, { allowedPosts: [...posts], allowedSignatures: [...signatures], citationTimes: times });
  if (!guarded.text) return { ok: false, reason: 'Summary had no citable claim.' };
  const cited = new Set(listed.map(mention).filter(Boolean));
  for (const match of guarded.text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const url = mention(match[0]);
    if (url) cited.add(url);
  }
  return { ok: true, summary: guarded.text, citations: [...cited].sort(), removed: guarded.removed.length };
}

function narrativeRecord(input, claims, mint) {
  if (input == null || input.status === 'absent') return { status: 'absent' };
  if (input.status === 'skipped') return { status: 'skipped', reason: clean(input.reason, 240) || 'A model summary was not added.' };
  if (input.status === 'unconfigured') return { status: 'unconfigured' };
  if (input.status === 'unavailable') return { status: 'unavailable', error: clean(input.error, 240) || 'Grok summary unavailable.' };
  if (input.status === 'discarded') return { status: 'discarded', reason: clean(input.reason, 240) || 'Summary was discarded.' };
  if (input.status === 'available') {
    const accepted = acceptReportNarrative(input.summary, input.citations, { claims, subject: { mint } });
    if (!accepted.ok) return { status: 'discarded', reason: accepted.reason };
    return {
      status: 'available', summary: accepted.summary, citations: accepted.citations,
      model: clean(input.model, 80) || null, at: utc(input.at),
    };
  }
  return { status: 'discarded', reason: 'Summary could not be read.' };
}

function methodology() {
  const rules = POLICY.rules.map(rule => `${rule.id} (${rule.status})`).join('; ');
  return [
    'Observed facts, inferred relationships, and unknown findings stay separate. Trading, social, and chain claims use the shared citation check: no post URL or Solana signature with a UTC time means Unverified, and the assertion is not repeated.',
    'A signature citation is the Solana transaction. A post citation is the X status URL. The UTC time is the cited event or post time.',
    'Transfers, shared funding, same-slot entry, and cashtag matches do not establish common control, intent, or that a cashtag refers to this mint.',
    'Unique-buyer figures use the coverage statement in the unique-buyer section. A partial sample is not a complete buyer census.',
    'This generator reports one token at a time. A later daily brief can call it once per token and concatenate these same sections.',
    'A model summary is optional. The report stands when that summary is absent. The shared guard removes trading or social sentences that do not cite a post or signature in this report, and a summary that cites a source outside this report is discarded.',
    `The content hash is SHA-256 of the canonical JSON body. It is not independent blockchain notarization. Policy ${POLICY.version} rules: ${rules}.`,
  ];
}

function provenanceFor(tokenCase, input, table, buyers, opening) {
  const provided = input.provenance || {};
  const generatedAt = utc(provided.generatedAt) || utc(input.generatedAt);
  if (!generatedAt) throw new Error('An investigation report needs a UTC generation time.');
  const market = tokenCase.tokenMarket && typeof tokenCase.tokenMarket === 'object';
  const sources = [
    { id: 'solana-finalized', role: 'Transaction sample' },
    readLaunch(tokenCase, tokenCase.address) ? { id: 'pump-creation-instruction', role: 'Creation roles' } : null,
    market ? { id: 'dex-screener', role: 'Market metadata, not a role finding' } : null,
    tokenCase.opening ? { id: 'opening-index', role: 'Opening evidence stored on the case' } : null,
    table ? { id: 'x-recent-search', role: 'Exact-mint and cashtag posts' } : null,
    { id: 'proof-of-touch-policy', role: 'Policy ' + POLICY.version },
  ].filter(Boolean);
  return {
    generator: INVESTIGATION_REPORT_FORMAT,
    appVersion: clean(provided.appVersion, 40) || 'unrecorded',
    commit: /^[0-9a-f]{7,40}$/i.test(provided.commit || '') ? provided.commit.toLowerCase() : 'unrecorded',
    policyVersion: POLICY.version,
    caseVersion: clean(tokenCase.version, 40) || null,
    evidenceCommitment: clean(tokenCase.coverage?.commitment, 40) || POLICY.evidenceCommitment,
    generatedAt,
    fixture: input.fixture === true,
    query: {
      kind: 'token',
      mint: tokenCase.address,
      caseId: clean(tokenCase.id, 80) || null,
      caseGeneratedAt: utc(tokenCase.generatedAt),
      commitment: clean(tokenCase.coverage?.commitment, 40) || POLICY.evidenceCommitment,
      window: clean(tokenCase.coverage?.window, 400) || null,
      decoded: countOrNull(tokenCase.coverage?.decoded),
      xWindow: table?.window || null,
      xTickerWindow: table?.tickerWindow || null,
      buyerWindow: buyers?.window || null,
      openingBuyerWindow: opening?.window || null,
      ignoredSignatures: countOrNull(tokenCase.filters?.ignored?.length) ?? (Array.isArray(tokenCase.filters?.ignored) ? tokenCase.filters.ignored.length : 0),
    },
    sources,
  };
}

function section(id, title, paragraphs, claimIds = []) {
  return { id, title, paragraphs: paragraphs.filter(Boolean), claimIds };
}

/**
 * Build one token investigation report.
 * A later daily brief can map tokens through this function and concatenate `sections`.
 * @param {any} input
 * @returns {Promise<any>}
 */
export async function buildInvestigationReport(input = {}) {
  const tokenCase = input.case;
  if (!tokenCase || tokenCase.kind !== 'token' || !ADDRESS.test(tokenCase.address || '')) throw new Error('An investigation report needs a token case.');
  const mint = tokenCase.address;
  const launch = readLaunch(tokenCase, mint);
  const table = readXTable(tokenCase);
  const buyers = buyerCoverageFor(tokenCase);
  const depth = tokenCase.depth && typeof tokenCase.depth === 'object' ? tokenCase.depth : null;
  const opening = openingCoverageFor(depth);
  const metadata = tokenCase.metadata?.[mint] || {};
  const name = clean(launch?.name || metadata.name, 40) || null;
  const symbol = clean(launch?.symbol || metadata.symbol, 16) || null;
  const provenance = provenanceFor(tokenCase, input, table, buyers, opening);
  const creation = launch ? citeSignature({ launches: [launch] }, launch.signature) : null;
  const claims = [];
  const identity = [];
  if (creation) identity.push(reportClaim({
    id: 'identity-creation', section: 'identity', kind: 'chain', requestedStatus: 'observed', citations: [creation],
    text: `Creation transaction names this mint${launch.name ? ' as ' + clean(launch.name, 40) : ''}${launch.symbol ? ' (' + clean(launch.symbol, 16) + ')' : ''}${Number.isSafeInteger(launch.slot) ? ' in slot ' + launch.slot : ''}.`,
  }));
  else identity.push(reportClaim({
    id: 'identity-creation-missing', section: 'identity', kind: 'chain', requestedStatus: 'unknown', citations: [],
    text: 'No creation transaction for this mint was decoded in this snapshot.',
  }));
  if (!launch && (metadata.name || metadata.symbol)) identity.push(reportClaim({
    id: 'identity-market-name', section: 'identity', kind: 'chain', requestedStatus: 'unknown', citations: [],
    text: `Market metadata shows ${clean(metadata.name, 40) || 'a name'}${metadata.symbol ? ' (' + clean(metadata.symbol, 16) + ')' : ''}. That label is not a creation-instruction role.`,
  }));
  claims.push(...identity);
  const roles = [...roleClaims(tokenCase, launch), ...findingClaims(tokenCase), ...fundingClaims(tokenCase)];
  claims.push(...roles);
  const posts = xClaims(table, tokenCase);
  claims.push(...posts);
  const sampleCitations = buyerCitations(tokenCase.events || [], mint);
  const sampleBuyers = buyerClaim({ id: 'buyers-sample', section: 'buyers', coverage: buyers, citations: sampleCitations, label: buyers.countLabel || 'Unique buyers in this sample' });
  claims.push(sampleBuyers);
  if (sampleCitations.length > 24) claims.push(reportClaim({
    id: 'buyers-uncited', section: 'buyers', kind: 'trading', subject: 'trade', requestedStatus: 'unknown', citations: [],
    text: 'Unique buyers beyond the 24 cited signatures are counted in the sample and are not individually cited.',
  }));
  if (opening) {
    const openingCitations = (Array.isArray(depth?.buyers) ? depth.buyers : []).map(row => {
      const at = utc(row?.buy?.time);
      return at && SIGNATURE.test(row?.buy?.signature || '') ? { signature: row.buy.signature, at } : null;
    }).filter(Boolean);
    claims.push(buyerClaim({ id: 'buyers-opening', section: 'buyers', coverage: opening, citations: openingCitations, label: 'Opening ' + (opening.countLabel || 'unique buyers').toLowerCase() }));
  }
  const narrative = narrativeRecord(input.narrative, claims, mint);
  if (narrative.status === 'available') provenance.sources = [...provenance.sources, { id: 'grok', role: 'Optional narrative' }];
  const gaps = [];
  if (input.fixture === true) gaps.push('This report was generated from fixture data, not a live lookup.');
  if (tokenCase.example) gaps.push('This is a synthetic example, not a live token.');
  if (tokenCase.historical) gaps.push('This is a historical replay, not a fresh finalized scan.');
  if (!launch) gaps.push('The creation transaction was not in this snapshot, so creator and fee-payer roles are unknown.');
  if (!table) gaps.push('No X evidence table was stored for this report. Exact-mint and cashtag posts were not included.');
  else if (table.collisionCheck === 'unavailable') gaps.push('Other mints sharing this ticker could not be checked for this report.');
  if (buyers.partial) gaps.push('Unique-buyer coverage is partial. The unique-buyer section states the sample size and window.');
  if (opening?.partial) gaps.push('Opening-buyer coverage is partial. The unique-buyer section states that limit.');
  if (!depth) gaps.push('No opening-buyer scan is stored for this mint.');
  if (Array.isArray(tokenCase.filters?.ignored) && tokenCase.filters.ignored.length) gaps.push('Local signature filters are not applied. This report follows the stored snapshot.');
  if (clean(tokenCase.note, 20)) gaps.push('An analyst note is stored on this case and is not a cited claim.');
  if (tokenCase.funding && tokenCase.funding.groups && !tokenCase.funding.groups.length) gaps.push('The shared-funding trace found no shared sender in the checked windows.');
  if (!tokenCase.funding) gaps.push('A shared-funding trace was not stored on this case.');
  for (const warning of (Array.isArray(tokenCase.warnings) ? tokenCase.warnings : []).slice(0, 12)) {
    const text = clean(warning, 360);
    if (text && !gaps.includes(text)) gaps.push(text);
  }
  if (provenance.commit === 'unrecorded') gaps.push('The source commit was not recorded with this deployment. The content hash identifies this report body.');
  if (narrative.status === 'discarded') gaps.push('The model summary was discarded. ' + narrative.reason);
  const counts = { observed: 0, inferred: 0, unknown: 0, unverified: 0 };
  for (const item of claims) counts[item.status] += 1;
  const cited = status => claims.filter(item => item.status === status).map(item => item.id);
  const sections = [
    section('identity', 'Token identity', [`Case query mint ${mint}.`], identity.map(item => item.id)),
    section('roles', 'On-chain roles', ['Roles and case findings cite a signature when this snapshot has one. Signing, a declared creator field, and a shared sender are not human identities.'], roles.map(item => item.id)),
    section('x-evidence', 'X evidence', [table ? table.statement : 'No X evidence table was stored for this report.', xSummaryParagraph(table?.summary, claims, mint)], posts.map(item => item.id)),
    section('buyers', 'Unique buyers', [buyers.statement, opening ? opening.statement : 'No opening-buyer scan is stored for this mint.'], claims.filter(item => item.section === 'buyers').map(item => item.id)),
    section('narrative', 'Narrative summary', narrativeParagraphs(narrative), []),
    section('status', 'Observed, inferred, and unknown', [], [...cited('observed'), ...cited('inferred'), ...cited('unknown')]),
    section('unverified', 'Unverified', ['These items have no post URL or Solana signature with a UTC time.'], cited('unverified')),
    section('gaps', 'Gaps and limitations', gaps, []),
    section('methodology', 'Methodology', methodology(), []),
    section('reproducibility', 'Reproducibility', reproducibility(provenance), []),
  ];
  if (sections.map(item => item.id).join() !== INVESTIGATION_SECTION_IDS.join()) throw new Error('Investigation sections drifted.');
  const report = {
    format: INVESTIGATION_REPORT_FORMAT,
    subject: { mint, name, symbol, caseId: provenance.query.caseId },
    claims, sections, counts, gaps, methodology: methodology(), provenance, narrative,
  };
  const contentHash = await sha256(report);
  return { ...report, contentHash };
}

function narrativeParagraphs(narrative) {
  if (narrative.status === 'absent') return ['No model summary was requested. This report does not depend on one.'];
  if (narrative.status === 'unconfigured') return ['Grok is not connected. This report does not depend on a model summary.'];
  if (narrative.status === 'skipped') return [narrative.reason];
  if (narrative.status === 'unavailable') return ['Grok summary unavailable. ' + narrative.error + ' The cited sections are unchanged.'];
  if (narrative.status === 'discarded') return ['The model summary was discarded. ' + narrative.reason];
  return [narrative.summary, 'This summary cites only items in this report. It is not an ownership or intent claim.'];
}

function reproducibility(provenance) {
  const query = provenance.query;
  return [
    `App version ${provenance.appVersion}. Source commit ${provenance.commit}. Policy ${provenance.policyVersion}. Case version ${provenance.caseVersion || 'unrecorded'}.`,
    `Evidence commitment ${provenance.evidenceCommitment}. Report generated ${stamp(provenance.generatedAt)}.`,
    `Query: token mint ${query.mint}. Case ${query.caseId || 'unrecorded'}. Case snapshot ${query.caseGeneratedAt ? stamp(query.caseGeneratedAt) : 'time unrecorded'}.`,
    `Sample window: ${query.window || 'unrecorded'}. Decoded transactions: ${query.decoded == null ? 'unrecorded' : query.decoded}.`,
    `X exact window: ${windowText(query.xWindow)}. X cashtag window: ${windowText(query.xTickerWindow)}.`,
    `Buyer window: ${windowText(query.buyerWindow)}. Opening-buyer window: ${windowText(query.openingBuyerWindow)}.`,
    'Sources: ' + provenance.sources.map(source => `${source.id} (${source.role})`).join('; ') + '.',
    provenance.fixture ? 'Fixture flag: this body was built from fixture data.' : 'Fixture flag: not set.',
  ];
}

function windowText(window) {
  if (!window || typeof window !== 'object') return 'unrecorded';
  const from = stamp(window.from || window.coveredStart || window.requestedStart);
  const to = stamp(window.to || window.coveredEnd || window.requestedEnd);
  if (from && to) return from + ' to ' + to;
  return 'unrecorded';
}

export async function buildInvestigationReports(inputs) {
  const reports = [];
  for (const input of inputs || []) reports.push(await buildInvestigationReport(input));
  return reports;
}

const byId = report => new Map(report.claims.map(item => [item.id, item]));

function citeText(item) {
  if (!item.citations.length) return '';
  return item.citations.map(cite => cite.url + ' at ' + stamp(cite.at)).join('; ');
}

/** @param {any} report @param {any} [anchor] */
export function renderInvestigationMarkdown(report, anchor = null) {
  const claims = byId(report);
  const lines = [
    '# Proof of Touch investigation report',
    '',
    report.subject.name ? `${report.subject.name}${report.subject.symbol ? ' (' + report.subject.symbol + ')' : ''}` : 'Token case',
    '',
    'Mint: `' + report.subject.mint + '`',
    '',
  ];
  if (report.provenance.fixture) lines.push('This sample was generated from fixture data, not a live lookup.', '');
  for (const part of report.sections) {
    lines.push('## ' + part.title, '');
    for (const paragraph of part.paragraphs) lines.push(paragraph, '');
    if (part.id === 'status') {
      for (const status of ['observed', 'inferred', 'unknown']) {
        const rows = part.claimIds.map(id => claims.get(id)).filter(item => item?.status === status);
        lines.push('### ' + status[0].toUpperCase() + status.slice(1), '');
        if (!rows.length) lines.push('None.', '');
        for (const item of rows) lines.push(`- ${item.id}: ${item.text} ${citeText(item)}`, '');
      }
      continue;
    }
    for (const id of part.claimIds) {
      const item = claims.get(id);
      if (!item) continue;
      const cites = citeText(item);
      lines.push(`### ${item.id}`, '', item.detail ? item.detail : '', item.detail ? '' : null, item.text, '', cites || null, cites ? '' : null);
    }
  }
  lines.push('## Content hash', '', '`' + report.contentHash + '`', '', 'SHA-256 of the canonical JSON body. This rendering and any evidence-log anchor are not part of the hash.', '');
  lines.push(anchorText(anchor), '');
  return lines.filter(line => line != null).join('\n').replace(/\n{3,}/g, '\n\n');
}

function anchorText(anchor) {
  if (anchor?.status === 'anchored' && HASH.test(anchor.hash || '') && HASH.test(anchor.previousHash || '')) {
    return `Evidence log: appended. Entry hash \`${anchor.hash}\`. Previous hash \`${anchor.previousHash}\`.`;
  }
  if (anchor?.status === 'limit') return 'Evidence log: not appended. ' + clean(anchor.reason, 240);
  return 'Evidence log: not appended. Keep this copy. The content hash still identifies the report body.';
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

/** @param {any} report @param {any} [anchor] */
export function renderInvestigationHtml(report, anchor = null) {
  const claims = byId(report);
  const parts = [];
  parts.push(`<header><p class="mark">Proof of Touch</p><h1>Investigation report</h1><p>${escapeHtml(report.subject.name || 'Token case')}${report.subject.symbol ? ' <span>(' + escapeHtml(report.subject.symbol) + ')</span>' : ''}</p><p>Mint <code>${escapeHtml(report.subject.mint)}</code></p>${report.provenance.fixture ? '<p>This sample was generated from fixture data, not a live lookup.</p>' : ''}</header>`);
  for (const part of report.sections) {
    let body = part.paragraphs.map(paragraph => '<p>' + escapeHtml(paragraph) + '</p>').join('');
    if (part.id === 'status') {
      for (const status of ['observed', 'inferred', 'unknown']) {
        const rows = part.claimIds.map(id => claims.get(id)).filter(item => item?.status === status);
        body += '<h3>' + status[0].toUpperCase() + status.slice(1) + '</h3>' + (rows.length ? '<ul>' + rows.map(item => '<li><code>' + escapeHtml(item.id) + '</code> ' + escapeHtml(item.text) + ' ' + linkCitations(item) + '</li>').join('') + '</ul>' : '<p>None.</p>');
      }
    } else {
      body += part.claimIds.map(id => claims.get(id)).filter(Boolean).map(item =>
        '<article><h3><code>' + escapeHtml(item.id) + '</code></h3>' + (item.detail ? '<p>' + escapeHtml(item.detail) + '</p>' : '') + '<p>' + escapeHtml(item.text) + '</p><p>' + linkCitations(item) + '</p></article>').join('');
    }
    parts.push('<section><h2>' + escapeHtml(part.title) + '</h2>' + body + '</section>');
  }
  parts.push('<section><h2>Content hash</h2><p><code>' + report.contentHash + '</code></p><p>SHA-256 of the canonical JSON body. This page and any evidence-log anchor are not part of the hash.</p><p>' + escapeHtml(anchorText(anchor)) + '</p></section>');
  const document = JSON.stringify(report).replace(/</g, '\\u003c');
  const css = `*{box-sizing:border-box}body{margin:0;padding:24px;background:#f1f4ee;color:#17281d;font:16px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}main{max-width:820px;margin:auto;background:#fff;border:1px solid #c7d1c3;border-radius:16px;padding:clamp(18px,5vw,48px);overflow-wrap:anywhere}h1{font-size:clamp(1.6rem,5vw,2.4rem);line-height:1.15;margin:.2em 0}h2{font-size:1.15rem;margin:1.4em 0 .4em}h3{font-size:1rem;margin:.8em 0 .2em}.mark{letter-spacing:.08em;text-transform:uppercase;font-size:.78rem;font-weight:700;color:#34593e}code{font: .86em/1.45 ui-monospace,SFMono-Regular,Consolas,monospace}a{color:#145831}article{border-top:1px solid #e1e8df;padding-top:.6em;margin-top:.6em}footer{color:#46594a;font-size:.85rem;margin-top:1.5em}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Proof of Touch investigation report</title><style>${css}</style></head><body><main>${parts.join('')}<footer><p>Prepared by Proof of Touch. Follow the cited posts and Solana signatures to review the evidence.</p></footer></main><script type="application/json" id="investigation-report">${document}</script></body></html>`;
}

function linkCitations(item) {
  if (!item.citations.length) return '';
  return item.citations.map(cite => {
    const href = cite.postUrl && POST_URL.test(cite.postUrl) ? cite.postUrl : cite.signature && SIGNATURE.test(cite.signature) ? cite.url : '';
    const label = cite.postUrl ? 'Post' : 'Transaction';
    return href ? `<a href="${escapeHtml(href)}" rel="noreferrer">${label}</a> at ${escapeHtml(stamp(cite.at))}` : escapeHtml(cite.url || '');
  }).join('; ');
}

export function anchorDecision(existingToday) {
  const limit = POLICY.maxReportSnapshotsPerMintPerDay;
  if (!Number.isSafeInteger(existingToday) || existingToday < 0) return { write: false, reason: 'The evidence log count was unreadable, so this report was not appended.' };
  if (existingToday >= limit) return { write: false, reason: `This mint already has ${limit} investigation reports on the evidence log today.` };
  return { write: true, reason: '' };
}

export function investigationAnchorBody(report) {
  if (!HASH.test(report?.contentHash || '') || !ADDRESS.test(report?.subject?.mint || '')) throw new Error('Investigation anchor needs a report hash and mint.');
  return {
    format: INVESTIGATION_REPORT_FORMAT,
    contentHash: report.contentHash,
    mint: report.subject.mint,
    caseId: report.subject.caseId,
    policyVersion: report.provenance.policyVersion,
    appVersion: report.provenance.appVersion,
    commit: report.provenance.commit,
    generatedAt: report.provenance.generatedAt,
    counts: report.counts,
  };
}

export async function anchorInvestigationReport(store, report) {
  const body = investigationAnchorBody(report);
  const eventId = await sha256({ kind: 'investigation-report', mint: body.mint, contentHash: body.contentHash });
  const written = await store.append('investigation-report', body.mint, body, eventId);
  return { status: 'anchored', hash: written.hash, previousHash: written.previousHash, eventId, duplicate: Boolean(written.duplicate), contentHash: body.contentHash };
}

export async function investigationContentHash(report) {
  const { contentHash, ...body } = report;
  return sha256(body);
}
