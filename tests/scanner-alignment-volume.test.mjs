import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { poolsFromOnchain } from '../lib/proof/coingecko-onchain.mjs';
import { healthyEarlyRows, scannerRowsHtml } from '../lib/proof/pro-scanner.mjs';

const mint = 'HealthyMint11111111111111111111111111111111';
const pool = 'Pool111111111111111111111111111111111111111';
const open = { ok: true, mintAuthority: null, freezeAuthority: null, extensions: [] };
const now = Date.parse('2026-12-13T00:00:00Z') / 1000;

function early(extra) {
  return healthyEarlyRows([{
    mint, pool, symbol: 'EARLY', ageSeconds: 1800, liquidity: 8000, price: 0.2, ...extra,
  }], { [mint]: open })[0];
}

test('Healthy early rows keep 24h pool volume and ignore a 1h-only figure', () => {
  assert.equal(early({ volume24hUsd: 24000 }).volume, 24000);
  assert.equal(early({ volumeUsd: 18000 }).volume, 18000);
  assert.equal(early({ volume_usd: { h24: '9050.5', h1: '10' } }).volume, 9050.5);
  assert.equal(early({ volume: { h24: 1200, h1: 40 } }).volume, 1200);
  assert.equal(early({ volume: 6400 }).volume, 6400);
  assert.equal(early({ volume24hUsd: 0 }).volume, 0);
  assert.equal('volume' in early({ volumeH1: 500 }), false);
  assert.equal('volume' in early({}), false);

  const created = new Date((now - 3600) * 1000).toISOString();
  const parsed = poolsFromOnchain({
    data: [{
      id: 'solana_' + pool,
      attributes: {
        address: pool, pool_created_at: created, reserve_in_usd: '9000',
        volume_usd: { h1: '400', h24: '25100.25' },
      },
      relationships: { base_token: { data: { id: 'solana_' + mint } } },
    }],
    included: [{ id: 'solana_' + mint, attributes: { address: mint, symbol: 'EARLY', name: 'Early' } }],
  }, now);
  assert.equal(parsed[0].volume24hUsd, 25100.25);
  assert.equal(parsed[0].volumeH1, 400);
  const row = healthyEarlyRows(parsed, { [mint]: open })[0];
  assert.equal(row.volume, 25100.25);
  const html = scannerRowsHtml('early', [row]);
  assert.match(html, /\$25\.1K/);
  assert.doesNotMatch(html, /not listed/);
});

test('scanner headers and rows share one column track', () => {
  const css = readFileSync(new URL('../app/scanner/scanner.css', import.meta.url), 'utf8');
  assert.match(css, /\.scan-table__head, \.scan-rows a\.scan-rowline \{ display: grid; grid-template-columns: var\(--scan-cols\)/);
  assert.match(css, /padding: 0 var\(--scan-inset\)/);
  assert.doesNotMatch(css, /\.scan-rows a \{[^}]*display:\s*flex/);
  assert.doesNotMatch(css, /scan-vol \{ display: none/);
  assert.doesNotMatch(css, /\.scan-table__head \{ position: absolute/);
  const html = scannerRowsHtml('movers', [{
    mint, href: '/?mint=' + mint, symbol: 'UP', price: 1.2, changeH1: 3, liquidity: 9000, volume: 2400, level: 'Healthy', green: true,
  }]);
  const head = html.match(/scan-table__head[\s\S]*?<\/div>/)[0].match(/<span/g).length;
  const row = html.match(/scan-rowline[\s\S]*?<\/a>/)[0].match(/<span class="scan-/g).length;
  assert.equal(head, 6);
  assert.equal(row, 6);
});
