import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { encode58 } from '../lib/proof/core.mjs';
import { POLICY } from '../lib/proof/policy.mjs';
import { uniqueBuyerCoverage } from '../lib/proof/buyer-coverage.mjs';
import {
  accountAgeLabel, assessClaim, claimFromReceipt, claimRenderOk, guardModelClaims, presentFinding, presentPattern,
  relationshipClaim, renderClaim, renderClaimText,
} from '../lib/proof/cited-claim.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const claimSource = (await readFile(new URL('../components/cited-claim.tsx', import.meta.url), 'utf8'))
  .replace("from '@/lib/proof/cited-claim.mjs'", 'from ' + JSON.stringify(new URL('../lib/proof/cited-claim.mjs', import.meta.url).href));
const compiled = ts.transpileModule(claimSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
const { ClaimLine } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

const signature = encode58(new Uint8Array(64).fill(9));
const at = '2026-11-30T20:00:00.000Z';
const post = 'https://x.com/analyst/status/1900000000000000001';
const html = claim => renderToStaticMarkup(createElement(ClaimLine, { claim }));

test('a trading or social claim without a citation renders Unverified and does not assert', () => {
  for (const input of [
    { kind: 'trading', subject: 'trade', text: 'The wallet bought the token.', requestedStatus: 'observed', citations: [] },
    { kind: 'trading', subject: 'trade', text: 'The wallet sold the token.', requestedStatus: 'observed', citations: [{ signature, at: 'not-a-time' }] },
    { kind: 'social', subject: 'post', text: 'The account posted a call.', requestedStatus: 'observed', citations: [{ postUrl: post }] },
  ]) {
    const view = renderClaim(input);
    assert.equal(claimRenderOk(view), true);
    assert.equal(view.status, 'unverified');
    assert.equal(view.label, 'Unverified');
    assert.equal(view.citations.length, 0);
    assert.doesNotMatch(view.text, /bought|sold|posted/i);
    const markup = html(input);
    assert.match(markup, /data-claim-status="unverified"/);
    assert.match(markup, />Unverified</);
    assert.doesNotMatch(markup, /bought|sold|posted/i);
  }
});

test('a cited chain fact uses the same citation rule as a trade', () => {
  const cited = assessClaim({ kind: 'chain', text: 'Declared creator is named in the creation instruction.', requestedStatus: 'observed', citations: [{ signature, at }] });
  const bare = assessClaim({ kind: 'chain', text: 'Declared creator is named in the creation instruction.', requestedStatus: 'observed', citations: [] });
  assert.equal(cited.status, 'observed');
  assert.equal(cited.citations[0].signature, signature);
  assert.equal(bare.status, 'unverified');
  assert.equal(bare.citations.length, 0);
  assert.doesNotMatch(bare.text, /Declared creator/);
  assert.equal(claimRenderOk(renderClaim(cited)), true);
});

test('a cited trading claim shows Observed, the signature, and UTC, and stays distinct from Inferred and Unknown', () => {
  const observed = renderClaim({ kind: 'trading', subject: 'trade', text: 'The wallet bought the token.', requestedStatus: 'observed', citations: [{ signature, at }] });
  const inferred = renderClaim({ kind: 'trading', subject: 'trade', text: 'The wallet sold the token.', requestedStatus: 'inferred', citations: [{ postUrl: post, at }] });
  const unknown = renderClaim({ kind: 'social', subject: 'post', text: 'The post names the mint.', requestedStatus: 'unknown', citations: [{ postUrl: post, at }] });
  for (const view of [observed, inferred, unknown]) assert.equal(claimRenderOk(view), true);
  assert.equal(observed.label, 'Observed');
  assert.equal(inferred.label, 'Inferred');
  assert.equal(unknown.label, 'Unknown');
  assert.notEqual(observed.label, inferred.label);
  assert.match(renderClaimText(observed), new RegExp(signature));
  assert.match(renderClaimText(observed), /2026-11-30 20:00:00 UTC/);
  assert.match(html(observed), new RegExp('solscan.io/tx/' + signature));
  assert.match(html(inferred), new RegExp(post));
  assert.match(html(unknown), /Unknown/);
  assert.equal(claimRenderOk({ ...observed, citations: [], asserted: true }), false);
});

test('ownership, control, coordination, and intent stay Unverified unless a policy rule lists that subject and evidence is attached', () => {
  const citations = [{ signature, at }];
  for (const subject of ['ownership', 'control', 'coordination', 'intent']) {
    const plain = renderClaim({ kind: 'relationship', subject, text: 'The wallets ' + subject + ' the trade.', requestedStatus: 'observed', citations, evidence: { signature }, policyRule: 'shared-funding' });
    assert.equal(plain.status, 'unverified');
    assert.equal(plain.label, 'Unverified');
    assert.equal(claimRenderOk(plain), true);
    assert.doesNotMatch(plain.text, new RegExp('The wallets ' + subject));
    assert.match(html(plain), /Unverified/);
  }
  const funding = relationshipClaim({ rule: 'shared-funding', wallets: ['a', 'b'] }, citations);
  assert.equal(funding.status, 'inferred');
  assert.equal(funding.label, 'Inferred');
  assert.match(funding.text, /unproven|does not/i);
  const open = assessClaim({
    kind: 'relationship', subject: 'control', text: 'Control is supported by the published rule.',
    policyRule: 'cited-control', citations, evidence: { signature },
  }, { rules: [...POLICY.rules, { id: 'cited-control', status: 'observed', subjects: ['control'], meaning: 'Test rule.' }] });
  assert.equal(open.status, 'observed');
  assert.equal(open.policyRule, 'cited-control');
  assert.equal(claimRenderOk(renderClaim(open)), true);
  const missingEvidence = assessClaim({
    kind: 'relationship', subject: 'control', text: 'Control is supported by the published rule.',
    policyRule: 'cited-control', citations, evidence: null,
  }, { rules: [{ id: 'cited-control', status: 'observed', subjects: ['control'], meaning: 'Test rule.' }] });
  assert.equal(missingEvidence.status, 'unverified');
});

test('model text drops uncited trading sentences and replaces coordination with Unverified', () => {
  const mixed = guardModelClaims('The wallet bought the token. See ' + post + ' in the bounded sample. They coordinated the exit.', {
    allowedPosts: [post], citationTimes: { [post]: at },
  });
  assert.equal(mixed.removed.length, 2);
  assert.doesNotMatch(mixed.text, /bought|coordinated the exit/);
  assert.match(mixed.text, /Unverified/);
  assert.match(mixed.text, /Coordination is not established/);
  assert.ok(mixed.text.includes(post));
  const kept = guardModelClaims('Observed post ' + post + ' names a buy (' + signature + ').', {
    allowedPosts: [post], allowedSignatures: [signature], citationTimes: { [post]: at, [signature]: at },
  });
  assert.match(kept.text, /bought|buy/i);
  assert.match(kept.text, /2026-11-30 20:00:00 UTC/);
  assert.equal(guardModelClaims('This does not establish intent or control.', { allowedPosts: [post] }).removed.length, 0);
  const created = guardModelClaims('The buyer is a newly created account.');
  assert.match(created.text, /not evidence the account was newly created/);
  assert.doesNotMatch(created.text, /^Newly created account/);
  const seen = guardModelClaims('The wallet is newly seen.');
  assert.match(seen.text, /Newly seen in this sample/);
  assert.doesNotMatch(seen.text, /newly created account/i);
});

test('newly seen in this sample stays separate from a newly created account', () => {
  const seen = accountAgeLabel('newly-seen-in-sample');
  const created = accountAgeLabel('newly-created-account', [{ signature, at }]);
  const missing = accountAgeLabel('newly-created-account', []);
  assert.equal(seen.label, 'Newly seen in this sample');
  assert.equal(created.label, 'Newly created account');
  assert.notEqual(seen.label, created.label);
  assert.match(seen.note, /not evidence the account was newly created/);
  assert.doesNotMatch(created.note, /Newly seen/);
  assert.equal(missing.label, 'Unverified');
  assert.match(missing.note, /not evidence the account was newly created/);
  const coverage = uniqueBuyerCoverage({ examined: 6, available: 6, countBasis: 'newly-seen-in-sample', observedBuyers: 2, coveredStart: at, coveredEnd: at });
  assert.equal(coverage.countLabel, seen.label);
});

test('findings, patterns, and receipts do not render an uncited assertion', () => {
  const finding = presentFinding({
    title: '3 wallets entered in one slot', text: 'Slot 9 contains a same-token entry cohort.', status: 'inferred', receipts: [signature],
  }, [{ signature, time: at, side: 'buy' }]);
  assert.equal(finding.trade.status, 'inferred');
  assert.equal(finding.sensitive.status, 'unverified');
  assert.equal(claimRenderOk(renderClaim(finding.trade)), true);
  assert.equal(claimRenderOk(renderClaim(finding.sensitive)), true);
  assert.match(html(finding.sensitive), /Coordination is not established/);
  const pattern = presentPattern({ bias: 'buy', from: Date.parse(at), signatures: [signature, signature], inferred: 0 });
  assert.equal(pattern.intent.label, 'Unverified');
  assert.equal(pattern.trade.label, 'Observed');
  assert.match(renderClaimText(pattern.trade), /2026-11-30 20:00:00 UTC/);
  const bare = claimFromReceipt({ title: 'Note', status: 'observed', summary: 'The wallet bought the token.', time: at });
  assert.equal(bare.status, 'unverified');
  assert.doesNotMatch(renderClaimText(bare), /bought/);
  const cited = claimFromReceipt({ title: 'Sale', status: 'observed', summary: 'The wallet sold the token.', signature, time: at });
  assert.equal(cited.status, 'observed');
  assert.match(renderClaimText(cited), new RegExp(signature));
});
