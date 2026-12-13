import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { sqliteAdapter } from '../services/sqlite.mjs';
import { encode58 } from '../lib/proof/core.mjs';
import { APP_VERSION } from '../lib/proof/build-info.mjs';
import {
  INVESTIGATION_SECTION_IDS, acceptReportNarrative, anchorDecision, anchorInvestigationReport,
  buildInvestigationReport, buildInvestigationReports, investigationContentHash, renderInvestigationHtml,
  renderInvestigationMarkdown,
} from '../lib/proof/investigation-report.mjs';
import { EvidenceStore, sha256, verifyLedger } from '../lib/proof/store.mjs';

const migration = readFileSync(new URL('../drizzle/0000_clammy_shatterstar.sql', import.meta.url), 'utf8');
const mint = encode58(new Uint8Array(32).fill(7));
const otherMint = encode58(new Uint8Array(32).fill(6));
const creator = encode58(new Uint8Array(32).fill(8));
const payer = encode58(new Uint8Array(32).fill(9));
const buyer = encode58(new Uint8Array(32).fill(3));
const creationSignature = encode58(new Uint8Array(64).fill(9));
const buySignature = encode58(new Uint8Array(64).fill(4));
const postUrl = 'https://x.com/analyst/status/1900000000000000001';
const cashtagUrl = 'https://x.com/analyst/status/1900000000000000002';
const generatedAt = '2026-12-01T12:00:00.000Z';
const createdAt = '2026-11-30T20:00:00.000Z';

function store() {
  const db = sqliteAdapter();
  db.database.exec(migration);
  return new EvidenceStore(db);
}

function tokenCase(address = mint) {
  return {
    version: '0.8.8', id: 'case-fixture-1', kind: 'token', address, generatedAt: '2026-11-30T20:10:00.000Z',
    title: 'Fixture token', ticket: 'never-export-ticket', note: 'private-analyst-note',
    metadata: { [address]: { name: 'Fixture <token>', symbol: 'FIX' } },
    launches: [{
      mint: address, name: 'Fixture <token>', symbol: 'FIX', creator, payer, signers: [payer, creator],
      signature: creationSignature, time: '2026-11-30T20:00:00.000Z', slot: 42,
    }],
    events: [{ signature: buySignature, wallet: buyer, mint: address, side: 'buy', status: 'observed', time: '2026-11-30T20:05:00.000Z', slot: 50 }],
    findings: [
      { title: 'Sampled buy', text: buyer + ' bought in this sample.', status: 'observed', receipts: [buySignature] },
      { title: 'Trade sequence unresolved', text: 'No extra classification was stored.', status: 'unknown', receipts: [] },
    ],
    coverage: { commitment: 'finalized', decoded: 2, window: 'Up to 120 early and 40 recent successful mint-address transactions' },
    warnings: ['Mint-address history can miss transactions involving only token accounts.'],
    filters: { ignored: [creationSignature] },
    xEvidence: {
      format: 'proof-of-touch-x-evidence/1', summary: null,
      table: {
        rows: [
          { id: '1900000000000000001', url: postUrl, handle: 'analyst', createdAt, matchType: 'exact-mint', collision: null,
            establishes: { status: 'observed', text: 'Observed: the post text contains this mint address.' },
            link: { state: 'linked', signature: buySignature, text: 'Observed: this signature is in the post and in the finalized sample for this mint.', evidence: 'observed' } },
          { id: '1900000000000000002', url: cashtagUrl, handle: 'analyst', createdAt: '2026-11-30T19:00:00.000Z', matchType: 'cashtag-only',
            collision: { flag: 'cashtag collision — may refer to a different token', reason: 'untied', otherMints: [] },
            establishes: { status: 'unknown', text: 'Unknown: the post contains the cashtag and does not contain this mint.' },
            link: { state: 'unverified', text: 'unverified', detail: 'no on-chain link', signature: null } },
        ],
        coverage: {
          statement: 'Exact-mint search: 2026-11-23 20:00:00 UTC to 2026-11-30 20:00:00 UTC; coverage complete. Posts retrieved: 2.',
          window: { from: '2026-11-23T20:00:00.000Z', to: createdAt },
          tickerWindow: { from: '2026-11-23T20:00:00.000Z', to: createdAt },
          collisionCheck: 'none', cashtag: '$FIX',
        },
      },
    },
  };
}

function input(extra = {}) {
  return { case: tokenCase(), provenance: { appVersion: APP_VERSION, commit: 'abc1234', generatedAt }, fixture: true, ...extra };
}

