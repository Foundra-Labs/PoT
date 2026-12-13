import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDexList } from '../lib/proof/market-read.mjs';

const mint = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

test('a dex token list distinguishes a failed payload from a mint with no pool', () => {
  assert.equal(classifyDexList(null, mint).status, 'unavailable');
  assert.equal(classifyDexList({ error: 'down' }, mint).status, 'unavailable');
  assert.equal(classifyDexList([], mint).status, 'missing');
  assert.equal(classifyDexList([{ baseToken: { address: 'other' } }], mint).status, 'missing');
  const ready = classifyDexList([
    { baseToken: { address: mint }, liquidity: { usd: 1 } },
    { baseToken: { address: mint }, liquidity: { usd: 9 } },
  ], mint);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.pair.liquidity.usd, 9);
});
