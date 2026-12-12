import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
const trend = readFileSync(new URL('../components/trending-example.tsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../components/public-proof-shell.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
const look = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');

test('the public home uses the mockup sections and the approved free line', () => {
  assert.match(home, /Solana token investigation/);
  assert.match(home, /Paste a mint, a name or a ticker\. You get one verdict, the checks behind it and a receipt for every number\./);
  assert.match(home, /Checking…' : 'Check'/);
  assert.match(home, /See what your wallet is exposed to/);
  assert.match(home, /Every figure has a receipt/);
  assert.match(home, /Colour never works alone/);
  assert.match(home, /Not checked is said out loud/);
  assert.match(home, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  const search = home.indexOf('pot-search');
  const leaderboard = home.indexOf('<TrendingExample');
  const example = home.indexOf('<ExampleCard');
  assert.ok(search >= 0 && leaderboard > search && example > leaderboard);
  assert.equal(home.match(/<TrendingExample/g).length, 1);
  assert.doesNotMatch(home, /EXAMPLE_USDC|EXAMPLE_JUP|>USDC<\/button>|>JUP<\/button>/);
  assert.match(trend, /href=\{'\/t\/' \+ pick\.mint\}/);
  assert.match(trend, /pot-up/);
  assert.match(trend, /pot-down/);
  assert.doesNotMatch(trend, /No current pools|pot-safe|pot-risk/);
  assert.match(shell, /<a href="https:\/\/www\.coingecko\.com\/en\/api" target="_blank" rel="noopener noreferrer">Data by CoinGecko API<\/a> · Chain facts: Solana RPC/);
  assert.match(shell, /Not investment advice/);
  assert.match(shell, /pot-foot-method/);
  assert.match(css, /@media \(min-width:480px\)\{\.pot-nav a\.link\[href="\/methodology"\]\{display:inline-flex;white-space:nowrap\}\}/);
  assert.match(css, /@media \(min-width:480px\)\{\.pot-foot-method\{display:none\}\}/);
  assert.match(css, /\.pot-foot-method\{display:inline-flex;white-space:nowrap/);
  assert.match(css, /\.pot-avatar\{[^}]*color:#EEF4EF/);
  assert.match(look, /counts\.red \+ counts\.amber \+ counts\.green > 0/);
  assert.doesNotMatch(look, /cells\.length/);
});
