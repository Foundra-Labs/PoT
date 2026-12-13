import assert from 'node:assert/strict';
import test from 'node:test';
import { creatorSupplyShare, toneCounts, toneLabel } from '../lib/proof/readout.mjs';
import { creatorHoldingPercent, safetyCells } from '../lib/proof/token-page.mjs';

const href = 'https://solscan.io/account/CreatorWallet111111111111111111111111111';
const facts = [
  { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
];
const lp = { status: 'burned', href, slot: 4 };

function riskNotChecked(cells) {
  const counts = toneCounts(cells);
  const info = cells.filter(cell => toneLabel(cell) === 'Info').length;
  return Math.max(0, counts.grey - info);
}

function cells(holding) {
  return safetyCells({
    facts, lp, checked: true, symbol: 'BEAT', holderCount: 1200, holding,
  });
}

test('a live getTokenAccountsByOwner creator balance is evaluated and is not Not checked', () => {
  const plain = cells(null);
  assert.equal(plain.some(cell => cell.id === 'creator'), false);

  const unread = { id: 'creator', value: null, thirdParty: false };
  assert.equal(toneLabel(unread), 'Not checked');

  const balance = {
    amountText: '35,323.892708',
    href,
    slot: 480821585,
    supplyUi: 1_000_000_000,
  };
  assert.equal(creatorHoldingPercent(balance) < 1, true);
  const measured = cells(balance);
  const creator = measured.find(cell => cell.id === 'creator');
  assert.match(creator.api, /getTokenAccountsByOwner · finalized slot 480821585/);
  assert.match(creator.value, /35,323\.892708 BEAT/);
  assert.equal(toneLabel(creator), 'Clean');
  assert.notEqual(toneLabel(creator), 'Not checked');
  assert.equal(riskNotChecked(measured), riskNotChecked(plain));

  const noPercent = cells({ amountText: '35,323.892708 BEAT', href, slot: 480821585 });
  const open = noPercent.find(cell => cell.id === 'creator');
  assert.equal(creatorSupplyShare(open), null);
  assert.equal(toneLabel(open), 'Info');
  assert.notEqual(toneLabel(open), 'Not checked');
  assert.equal(riskNotChecked(noPercent), riskNotChecked(plain));

  const preset = cells({ amountText: '250,000,000', href, slot: 9, supplyPercent: 25 });
  assert.equal(toneLabel(preset.find(cell => cell.id === 'creator')), 'Watch');
  const heavy = cells({ amountText: '600,000,000', href, slot: 9, supplyPercent: 60 });
  assert.equal(toneLabel(heavy.find(cell => cell.id === 'creator')), 'Concern');
  assert.equal(riskNotChecked(preset), riskNotChecked(plain));
  assert.equal(riskNotChecked(heavy), riskNotChecked(plain));
});
