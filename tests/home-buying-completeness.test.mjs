import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { blockSampleCoverage } from '../lib/proof/buyer-coverage.mjs';

const route = readFileSync(new URL('../app/api/home-rankings/route.ts', import.meta.url), 'utf8');
const start = route.indexOf('async function buying()');
const end = route.indexOf('\nasync function ', start + 1);
assert.ok(start >= 0 && end > start, 'buying reader is available in the route');
const js = ts.transpileModule(route.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const buying = new Function(
  'readActiveWalletSample', 'rankBoughtTokens', 'buyerEvidenceByMint', 'buyerSpend',
  'lookupHref', 'xSearchConfigured', 'blockSampleCoverage', 'limit',
  js + '\nreturn buying;',
);

for (const { read, ranked } of [
  { read: 8, ranked: 14 },
  { read: 7, ranked: 14 },
  { read: 8, ranked: 35 },
]) {
  test(`buying API: ${read}/8 blocks and ${ranked} ranked tokens keeps the board partial flag on buyer coverage`, async () => {
    const now = Math.floor(Date.now() / 1000);
    const rows = Array.from({ length: ranked }, (_, n) => ({ mint: `fixture-${n}` }));
    const sample = {
      requested: 8, transactionsExamined: 40, signaturesExamined: 40,
      checkedAt: now * 1000, trades: [], symbols: {},
      blocks: Array.from({ length: read }, (_, n) => ({ slot: 100 + n, time: now - read + n })),
    };
    const run = buying(async () => sample, () => rows, () => new Map(), () => ({}),
      () => '/fixture', async () => false, blockSampleCoverage, 20);
    const actual = await run();
    assert.equal(actual.partial, actual.buyerCoverage.partial);
    assert.equal(actual.partial, true);
    assert.equal(actual.requestedBlocks, 8);
    assert.equal(actual.sampleSlots.length, read);
    assert.equal(actual.rows.length, Math.min(20, ranked));
    const reasons = new Set(actual.buyerCoverage.reasons.map(reason => reason.code));
    assert.equal(reasons.has('sampled'), true);
    assert.equal(reasons.has('provider-error'), read < 8);
    assert.equal(reasons.has('cap'), ranked > 20);
    assert.match(actual.buyerCoverage.statement, new RegExp('Blocks read: ' + read + ' of 8'));
  });
}
