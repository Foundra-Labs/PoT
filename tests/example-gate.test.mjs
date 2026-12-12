import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bindExampleGate } from '../lib/proof/example-gate.mjs';
import { LAUNCH_BAR_EARLY, LAUNCH_BAR_EMPTY, LAUNCH_BAR_LATER, launchWindowModel } from '../lib/proof/scanner-summary.mjs';

test('the example card gate follows viewport changes and removes the listener', () => {
  const listeners = new Map();
  const media = {
    matches: false,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  const seen = [];
  const stop = bindExampleGate(media, value => seen.push(value));
  assert.deepEqual(seen, [false]);
  media.matches = true;
  listeners.get('change')();
  assert.deepEqual(seen, [false, true]);
  stop();
  assert.equal(listeners.has('change'), false);
  const page = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  assert.match(page, /bindExampleGate\(media/);
  assert.match(page, /stop\(\)/);
  const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  assert.match(css, /\.pot-cols--7-5\{grid-template-columns:minmax\(0,7fr\) minmax\(0,5fr\);align-items:start\}/);
  assert.equal(LAUNCH_BAR_EMPTY, 'No buys in the first 12 slots.');
  assert.equal(LAUNCH_BAR_EARLY, 'Launch');
  assert.equal(LAUNCH_BAR_LATER, 'Later');
  assert.match(page, /launchWindowModel/);
  assert.match(page, /<BarStrip /);
  assert.equal(launchWindowModel({ createdAt: new Date().toISOString(), slotBuys: null }), null);
});
