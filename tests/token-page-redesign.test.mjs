import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { candleChart } from '../lib/proof/feed-chart.mjs';
import { holderRingGeometry } from '../lib/proof/holder-donut.mjs';
import { mentionInfluence, rankMintPosts } from '../lib/proof/mint-x-mentions.mjs';
import { classifySocialUrl, mintHeader, socialsFromDexLinks, socialsFromMetadata } from '../lib/proof/mint-header.mjs';
import { safetyCells } from '../lib/proof/token-page.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const now = Date.parse('2026-12-13T03:19:00.000Z');

test('spotlight rank weights followers and prefers the last day', () => {
  assert.equal(mentionInfluence(100), 1);
  assert.equal(mentionInfluence(10_000), 1.5);
  assert.equal(mentionInfluence(100_000), 2);
  assert.equal(mentionInfluence(1_000_000), 3);
  const posts = [
    { id: '1', createdAt: '2026-12-13T02:00:00.000Z', metrics: { likes: 10, reposts: 0 }, author: { followers: 100 } },
    { id: '2', createdAt: '2026-12-13T01:00:00.000Z', metrics: { likes: 4, reposts: 0 }, author: { followers: 1_000_000 } },
    { id: '3', createdAt: '2026-12-01T01:00:00.000Z', metrics: { likes: 500, reposts: 500 }, author: { followers: 9_000_000 } },
  ];
  const ranked = rankMintPosts(posts, now);
  assert.deepEqual(ranked.map(row => row.id), ['2', '1']);
  const tie = rankMintPosts([
    { id: 'a', createdAt: '2026-12-13T01:00:00.000Z', metrics: { likes: 2, reposts: 0 }, author: { followers: 10 } },
    { id: 'b', createdAt: '2026-12-13T02:00:00.000Z', metrics: { likes: 2, reposts: 0 }, author: { followers: 10 } },
  ], now);
  assert.equal(tie[0].id, 'b');
  assert.deepEqual(rankMintPosts([], now), []);
});

test('the compact chart keeps a short plot and a volume strip under 24px', () => {
  const candles = Array.from({ length: 8 }, (_, index) => ({
    time: 1_700_000_000 + index * 3600, open: 1 + index * 0.1, high: 1.4 + index * 0.1, low: 0.8 + index * 0.05, close: 1.2 + index * 0.1, volume: 1000 + index,
  }));
  const chart = candleChart(candles, 640, 160);
  assert.equal(chart.height, 160);
  assert.ok(Math.max(...chart.candles.map(row => row.volH)) <= 22);
  assert.ok(chart.candles.every(row => row.yHigh <= row.yLow));
  const view = readFileSync(new URL('../components/market-depth.tsx', import.meta.url), 'utf8');
  assert.match(view, /export function DepthChart/);
  assert.match(view, /export function DepthPools/);
  assert.match(view, /export function DepthTrades/);
  assert.match(view, /export function useMarketDepth/);
  assert.match(view, /h: 160/);
  assert.match(view, /strokeWidth="1"/);
  assert.match(view, /slice\(0, 5\)/);
  assert.match(view, /Show more/);
});