test('the same token case produces a stable report hash and the same sections for another token', async () => {
  const first = await buildInvestigationReport(input());
  const second = await buildInvestigationReport(input());
  assert.equal(first.contentHash, second.contentHash);
  assert.equal(first.contentHash, await investigationContentHash(first));
  const { contentHash, ...body } = first;
  const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reverseKeys(value[key])])) : value;
  assert.equal(await sha256(reverseKeys(body)), contentHash);
  const changed = await buildInvestigationReport(input({
    case: { ...tokenCase(), events: [{ ...tokenCase().events[0], time: '2026-11-30T21:00:00.000Z' }] },
  }));
  assert.notEqual(changed.contentHash, contentHash);
  const later = await buildInvestigationReport(input({ provenance: { appVersion: APP_VERSION, commit: 'abc1234', generatedAt: '2026-12-01T13:00:00.000Z' } }));
  assert.notEqual(later.contentHash, contentHash);
  const pair = await buildInvestigationReports([input(), { ...input(), case: { ...tokenCase(otherMint), id: 'case-fixture-2' } }]);
  assert.deepEqual(pair[0].sections.map(section => section.id), [...INVESTIGATION_SECTION_IDS]);
  assert.deepEqual(pair[1].sections.map(section => section.id), pair[0].sections.map(section => section.id));
  await assert.rejects(() => buildInvestigationReport({ case: { kind: 'wallet', address: buyer }, provenance: { generatedAt } }), /token case/);
});

test('every cited claim has a post or signature with UTC time, and uncited items stay unverified', async () => {
  const report = await buildInvestigationReport(input());
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('never-export-ticket'), false);
  assert.equal(serialized.includes('private-analyst-note'), false);
  for (const item of report.claims) {
    if (item.status === 'unverified') assert.equal(item.citations.length, 0);
    else {
      assert.ok(item.citations.length > 0, item.id);
      for (const cite of item.citations) {
        assert.match(cite.at, /Z$/);
        assert.ok(cite.url.startsWith('https://'));
      }
    }
  }
  const unresolved = report.claims.find(item => item.id === 'finding:1');
  assert.equal(unresolved.status, 'unverified');
  assert.equal(unresolved.citations.length, 0);
  assert.match(unresolved.text, /^Unverified\./);
  assert.doesNotMatch(unresolved.text, /No extra classification/);
  const creation = report.claims.find(item => item.id === 'identity-creation');
  assert.equal(creation.status, 'observed');
  assert.equal(creation.kind, 'chain');
  assert.equal(creation.citations[0].signature, creationSignature);
  const exact = report.claims.find(item => item.id === 'x:1900000000000000001');
  assert.equal(exact.status, 'observed');
  assert.equal(exact.kind, 'social');
  assert.ok(exact.citations.some(cite => cite.postUrl === postUrl));
  assert.ok(exact.citations.some(cite => cite.signature === buySignature));
  const cashtag = report.claims.find(item => item.id === 'x:1900000000000000002');
  assert.equal(cashtag.status, 'unknown');
  assert.match(cashtag.detail, /cashtag collision/);
  const buyers = report.claims.find(item => item.id === 'buyers-sample');
  assert.equal(buyers.kind, 'trading');
  assert.equal(buyers.citations[0].signature, buySignature);
  assert.match(report.sections.find(section => section.id === 'buyers').paragraphs[0], /Unique buyers/);
  assert.match(report.sections.find(section => section.id === 'buyers').paragraphs[0], /Partial coverage|sample/i);
  assert.ok(report.gaps.some(gap => /fixture data/.test(gap)));
  assert.ok(report.gaps.some(gap => /analyst note/.test(gap)));
  assert.equal(report.provenance.policyVersion, '0.2.0');
  assert.equal(report.provenance.commit, 'abc1234');
  assert.equal(report.provenance.query.mint, mint);
  assert.equal(report.provenance.query.commitment, 'finalized');
  assert.equal(report.narrative.status, 'absent');
});

