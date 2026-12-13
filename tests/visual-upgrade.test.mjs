import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scannerRowsHtml, scannerUpsellHtml } from '../lib/proof/pro-scanner-view.mjs';

const look = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
const trend = readFileSync(new URL('../components/trending-example.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');

test('the verdict carries a check meter and a top-10 concentration bar', () => {
  assert.match(look, /className="pot-checkmeter"/);
  assert.match(look, /className="pot-concentration"/);
  assert.match(look, /watch 20 · concern 50/);
  assert.match(look, /<Gauge /);
  assert.match(css, /\.pot-checkmeter__bar/);
  assert.match(css, /\.pot-concentration__track/);
  assert.match(css, /\.pot-stat > small\.pot-cell__note\{display:block;margin-top:4px\}/);
  assert.match(home, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.equal(look.includes("label: 'Unknown'"), false);
  assert.match(look, /https:\/\/www\.coingecko\.com\/en\/api/);
  assert.match(look, /https:\/\/www\.geckoterminal\.com/);
});

test('trending rows keep a check affordance and signed change pills', () => {
  assert.match(trend, /pot-trend__go/);
  assert.match(trend, /pot-delta pot-down/);
  assert.match(trend, /pot-delta pot-up/);
  assert.match(trend, /href=\{'\/t\/' \+ pick\.mint\}/);
  assert.match(css, /\.pot-trend__go/);
});

const HEAD = '<span>Token</span><span>Price</span><span>1h</span><span>Liquidity</span><span>Volume</span><span>Status</span>';
const hasHead = html => html.includes(HEAD);

test('unchecked mover rows never invent Clean or Watch', () => {
  for (const changeH1 of [12, -4, 0]) {
    const html = scannerRowsHtml('movers', [{
      mint: 'MintA', href: '/?mint=MintA', symbol: 'UP', price: 1, changeH1, liquidity: 40_000, volume: 4_000,
    }]);
    assert.match(html, /class="scan-pill scan-pill--check">Check</);
    assert.doesNotMatch(html, />Clean<|>Watch<|>Concern</);
    assert.doesNotMatch(html, /scan-pill--up|scan-pill--down|scan-pill--watch/);
  }
});

test('early status pills follow the verdict, not the 1h change', () => {
  const cleanDown = scannerRowsHtml('early', [{
    mint: 'MintC', href: '/?mint=MintC', symbol: 'CLN', changeH1: -8, level: 'Healthy', green: true,
  }]);
  assert.match(cleanDown, /scan-pill--up">Healthy/);
  assert.doesNotMatch(cleanDown, /scan-pill--down|scan-pill--watch/);

  const watchUp = scannerRowsHtml('early', [{
    mint: 'MintD', href: '/?mint=MintD', symbol: 'WCH', changeH1: 15, level: 'Watch', green: false,
  }]);
  assert.match(watchUp, /scan-pill--watch">Watch/);
  assert.doesNotMatch(watchUp, /scan-pill--up/);

  const concernUp = scannerRowsHtml('early', [{
    mint: 'MintE', href: '/?mint=MintE', symbol: 'RSK', changeH1: 9, level: 'Concern', green: false,
  }]);
  assert.match(concernUp, /scan-pill--down">Concern/);
  assert.doesNotMatch(concernUp, /scan-pill--up|scan-pill--watch/);
});

test('every scanner header lines up Token through Status, including Volume', () => {
  assert.equal(hasHead(scannerUpsellHtml()), true);
  assert.equal(hasHead(scannerRowsHtml('movers', [])), true);
  assert.equal(hasHead(scannerRowsHtml('early', [])), true);
});

test('the scanner is a terminal table without inventing rows', () => {
  const html = scannerRowsHtml('movers', [{
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    href: '/?mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    symbol: 'JUP', price: 0.2, changeH1: 3.2, liquidity: 2_900_000, volume: 120_000,
  }]);
  assert.match(html, /scan-table/);
  assert.match(html, /scan-avatar/);
  assert.match(html, /scan-pill/);
  assert.match(html, /JUP/);
  assert.match(scannerUpsellHtml(), /href="\/pricing"/);
  assert.match(scannerUpsellHtml(), /scan-table__head/);
  assert.doesNotMatch(scannerUpsellHtml(), /\$\d/);
});
