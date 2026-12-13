import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { showSavedExample } from '../lib/proof/example-reading.mjs';
import { uniqueCreditLabels } from '../lib/proof/mint-header.mjs';

const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
const look = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');

test('a stat timestamp sits on its own line under the figure', () => {
  assert.match(css, /\.pot-stat > small\.pot-cell__note\{display:block;margin-top:4px\}/);
  assert.match(look, /<b className="num">/);
  assert.match(look, /<small className="pot-cell__note"><time dateTime=\{figure\.asOf\}>\{'as of ' \+ figure\.asOf\.slice\(11, 16\) \+ ' UTC'\}<\/time><\/small>/);
  assert.doesNotMatch(look, /figure\.value\}as of|figure\.value\} as of/);
});

test('the token source row names CoinGecko Pro once and keeps the API link', () => {
  const rows = uniqueCreditLabels([
    { label: 'CoinGecko Pro', href: 'https://www.coingecko.com/en/api', group: 'identity' },
    { label: 'on-chain via Solana RPC', href: 'https://solscan.io/account/mint', group: 'account' },
    { label: 'CoinGecko Pro', href: 'https://www.coingecko.com/en/api', group: 'links' },
    { label: 'Data by CoinGecko API', href: 'https://www.coingecko.com/en/api' },
  ]);
  assert.deepEqual(rows.map(row => row.label), ['CoinGecko Pro', 'on-chain via Solana RPC', 'Data by CoinGecko API']);
  assert.equal(rows.filter(row => row.label === 'CoinGecko Pro').length, 1);
  assert.equal(rows.find(row => row.label === 'Data by CoinGecko API').href, 'https://www.coingecko.com/en/api');
  assert.equal(uniqueCreditLabels([{ label: '  ', href: 'https://www.coingecko.com/en/api' }]).length, 0);
  assert.match(look, /uniqueCreditLabels\(/);
  assert.match(look, /https:\/\/www\.coingecko\.com\/en\/api/);
  assert.match(look, /https:\/\/www\.geckoterminal\.com/);
});

test('the saved example reading is only the fallback when live Trending is unavailable', () => {
  const reading = { saved: '2026-11-30 21:12 UTC', symbol: 'ABR' };
  assert.equal(showSavedExample(reading, 'ready'), null);
  assert.equal(showSavedExample(reading, 'pending'), null);
  assert.equal(showSavedExample(null, 'unavailable'), null);
  assert.equal(showSavedExample(reading, 'unavailable'), reading);
  assert.match(home, /showSavedExample\(example, trending\)/);
  assert.match(home, /onStatus=\{setTrending\}/);
  assert.match(home, /<ExampleCard/);
});
