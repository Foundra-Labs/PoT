import test from 'node:test';
import assert from 'node:assert/strict';
import fixture from './fixtures/fight-relay.json' with {type:'json'};
import { closedRelayTransfers } from '../lib/proof/relay-transfers.mjs';
import { classifySourceEvidence, sourceHistoryCandidates } from '../lib/proof/launch-account-trace.mjs';

const mint = '8cafoLwkkkdzwkE7KSaNstgLqpqhDnW8wEHVJ9ezpump';
const creator = '3mrBPNFAbwHaZZb24aXFAdPSmkfuWrbixyz2cZLdnLPv';
const anchor = {wallet:creator,slot:475682818,time:new Date(1796024758*1000).toISOString(),role:'creator'};
const decode = record => closedRelayTransfers([record],mint);

test('FIGHT creator distribution resolves the final owner across same-transaction account closure', () => {
  const evidence = classifySourceEvidence(mint,[fixture,fixture],[anchor]);
  assert.equal(evidence.directSales.length,0);
  assert.equal(evidence.transfers.length,1);
  const [r]=evidence.transfers;
  assert.equal(r.source,creator);
  assert.equal(r.relayAccount,'5p1tmvH1NE4PaxSYhWwi6P5BKW7d3vLLUF6cJVo1qFLf');
  assert.equal(r.recipient,'GJo2z6qd6KGxfLXXt2qhechsvmVcTH6WFyf4SJyE1BH3');
  assert.equal(r.amountRaw,'55433643369');
  assert.equal(r.priorDestinationBalance,0);
  const row={signature:r.signature,slot:r.slot,blockTime:fixture.tx.blockTime,err:null};
  assert.deepEqual(sourceHistoryCandidates(anchor,[row],new Set()),[]);
  assert.deepEqual(sourceHistoryCandidates(anchor,[row],new Set(),Infinity,181,86400),[r.signature]);
});

test('unbalanced, reordered, unsigned, wrong-mint and ambiguous relay paths remain unclassified', () => {
  const edits = [
    t => {t.meta.err = 'failed';},
    t => {t.transaction.message.accountKeys.find(k=>k.pubkey===creator).signer=false;},
    t => {t.transaction.message.instructions[4].parsed.info.amount='1';},
    t => {t.transaction.message.instructions[4].parsed.info.authority=creator;},
    t => {t.transaction.message.instructions[5].parsed.info.owner=creator;},
    t => {t.transaction.message.instructions[5].programId='other';},
    t => {t.transaction.message.instructions.reverse();},
    t => {t.transaction.message.instructions.push(t.transaction.message.instructions[4]);},
    t => {t.meta.innerInstructions=[];},
    t => {t.meta.postTokenBalances.find(r=>r.owner==='GJo2z6qd6KGxfLXXt2qhechsvmVcTH6WFyf4SJyE1BH3').uiTokenAmount.amount='0';},
  ];
  for (const edit of edits) {
    const record=structuredClone(fixture);edit(record.tx);
    assert.deepEqual(decode(record),[]);
  }
  assert.deepEqual(closedRelayTransfers([fixture],'other'),[]);
});
