import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTokenSparkline, sparklineModel } from '../lib/proof/sparkline.mjs';

test('a failed or empty OHLCV read draws no sparkline', () => {
  for (const closes of [null, undefined, [], [1], [Number.NaN, 2], [0, -1], '1,2']) {
    assert.equal(sparklineModel(closes), null);
  }
  const drawn = sparklineModel([1, 1.4, 1.2]);
  assert.ok(drawn);
  assert.match(drawn.points, /,/);
  assert.equal(drawn.points.split(' ').length, 3);
});

test('sparkline reads 24h and 1h together and hides a failed read', async () => {
  const calls = [];
  const both = await loadTokenSparkline(async range => {
    calls.push(range);
    await new Promise(resolve => setTimeout(resolve, 5));
    if (range === '24H') return { bars: [{ close: 1 }, { close: 2 }] };
    return { bars: [{ close: 3 }, { close: 4 }] };
  }, 1000);
  assert.deepEqual(calls.sort(), ['1H', '24H']);
  assert.equal(both.window, '24h');
  assert.deepEqual(both.closes, [1, 2]);
  const shorter = await loadTokenSparkline(async range => range === '1H' ? { bars: [{ close: 3 }, { close: 4 }] } : { bars: [] });
  assert.equal(shorter.window, '1h');
  const hidden = await loadTokenSparkline(async () => { throw new Error('ohlcv down'); });
  assert.equal(hidden, null);
  const slow = await loadTokenSparkline(() => new Promise(() => {}), 20);
  assert.equal(slow, null);
});
