import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptExplanation, buildEvidencePacket, templateExplain } from '../lib/proof/explain-packet.mjs';
import { explainPacket } from '../lib/proof/grok-explain.mjs';

const reply = text => ({ ok: true, text: async () => text });

const href = 'https://solscan.io/account/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const receiptId = 'ab'.repeat(32);
const packet = buildEvidencePacket({
  facts: [
    { id: 'mint-authority', title: 'Mint authority is active', href, slot: 10 },
    { id: 'holder-top', title: 'Top 3 token accounts hold 10.00% of mint supply', href, slot: 10 },
  ],
  receipt: { kind: 'receipt', id: receiptId, count: 2, launch: { signature: '5'.repeat(88), slot: 9 } },
});

function store() {
  const state = new Map();
  const locks = new Set();
  return {
    state,
    async getState(key) { return state.has(key) ? state.get(key) : null; },
    async putState(key, value) { state.set(key, value); },
    async acquire(name) { if (locks.has(name)) return false; locks.add(name); return true; },
    async release(name) { locks.delete(name); },
  };
}

test('the packet keeps fact ids and the template cannot invent a number', () => {
  assert.deepEqual(packet.facts.map(fact => fact.id), ['mint-authority', 'holder-top', 'opening-buys']);
  assert.equal(packet.receiptSha, receiptId);
  const sentences = templateExplain(packet);
  assert.equal(sentences.length, 3);
  assert.equal(sentences[0].text, 'Mint authority is active.');
  assert.equal(sentences[1].text, 'Top 3 token accounts hold 10.00% of mint supply.');
  const accepted = acceptExplanation({
    items: [
      { lead: 'Key finding:', factId: 'mint-authority' },
      { lead: 'Also:', factId: 'holder-top' },
    ],
  }, packet);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.sentences[0].text, 'Key finding: Mint authority is active.');
  assert.equal(accepted.sentences[1].text, 'Also: Top 3 token accounts hold 10.00% of mint supply.');
  assert.equal(acceptExplanation({
    items: [
      { lead: 'Key finding:', factId: 'missing-row' },
      { lead: 'Also:', factId: 'mint-authority' },
    ],
  }, packet).reason, 'fact');
  assert.equal(acceptExplanation({
    items: [
      { lead: 'Key finding:', factId: 'mint-authority' },
      { lead: 'Also:', factId: 'mint-authority' },
    ],
  }, packet).reason, 'duplicate');
  assert.equal(acceptExplanation({
    items: [
      { lead: 'Warning:', factId: 'mint-authority' },
      { lead: 'Also:', factId: 'holder-top' },
    ],
  }, packet).reason, 'lead');
  assert.equal(acceptExplanation({
    items: [
      { lead: 'Key finding:', factId: 'mint-authority', extra: true },
      { lead: 'Also:', factId: 'holder-top' },
    ],
  }, packet).reason, 'extra');
  assert.equal(acceptExplanation({
    items: [
      { lead: 'Key finding:', factId: 'mint-authority' },
      { lead: 'Also:', factId: 'holder-top' },
      { lead: 'Note:', factId: 'opening-buys' },
      { lead: 'Note:', factId: 'mint-authority' },
    ],
  }, packet).reason, 'count');
  assert.equal(acceptExplanation({ items: [{ lead: 'Key finding:', factId: 'mint-authority' }] }, packet).reason, 'count');
  assert.equal(acceptExplanation({ items: accepted.sentences, headline: 'High concern' }, packet).ok, false);
});

test('a rejected model response falls back to the template and is not cached', async () => {
  const saved = store();
  const env = { POT_XAI_API_KEY: 'xai-key-value-not-real', POT_GROK_MODEL: 'grok-test' };
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return reply(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'not json' }] }] }));
  };
  const first = await explainPacket(saved, packet, env, fetchImpl);
  assert.equal(first.source, 'template');
  assert.equal(first.sentences.length, 3);
  assert.equal(calls, 1);
  assert.equal(saved.state.size, 0);
  const badType = items => reply(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ items }) }] }] }));
  assert.equal((await explainPacket(store(), packet, env, async () => badType([{ lead: 1, factId: 'mint-authority' }, { lead: 'Also:', factId: 'holder-top' }]))).source, 'template');
  assert.equal((await explainPacket(store(), packet, env, async () => badType([{ lead: 'Key finding:', factId: 4 }, { lead: 'Also:', factId: 'holder-top' }]))).source, 'template');
  const second = await explainPacket(saved, packet, {}, fetchImpl);
  assert.equal(second.source, 'template');
  assert.equal(calls, 1);
});

test('an accepted explanation is cached under the receipt sha and does not call again', async () => {
  const saved = store();
  const env = { POT_XAI_API_KEY: 'xai-key-value-not-real', POT_GROK_MODEL: 'grok-test' };
  const body = JSON.stringify({ items: [
    { lead: 'Key finding:', factId: 'mint-authority' },
    { lead: 'Also:', factId: 'holder-top' },
  ] });
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    assert.equal(url, 'https://api.x.ai/v1/responses');
    assert.match(init.headers.authorization, /^Bearer xai-key-value-not-real$/);
    const sent = JSON.parse(init.body);
    assert.equal(sent.model, 'grok-test');
    assert.equal(sent.text.format.type, 'json_schema');
    assert.equal(sent.text.format.schema.required[0], 'items');
    assert.deepEqual(sent.text.format.schema.properties.items.items.properties.factId.enum, ['mint-authority', 'holder-top', 'opening-buys']);
    assert.equal(JSON.stringify(sent.input).includes('10.00'), false);
    assert.equal(JSON.stringify(sent).includes('High concern'), false);
    return reply(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: body }] }] }));
  };
  const first = await explainPacket(saved, packet, env, fetchImpl);
  assert.equal(first.source, 'grok');
  assert.equal(first.sentences[0].text, 'Key finding: Mint authority is active.');
  assert.equal(first.sentences[1].text, 'Also: Top 3 token accounts hold 10.00% of mint supply.');
  assert.equal(calls, 1);
  const key = [...saved.state.keys()].find(name => String(name).includes(receiptId));
  assert.match(key, new RegExp('^grok-explain:v1:[0-9a-f]{12}:' + receiptId + '$'));
  const second = await explainPacket(saved, packet, env, fetchImpl);
  assert.equal(second.source, 'grok');
  assert.equal(calls, 1);
  const capped = await explainPacket(store(), packet, env, fetchImpl, async () => { throw Object.assign(new Error('cap'), { status: 429, scope: 'site' }); });
  assert.equal(capped.source, 'template');
  const huge = await explainPacket(store(), packet, env, async () => ({ ok: true, text: async () => 'x'.repeat(9000) }));
  assert.equal(huge.source, 'template');
  let cancelled = false;
  const streamed = await explainPacket(store(), packet, env, async () => ({
    ok: true,
    body: {
      getReader() {
        let sent = false;
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: new Uint8Array(9000) };
          },
          async cancel() { cancelled = true; },
        };
      },
    },
  }));
  assert.equal(streamed.source, 'template');
  assert.equal(cancelled, true);
  await assert.rejects(explainPacket(store(), packet, env, fetchImpl, async () => { throw Object.assign(new Error('cap'), { status: 429, scope: 'ip' }); }), error => error.status === 429 && error.scope === 'ip');
});