test('a grok summary is kept only when it cites this report', async () => {
  const bare = await buildInvestigationReport(input());
  const outside = acceptReportNarrative('See https://x.com/analyst/status/1900000000000000999', [postUrl], bare);
  assert.equal(outside.ok, false);
  const accepted = acceptReportNarrative('The wallet bought the token. The post cites the buy ' + postUrl + '.', [postUrl], bare);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.removed > 0, true);
  assert.doesNotMatch(accepted.summary, /The wallet bought the token/);
  assert.match(accepted.summary, /cites the buy/);
  assert.match(accepted.summary, /2026-11-30 20:00:00 UTC/);
  const withSummary = await buildInvestigationReport(input({
    narrative: { status: 'available', summary: accepted.summary, citations: accepted.citations, model: 'grok-test', at: generatedAt },
  }));
  assert.equal(withSummary.narrative.status, 'available');
  assert.notEqual(withSummary.contentHash, bare.contentHash);
  const markdown = renderInvestigationMarkdown(withSummary);
  assert.match(markdown, /The post cites the buy/);
  assert.match(markdown, new RegExp(postUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const discarded = await buildInvestigationReport(input({
    narrative: { status: 'available', summary: 'See https://x.com/analyst/status/1900000000000000999', citations: ['https://x.com/analyst/status/1900000000000000999'] },
  }));
  assert.equal(discarded.narrative.status, 'discarded');
  const discardedMarkdown = renderInvestigationMarkdown(discarded);
  assert.doesNotMatch(discardedMarkdown, /1900000000000000999/);
  assert.match(discardedMarkdown, /discarded/);
  const without = renderInvestigationMarkdown(bare);
  for (const title of ['Token identity', 'On-chain roles', 'X evidence', 'Unique buyers', 'Narrative summary', 'Observed, inferred, and unknown', 'Unverified', 'Gaps and limitations', 'Methodology', 'Reproducibility']) {
    assert.match(without, new RegExp(title));
  }
  assert.match(without, /No model summary was requested/);
  assert.match(without, new RegExp(bare.contentHash));
  assert.equal(without.includes('private-analyst-note'), false);
});

test('the shareable page escapes fixture markup and an evidence-log anchor does not change the content hash', async () => {
  const report = await buildInvestigationReport(input());
  const html = renderInvestigationHtml(report);
  assert.match(html, /content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/);
  assert.match(html, /Fixture &lt;token&gt;/);
  assert.doesNotMatch(html, /<token>|never-export-ticket|private-analyst-note/);
  assert.match(html, /<script type="application\/json" id="investigation-report">/);
  const embedded = JSON.parse(html.match(/<script type="application\/json" id="investigation-report">([\s\S]*)<\/script>/)[1].replace(/\\u003c/g, '<'));
  assert.equal(embedded.contentHash, report.contentHash);
  assert.equal(await investigationContentHash(embedded), report.contentHash);
  const anchor = { status: 'anchored', hash: 'a'.repeat(64), previousHash: 'b'.repeat(64), duplicate: false };
  const anchored = renderInvestigationMarkdown(report, anchor);
  assert.match(anchored, new RegExp(anchor.hash));
  assert.equal(report.contentHash, await investigationContentHash(report));
  assert.match(renderInvestigationMarkdown(report, { status: 'limit', reason: 'Daily report limit reached.' }), /not appended/);
});

test('the evidence log anchors the report hash once and detects an edited body', async () => {
  const saved = store();
  const report = await buildInvestigationReport(input());
  const first = await anchorInvestigationReport(saved, report);
  const again = await anchorInvestigationReport(saved, report);
  assert.equal(again.duplicate, true);
  assert.equal(again.hash, first.hash);
  const rows = await saved.ledger();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'investigation-report');
  assert.equal((await verifyLedger(rows)).valid, true);
  const edited = rows.map(row => ({ ...row }));
  edited[0].body_json = edited[0].body_json.replace(report.contentHash, 'f'.repeat(64));
  assert.equal((await verifyLedger(edited)).valid, false);
  assert.equal(anchorDecision(23).write, true);
  assert.equal(anchorDecision(24).write, false);
  assert.match(anchorDecision(24).reason, /24/);
});

test('app version recorded in reports matches package.json', () => {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(APP_VERSION, version);
  const terminal = readFileSync(new URL('../components/investigative-terminal.tsx', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../app/api/terminal/route.ts', import.meta.url), 'utf8');
  assert.match(terminal, /Copy report/);
  assert.match(terminal, /action: 'investigation-report'/);
  assert.match(route, /action === 'investigation-report'/);
  assert.match(route, /xEvidenceReceipt/);
});

const sampleReport = await buildInvestigationReport(input());
const sampleMarkdown = renderInvestigationMarkdown(sampleReport);
const sampleHtml = renderInvestigationHtml(sampleReport);
const samplePath = new URL('./fixtures/investigation-report-sample.md', import.meta.url);
const samplePage = new URL('./fixtures/investigation-report-sample.html', import.meta.url);
if (process.env.WRITE_SAMPLE === '1') {
  writeFileSync(samplePath, sampleMarkdown);
  writeFileSync(samplePage, sampleHtml);
}
test('the committed fixture sample is the generator output', () => {
  assert.equal(readFileSync(samplePath, 'utf8'), sampleMarkdown);
  assert.equal(readFileSync(samplePage, 'utf8'), sampleHtml);
  assert.match(sampleMarkdown, /fixture data/);
  assert.match(sampleMarkdown, new RegExp(sampleReport.contentHash));
});
