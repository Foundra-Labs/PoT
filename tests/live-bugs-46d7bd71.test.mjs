import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { toneLabel } from '../lib/proof/readout.mjs';
import { launchEvidenceSettled } from '../lib/proof/scanner-summary.mjs';
import { alignVerdict, safetyCells } from '../lib/proof/token-page.mjs';
import { checkSummary, evidenceView } from '../lib/proof/verdict-receipt.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const href = 'https://solscan.io/account/' + mint;
const look = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
const receipt = readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8');
const launch = readFileSync(new URL('../components/live-launch-receipt.tsx', import.meta.url), 'utf8');

test('check pills and receipt summaries never say unknown', () => {
  const cells = safetyCells({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    lp: { status: 'burned', href, slot: 4 },
    checked: true, recent: false, holderCount: 824480, topShare: 64.71, symbol: 'JUP',
  });
  const top = cells.find(cell => cell.id === 'top10');
  assert.equal(top.thirdParty, true);
  assert.equal(top.value, '64.71%');
  assert.equal(toneLabel(top), 'Info');
  assert.equal(toneLabel({ thirdParty: true, id: 'top10', value: '64.71%' }), 'Info');
  const line = checkSummary([
    { label: 'Clean' }, { label: 'Info' }, { label: 'Not read' }, { label: 'Unknown' },
  ]);
  assert.equal(line, '4 checks · 1 clean · 2 info · 1 not read');
  assert.equal(/unknown/i.test(line), false);
  assert.equal(look.includes("'Unknown'"), false);
});

test('receipt evidence keeps a short Solscan link and no visible URL', () => {
  const pool = 'C1MgLoJj7n1M4xw5Y2v3pQrStUvWxYzAbCdEfGhJk9mN';
  const view = evidenceView('pool JUP / SOL https://solscan.io/account/' + pool + ' vaults https://solscan.io/account/' + mint);
  assert.equal(view.text, 'pool JUP / SOL vaults');
  assert.equal(view.text.includes('https://'), false);
  assert.equal(view.links.map(link => link.label).join(' '), pool.slice(0, 4) + '…' + pool.slice(-4) + ' ' + mint.slice(0, 4) + '…' + mint.slice(-4));
  assert.equal(view.links.every(link => link.href.startsWith('https://solscan.io/account/')), true);
  assert.match(receipt, /evidenceView/);
  assert.equal(receipt.includes('row.evidence.split'), false);
});

test('an established token with an unread NFT pool keeps its concentration verdict', () => {
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href };
  const facts = [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }];
  const cells = safetyCells({
    facts, lp: nft, checked: true, recent: false,
    holderCount: 824480, topShare: 64.71, symbol: 'JUP',
  });
  const aligned = alignVerdict('No major flags found in checked evidence', cells, nft);
  assert.equal(aligned.headline, 'Some concerns');
  assert.equal(aligned.pill.label, 'Some concerns');
  assert.equal(aligned.failedCount, 0);
  assert.equal(aligned.hero.value, '64.71');
  assert.equal(aligned.hero.unit, '%');
  assert.equal(aligned.headline.includes('Not enough evidence'), false);
  assert.equal(toneLabel(cells.find(cell => cell.id === 'lp')), 'Info');
  assert.equal(cells.find(cell => cell.id === 'lp').value, 'Concentrated-liquidity pool (NFT positions)');
  const quiet = alignVerdict('No major flags found in checked evidence', safetyCells({
    facts, lp: nft, checked: true, recent: false, holderCount: 12, topShare: 10, symbol: 'JUP',
  }), nft);
  assert.equal(quiet.headline, 'No major flags found in checked evidence');
  assert.equal(quiet.pill.label, 'Clean');
});

test('featured launch evidence settles without waiting for a hidden funding panel', () => {
  const recent = { createdAt: new Date().toISOString() };
  const old = { createdAt: '2020-01-01T00:00:00.000Z' };
  assert.equal(launchEvidenceSettled({ result: recent, silent: true, automaticFunding: true }), true);
  assert.equal(launchEvidenceSettled({ result: recent, silent: false, automaticFunding: true }), false);
  assert.equal(launchEvidenceSettled({ result: old, silent: false, automaticFunding: true }), true);
  assert.equal(launchEvidenceSettled({ problem: 'Launch source unavailable.', silent: true, automaticFunding: true }), true);
  assert.equal(launchEvidenceSettled({ silent: true }), false);
  assert.match(launch, /launchEvidenceSettled/);
});

test('methodology analytics is allowed on the public alpha and a GET stays closed', async () => {
  const env = { POT_DEMO: '1' };
  const post = new Request('https://proofoftouch.com/api/analytics', { method: 'POST' });
  assert.equal(publicAlphaRequest(post, env), post);
  const get = publicAlphaRequest(new Request('https://proofoftouch.com/api/analytics'), env);
  assert.equal(get.status, 404);
  assert.match(await get.text(), /Not available in the public alpha/);
});
