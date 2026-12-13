import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scannerUpsellHtml } from '../lib/proof/pro-scanner-view.mjs';

const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
const trend = readFileSync(new URL('../components/trending-example.tsx', import.meta.url), 'utf8');
const look = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../app/tokens.css', import.meta.url), 'utf8');

test('the home cockpit is full width with live mint chips and a trending bento', () => {
  assert.match(tokens, /--pot-container:\s*1320px/);
  assert.match(tokens, /--pot-bg:\s*#080B0A/);
  assert.match(home, /className="pot-demos"/);
  assert.match(home, /JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/);
  assert.match(home, /So11111111111111111111111111111111111111112/);
  assert.match(home, /EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/);
  assert.doesNotMatch(home, />JUP<\/button>|>USDC<\/button>|>SOL<\/button>/);
  assert.match(home, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.match(trend, /pot-bento/);
  assert.match(trend, /Check →/);
  assert.match(css, /\.pot-bento\{display:grid/);
});

test('the verdict is a compact kpi strip, svg bar, and two-column evidence', () => {
  assert.match(look, /className="pot-kpis"/);
  assert.match(look, /className="pot-id pot-id--bar"/);
  assert.match(look, /function ConcentrationSvg/);
  assert.match(look, /className="pot-svgbar"/);
  assert.match(look, /pot-safety pot-evidence/);
  assert.match(look, /<Gauge /);
  assert.match(look, /className="pot-checkmeter"/);
  assert.match(css, /\.pot-kpis\{display:grid/);
  assert.match(css, /grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(look, /https:\/\/www\.coingecko\.com\/en\/api/);
  assert.equal(look.includes("label: 'Unknown'"), false);
});

test('the signed-out scanner is a skeleton and a Pro card with no invented rows', () => {
  const html = scannerUpsellHtml();
  assert.match(html, /scan-skel/);
  assert.match(html, /scan-unlock/);
  assert.match(html, /<span>Token<\/span><span>Price<\/span><span>1h<\/span><span>Liquidity<\/span><span>Volume<\/span><span>Status<\/span>/);
  assert.match(html, /href="\/pricing"/);
  assert.match(html, /Top movers and early token checks are part of Pro\./);
  assert.doesNotMatch(html, /\$\d|Clean|Watch|JUP|unknown|N\/A/i);
});