test('safety checks drop the duplicate holder count and the page orders verdict before the spotlight', () => {
  const cells = safetyCells({ facts: [], checked: true, recent: false, holderCount: 1280, holderApi: 'holders' });
  assert.equal(cells.some(cell => cell.id === 'holders'), false);
  const page = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
  const verdict = page.indexOf('pot-fold__verdict');
  const risk = page.indexOf('pot-fold__risk');
  const spot = page.indexOf('pot-fold__spot');
  const chart = page.indexOf('pot-fold__chart');
  assert.ok(verdict > 0 && verdict < risk && risk < spot && spot < chart);
  assert.doesNotMatch(page, /<summary>Checks<\/summary>/);
  assert.match(page, /toneLabel\(item\)/);
  assert.match(readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8'), /XSpotlight/);
  assert.match(page, /pot-lower/);
  assert.match(readFileSync(new URL('../components/mint-x-mentions.tsx', import.meta.url), 'utf8'), /No exact-mint posts yet/);
  assert.match(readFileSync(new URL('../components/mint-x-mentions.tsx', import.meta.url), 'utf8'), /Search X for this mint/);
  assert.match(readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8'), /pot-fold__left\{grid-column:1;grid-row:1 \/ span 2/);
  assert.match(readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8'), /repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(page, /Creator-declared socials/);
  assert.match(page, /POWERED_BY_COINGECKO/);
  assert.match(readFileSync(new URL('../lib/proof/token-info.mjs', import.meta.url), 'utf8'), /Powered by CoinGecko API/);
  assert.match(readFileSync(new URL('../lib/proof/token-info.mjs', import.meta.url), 'utf8'), /Data via CoinGecko API \(GeckoTerminal\)/);
  assert.match(readFileSync(new URL('../components/market-depth.tsx', import.meta.url), 'utf8'), /POWERED_BY_COINGECKO/);
  assert.match(readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8'), /DATA_VIA_COINGECKO_GT/);
  assert.match(page, /Solscan/);
  assert.doesNotMatch(page, /pot-chip__note/);
});

test('holder share is a donut and a bar, and the holder-map heading is gone', () => {
  const view = readFileSync(new URL('../components/holder-map.tsx', import.meta.url), 'utf8');
  assert.match(view, /pot-holdviz__donut/);
  assert.match(view, /pot-holdviz__bar/);
  assert.match(view, /Top 1/);
  assert.match(view, /Everyone else/);
  assert.match(view, /Top holders/);
  assert.match(view, /strokeDasharray/);
  assert.match(view, /holderRingGeometry/);
  assert.match(view, /data-large-arc/);
  assert.match(view, /pot-holdlegend__sep/);
  assert.doesNotMatch(view, /holderPlot/);
  const page = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /Holder map/);
  assert.match(page, /DepthChart/);
  assert.match(page, /useMarketDepth\(featured \? checkedMint : null\)/);
  assert.match(page, /GtScoreCard/);
  const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width:639px\)\{[\s\S]*\.pot-id--bar\{display:flex;flex-direction:column/);
  assert.match(css, /\.pot-id--bar \.pot-api-toggle\{flex-shrink:0\}/);
  assert.match(css, /\.pot-id--bar \.pot-credits\{display:flex;flex-direction:column/);
  assert.match(css, /\.pot-kpis \.pot-delta--kpi[\s\S]*white-space:nowrap/);
  const table = readFileSync(new URL('../components/mint-quick-check.module.css', import.meta.url), 'utf8');
  assert.match(table, /\.holderTable\{width:100%;border-collapse:separate;border-spacing:0/);
  assert.match(table, /padding:6px 10px/);
});

test('a holder slice above 50 percent keeps the large arc on the ring', () => {
  const rings = holderRingGeometry([
    { value: 18.4 },
    { value: 12.2 },
    { value: 10.6 },
    { value: 58.8 },
  ]);
  const big = rings[3];
  assert.equal(big.largeArcFlag, 1);
  assert.ok(big.sweep > Math.PI);
  assert.ok(rings.slice(0, 3).every(ring => ring.largeArcFlag === 0 && ring.sweep <= Math.PI));
  const sum = rings.reduce((total, ring) => total + ring.length, 0);
  assert.ok(Math.abs(sum - big.circumference) < 1e-6);
  assert.ok(rings.every(ring => Math.abs(ring.dasharray[0] + ring.dasharray[1] - ring.circumference) < 1e-6));
  assert.ok(rings.every(ring => ring.dasharray[0] <= ring.circumference + 1e-6));
  const mid = big.startAngle + big.sweep / 2;
  const x = big.center + big.radius * Math.cos(mid);
  const y = big.center + big.radius * Math.sin(mid);
  assert.ok(Math.abs(Math.hypot(x - big.center, y - big.center) - big.radius) < 1e-6);
  const half = holderRingGeometry([{ value: 50 }, { value: 50 }]);
  assert.deepEqual(half.map(ring => ring.largeArcFlag), [0, 0]);
});

test('unverified socials stay creator-declared and http links stay out', () => {
  const header = mintHeader({
    mint,
    now,
    checkedAt: '2026-12-13T03:19:00.000Z',
    chain: { program: 'spl', decimals: 6, supply: '1', mintAuthority: null, freezeAuthority: null, metadata: { website: 'https://token.example', twitter: 'mintnews', checkedAt: '2026-12-13T03:19:00.000Z' } },
    info: { kind: 'info', name: 'Fixture', gtVerified: false, website: 'http://insecure.example' },
    dexLinks: [{ label: 'Discord', url: 'https://discord.gg/fixture' }, { label: 'Telegram', url: 'https://t.me/fixturechat' }],
  });
  assert.equal(header.links.some(link => String(link.href).includes('insecure')), false);
  assert.equal(header.links.find(link => link.kind === 'x').declared, true);
  assert.equal(header.links.find(link => link.kind === 'website').href, 'https://token.example/');
  assert.equal(header.links.find(link => link.kind === 'telegram').href, 'https://t.me/fixturechat');
  assert.equal(header.links.find(link => link.kind === 'discord').href, 'https://discord.gg/fixture');
  assert.ok(header.links.filter(link => link.declared).every(link => link.checkedAt === '2026-12-13T03:19:00.000Z'));
  const fetched = mintHeader({
    mint,
    now,
    checkedAt: '2026-12-13T03:19:00.000Z',
    chain: { program: 'spl', decimals: 6, supply: '1', mintAuthority: null, freezeAuthority: null, metadata: { twitter: 'mintnews', checkedAt: '2026-12-13T01:00:00.000Z' } },
    info: { kind: 'info', name: 'Fixture', gtVerified: false, fetchedAt: '2026-12-13T04:05:00.000Z', socials: [{ label: 'X', url: 'https://x.com/mintnews' }] },
  });
  assert.equal(fetched.links.find(link => link.kind === 'x').checkedAt, '2026-12-13T04:05:00.000Z');
  assert.equal(JSON.stringify(header.facts).includes('discord.gg'), false);
  assert.equal(classifySocialUrl('http://example.com'), null);
  assert.equal(socialsFromMetadata({ uri: 'https://example.com/meta.json' }).length, 0);
  assert.equal(socialsFromDexLinks([{ url: 'https://evil.example/join' }])[0].kind, 'website');
  const chips = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
  assert.match(chips, /Creator-declared socials/);
  assert.match(chips, /Share receipt/);
});
