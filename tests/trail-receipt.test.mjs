import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { makeTrailReceipt } from '../lib/proof/trail-receipt.ts';

const saleSignature = encode58(new Uint8Array(64).fill(7));
const transfer = { slot: 1000, signature: 'firstTransfer', source: 'SenderWallet', amount: 4500, time: '2026-11-21T11:00:00Z', priorDestinationBalance: 350 };
const sale = { slot: 1001, signature: saleSignature, time: '2026-11-21T11:10:00Z', amount: 100, status: 'observed', venue: 'AMM', quote: { amount: 1.5, asset: 'SOL' } };
const from = Date.parse(transfer.time) / 1000;
const check = { status: 'checked', decoded: 8, returned: 9, open: true, capped: true, from, through: from + 2800, sampledThrough: from + 600, at: (from + 2800) * 1000 };
const base = { caseId: 'test-case', generatedAt: transfer.time, signature: transfer.signature, token: 'Token (TKN)',
  route: { mint: 'MintAddress', recipient: 'RecipientWallet', sales: [sale, sale], transfers: [
    { ...transfer, signature: 'lateTransfer', time: '2026-11-21T11:20:00Z' }, transfer,
  ], hidden: 0, check },
};

test('human receipt preserves selected transfer, unique source transaction URLs, actual times, prior balance and bounded coverage', async () => {
  const { html, filename } = await makeTrailReceipt(base);
  assert.match(html, /recipient subsequently sold the same token/);
  assert.match(html, /explorer.solana.com\/tx\/firstTransfer/);
  assert.doesNotMatch(html, /lateTransfer/);
  assert.equal(html.split('https://explorer.solana.com/tx/' + saleSignature).length - 1, 1);
  assert.match(html, new RegExp(saleSignature));
  assert.match(html, /2026-11-21 11:10:00 UTC/);
  assert.match(html, /held 350 units/);
  assert.match(html, /Slot<\/dt><dd>1000/);
  assert.match(html, /Slot<\/dt><dd>1001/);
  assert.match(html, /8 recipient transactions decoded from 9 results/);
  assert.match(html, /Latest decoded transaction in the sample: 2026-11-21 11:10:00 UTC/);
  assert.match(html, /page limit was reached/);
  assert.match(html, /window was still open/);
  assert.match(html, /cannot establish common wallet control/);
  assert.match(filename, /\.html$/);
  assert.equal((await makeTrailReceipt(base)).filename, filename);
});

test('filters, unavailable history and unchecked transfers produce distinct findings; inferred evidence remains qualified', async () => {
  for (const [props, expected] of [
    [{ sales: [], hidden: 2 }, /Filters hide the matching recipient activity/],
    [{ sales: [], check: { ...check, status: 'unavailable' } }, /history was unavailable when checked/],
    [{ sales: [], check: null }, /history has not been checked/],
    [{ sales: [] }, /No matching sale appeared in the sampled transactions/],
    [{ sales: [{ ...sale, status: 'inferred' }] }, /subsequent recipient swap is inferred/],
  ]) {
    const { html } = await makeTrailReceipt({ ...base, route: { ...base.route, ...props } });
    assert.match(html, expected);
    assert.doesNotMatch(html, /recipient subsequently sold the same token/);
  }
});

test('portable exports whitelist case data, opt in to notes and escape supplied content', async () => {
  const report = { ...base, ticket: 'never-export-ticket', note: '<img src=x onerror=alert(1)><script>alert(1)</script>', token: '<b>token</b>' };
  const excluded = await makeTrailReceipt(report);
  assert.doesNotMatch(excluded.html, /never-export-ticket|Analyst note|onerror|<b>token/);
  const included = await makeTrailReceipt({ ...report, analystNote: report.note });
  assert.match(included.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(included.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(included.html, /&lt;b&gt;token/);
  const approvedLogo = await readFile(new URL('../public/proof-mark.png', import.meta.url));
  const trustedBrandImage = `<img width="28" height="28" alt="" src="data:image/png;base64,${approvedLogo.toString('base64')}">`;
  assert.equal(included.html.split(trustedBrandImage).length - 1, 1, 'Exactly one approved brand image is embedded');
  assert.doesNotMatch(included.html.replace(trustedBrandImage, ''), /<img\b|<script\b|never-export-ticket/i);
  assert.match(included.html, /content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/);
  assert.notEqual(included.filename, excluded.filename);
  await assert.rejects(makeTrailReceipt({ ...base, signature: 'missing' }), /no longer visible/);
});


test('receipt retains archival selection evidence and partial account coverage without trusting markup', async () => {
  const coverage = { ...check, coverageNote: 'Curated from two <historical> source transactions.',
    historyScope: 'destination-account', historySignatures: 39 };
  const { html } = await makeTrailReceipt({ ...base, route: { ...base.route, check: coverage } });
  assert.match(html, /Curated from two &lt;historical&gt; source transactions/);
  assert.match(html, /latest 39 signatures returned for the destination token account/);
  assert.match(html, /up to five matching receipts read/);
});
