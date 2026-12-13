import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { parseTokenInfo, fetchTokenInfo, GECKOTERMINAL_CREDIT } from '../lib/proof/token-info.mjs';
import { mintFromQuery, searchCandidates, searchIsCacheable } from '../lib/proof/token-search.mjs';
import { coingeckoFigure, safetyCells, sourceDisagreements, tokenPageMetadata } from '../lib/proof/token-page.mjs';
import { classifyHolderOwner, circlesOverlap, holderConcentration, holderTransferLinks, packCircles, parseTopHolders } from '../lib/proof/holder-map.mjs';
import { lpIsChecked, mintShareLines, renderMintShareCard } from '../lib/proof/share-card.mjs';
import { plainReading, readingFacts } from '../lib/proof/scanner-summary.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const fixture = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const wallet = 'FcSCwPNo9jEi6T2hpJyS6Qyf7gnbCQBMRp9j4EQq4G58';
const pool = 'DTa2dU78o4giffvDbNBavcQcBto9a5roAwiY5d8USDuo';

test('token info parses recorded responses and drops the description', () => {
  const jup = fixture('token-info-jup.json');
  jup.data.attributes.description = 'DESCRIPTION_SENTINEL_do_not_render';
  const parsed = parseTokenInfo(jup);
  assert.equal(parsed.symbol, 'JUP');
  assert.equal(parsed.gtVerified, true);
  assert.equal(parsed.imageUrl.startsWith('https://coin-images.coingecko.com/'), true);
  assert.equal(parsed.holders.count > 0, true);
  assert.equal(JSON.stringify(parsed).includes('DESCRIPTION_SENTINEL_do_not_render'), false);
  assert.equal(parseTokenInfo({ data: { attributes: { address: 'nope' } } }), null);
  assert.equal(parseTokenInfo({ data: [] }), null);
  const santa = parseTokenInfo(fixture('token-info-santa.json'));
  assert.equal(santa.launchpad.completed, true);
  assert.equal(santa.imageUrl.startsWith('https://assets.geckoterminal.com/'), true);
  const pump = parseTokenInfo(fixture('token-info-pump.json'));
  assert.equal(pump.holders, null);
  assert.equal(pump.gtVerified, false);
  assert.equal(pump.socials.length, 0);
  const badHost = structuredClone(jup);
  badHost.data.attributes.image_url = 'https://evil.example/logo.png';
  badHost.data.attributes.description = 'DESCRIPTION_SENTINEL_do_not_render';
  assert.equal(parseTokenInfo(badHost).imageUrl, null);
});

test('a CoinGecko 429 or timeout leaves chain facts in place', async () => {
  const limited = await fetchTokenInfo(mint, { pro: 'not-a-real-key' }, async () => new Response('{}', { status: 429 }));
  assert.equal(limited.kind, 'unavailable');
  assert.equal(limited.reason, 'CoinGecko token info is unavailable.');
  const timedOut = await fetchTokenInfo(mint, {}, async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); });
  assert.equal(timedOut.kind, 'unavailable');
  const facts = [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }];
  assert.equal(plainReading(facts).headline, 'No major flags found in checked evidence');
  let calls = 0;
  const fallback = await fetchTokenInfo(mint, { pro: 'not-a-real-key' }, async () => {
    calls += 1;
    if (calls === 1) return new Response('{}', { status: 429 });
    return new Response(JSON.stringify(fixture('token-info-jup.json')), { status: 200 });
  }, Date.now, async () => {});
  assert.equal(fallback.tier, 'geckoterminal');
  assert.equal(fallback.attribution, GECKOTERMINAL_CREDIT);
  assert.equal(fallback.sourceUrl, 'https://www.geckoterminal.com');
  let reserved = 0;
  const capped = await fetchTokenInfo(mint, { pro: 'not-a-real-key' }, async () => {
    reserved += 1;
    return new Response(JSON.stringify(fixture('token-info-jup.json')), { status: 200 });
  }, Date.now, async () => { const error = new Error('capped'); error.status = 429; throw error; });
  assert.equal(reserved, 0);
  assert.equal(capped.kind, 'limited');
  assert.match(capped.reason, /analyst budget is used for today/);
  assert.equal(capped.tier, undefined);
});

test('authority and top-10 disagreements keep both sources', () => {
  const usdc = parseTokenInfo(fixture('token-info-usdc.json'));
  const facts = [{ title: 'No mint or freeze authority is set', href: 'https://solscan.io/account/' + usdc.address, source: 'Solana mint account', slot: 9 }];
  const rows = sourceDisagreements({ facts, info: { kind: 'info', ...usdc, holders: { top10: 80 } }, ourDeveloperPercent: null });
  assert.equal(rows.some(row => row.text.startsWith('Sources disagree on mint authority')), true);
  assert.match(rows.find(row => row.id === 'mint-authority').text, /Solana account: not set/);
  assert.match(rows.find(row => row.id === 'mint-authority').text, /CoinGecko: yes/);
  const top = sourceDisagreements({
    facts: [{ title: 'Top 10 token accounts hold 10.00% of mint supply', source: 'Solana token holders' }],
    info: { kind: 'info', holders: { top10: 64.63 }, mintAuthority: null, freezeAuthority: null, developerHolding: null },
  });
  assert.match(top[0].text, /Token accounts: 10.00%/);
  assert.match(top[0].text, /includes exchanges and treasury: 64.63%/);
});

test('BONK search returns more than one candidate and does not choose one', () => {
  const result = searchCandidates(fixture('bonk-search.json'), 'BONK');
  assert.equal(result.candidates.length > 1, true);
  assert.equal(result.sharedTicker, true);
  assert.equal(result.picked, undefined);
  assert.equal(mintFromQuery('https://solscan.io/token/' + mint), mint);
  assert.equal(mintFromQuery('https://pump.fun/coin/' + mint), mint);
  assert.equal(mintFromQuery('BONK'), null);
  assert.equal(searchIsCacheable({ kind: 'matches', candidates: result.candidates }), true);
  assert.equal(searchIsCacheable({ kind: 'matches', candidates: [] }), false);
  assert.equal(searchIsCacheable({ kind: 'unavailable' }), false);
});

test('holder labels stay verified and bubbles fit', () => {
  const recorded = fixture('holder-accounts.json');
  assert.deepEqual(classifyHolderOwner({ read: true, accountOwner: recorded.wallet.accountOwner, label: null }), { type: 'wallet', label: 'Wallet' });
  assert.equal(classifyHolderOwner({ read: true, accountOwner: null, label: null }).type, 'unverified');
  assert.equal(classifyHolderOwner({ read: true, accountOwner: recorded.wallet.accountOwner, label: null, address: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1' }).type, 'vault');
  assert.equal(classifyHolderOwner({ read: true, accountOwner: recorded.wallet.accountOwner, label: null, address: wallet, vaults: new Set([wallet]) }).type, 'vault');
  assert.equal(classifyHolderOwner({ read: true, accountOwner: recorded.vault.accountOwner, label: 'Binance' }).type, 'vault');
  assert.match(classifyHolderOwner({ read: true, accountOwner: recorded.wallet.accountOwner, label: 'Binance 8' }).label, /labelled by CoinGecko$/);
  const rows = [
    { address: wallet, owner: wallet, percent: 40, type: 'wallet', display: 'Wallet' },
    { address: pool, owner: pool, percent: 25, type: 'vault', display: 'PumpSwap' },
    { address: mint, owner: mint, percent: 10, type: 'exchange', display: 'Binance, labelled by CoinGecko' },
  ];
  assert.deepEqual(holderConcentration(rows), { rawTop10: 75, excludedTop10: 50 });
  assert.equal(packCircles(rows).placed.find(row => row.type === 'vault').letter, 'P');
  const sized = packCircles([{ ...rows[0], percent: 16 }, { ...rows[1], percent: 4 }]);
  assert.equal(sized.placed[0].r > sized.placed[1].r, true);
  const tiny = packCircles([{ ...rows[0], percent: 0.05 }, { ...rows[1], percent: 4 }]);
  assert.equal(tiny.placed.find(row => row.percent === 0.05).r < tiny.placed.find(row => row.percent === 4).r, true);
  const authority = classifyHolderOwner({ read: true, accountOwner: recorded.wallet.accountOwner, address: 'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL' });
  assert.equal(holderConcentration([{ percent: 30, type: authority.type }, { percent: 10, type: 'wallet' }]).excludedTop10, 10);
  for (const count of [5, 20, 40]) {
    const sample = Array.from({ length: count }, (_, index) => ({ address: wallet, owner: wallet, percent: 1, type: 'wallet' }));
    const layout = packCircles(sample);
    assert.equal(circlesOverlap(layout.placed), false, String(count));
    assert.equal(layout.placed.every(row => row.letter !== 'V'), true);
    assert.equal(layout.placed.every(row => row.cx - row.r >= -0.01 && row.cx + row.r <= layout.width + 0.01 && row.cy + row.r <= layout.height + 0.01), true);
    assert.equal(sample.reduce((sum, row) => sum + row.percent, 0) <= 100.01, true);
  }
  const parsed = parseTopHolders({ data: { attributes: { holders: rows.map((row, index) => ({ rank: index + 1, address: row.address, percentage: String(row.percent), label: index === 2 ? 'Binance 8' : null })) } } });
  assert.equal(parsed.length, 3);
  const links = holderTransferLinks([{ from: wallet, to: pool, signature: '1'.repeat(64) }, { from: wallet, to: mint, signature: '2'.repeat(64) }], [wallet, pool]);
  assert.equal(links.links.length, 1);
  assert.equal(links.checked, 2);
  assert.match(links.links[0].href, /^https:\/\/solscan\.io\/tx\//);
  assert.equal(links.links[0].label, 'observed transfer');
});

test('share card is a png and the token page title uses a cached symbol', () => {
  const png = renderMintShareCard({ unavailable: true });
  assert.equal(png.length > 5000, true);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const titled = tokenPageMetadata(mint, 'JUP');
  assert.match(titled.title, /JUP/);
  assert.match(titled.openGraph.images[0].url, /\/api\/share-card\?mint=/);
  const generic = tokenPageMetadata('', '');
  assert.equal(generic.openGraph.images, undefined);
  assert.match(generic.title, /Solana token check/);
});

function compileView(file) {
  const source = readFileSync(file, 'utf8')
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`);
}

test('show the API labels every CoinGecko figure and the description never renders', async () => {
  const pot = compileView(new URL('../components/ui/pot.tsx', import.meta.url));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const compiled = compileView(new URL('../components/token-first-look.tsx', import.meta.url))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`);
  const View = (await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))).default;
  const figure = coingeckoFigure('Holder count', '825272', '/onchain/networks/solana/tokens/' + mint + '/info', '2026-12-03T04:42:41Z', 12);
  const cells = safetyCells({
    facts: [{ title: 'No mint or freeze authority is set', source: 'Solana mint account', href: 'https://solscan.io/account/' + mint, slot: 11 }],
    checked: true, recent: false, holderCount: 825272, holderApi: figure.api,
    lp: { status: 'burned', reason: 'LP mint supply is zero.', href: 'https://solscan.io/account/' + pool, slot: 11 },
  });
  assert.equal(cells.length, 6);
  const html = renderToStaticMarkup(createElement(View, {
    name: 'Jupiter', symbol: 'JUP', imageUrl: 'https://coin-images.coingecko.com/coins/images/34188/large/jup.png', initials: 'JU',
    figures: [figure], headline: 'No major flags found in checked evidence', verdictTone: 'safe', verdictLabel: 'Clean',
    reasons: [
      { title: 'No mint or freeze authority is set', href: 'https://solscan.io/account/' + mint },
      { title: 'Top 10 token accounts hold 10.00% of mint supply', href: 'https://solscan.io/token/' + mint + '#holders' },
      { title: 'LP mint supply is zero.', href: 'https://solscan.io/account/' + pool },
    ],
    advice: 'This is not investment advice.', cells, apiOn: true, onToggle: () => {}, disagreements: [],
    gt: { score: 89.6, details: { pool: 85.7, transaction: 100, creation: 100, info: 100, holders: 87.5 }, api: figure.api, attribution: 'Data by GeckoTerminal', sourceUrl: 'https://www.geckoterminal.com' },
  }));
  assert.equal(html.includes('DESCRIPTION_SENTINEL_do_not_render'), false);
  assert.equal(html.includes('N/A') || html.includes('unknown') || html.includes('undefined'), false);
  const blocks = html.split('data-cg-figure').slice(1);
  assert.equal(blocks.length > 0, true);
  for (const block of blocks) assert.match(block, /data-api-label/);
  assert.match(html, /\/onchain\/networks\/solana\/tokens\//);
  assert.match(html, /https:\/\/www\.geckoterminal\.com/);
  assert.match(html, /Data by GeckoTerminal/);
});

test('a withdrawable LP is a concern on the page reading and the share card', () => {
  const href = 'https://solscan.io/account/' + wallet;
  const facts = [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }];
  const lp = { status: 'withdrawable', reason: 'LP is held by wallet ' + wallet + '.', href };
  const pageFacts = readingFacts({ facts, lp });
  const reading = plainReading(pageFacts);
  assert.equal(reading.headline, 'Some concerns');
  assert.equal(pageFacts.some(fact => fact.alert && fact.status === 'withdrawable'), true);
  const lines = mintShareLines({ facts, lp });
  assert.match(lines.join('\n'), /SOME CONCERNS/);
  assert.match(lines.join('\n'), /LP IS HELD BY WALLET/);
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href };
  assert.equal(lpIsChecked(nft), false);
  assert.match(mintShareLines({ facts, lp: nft }).join('\n'), /LP NOT CHECKED/);
});

test('readme names the required sections and the example env stays a placeholder', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const heading of ['How CoinGecko API is used', 'How Solana is used', "What's new", 'Run locally']) {
    assert.equal(readme.split('\n## ' + heading).length - 1, 1, heading);
  }
  assert.equal(readme.includes('Claim:'), false);
  assert.equal(readme.split('`#21`').length - 1, 1);
  assert.match(readme, /Claim vs chain, and post timing vs sampled opening buys \(`#21`\)/);
  assert.match(readme, /Since Dec 1, 2026/);
  assert.equal(/per-reason proof links/i.test(readme), true);
  assert.equal(readme.includes('Roadmap: per-reason proof links'), false);
  const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.equal(example.includes('scans are free'), false);
  assert.equal(readme.includes('scans are free'), false);
  for (const line of example.split('\n')) {
    const value = line.includes('=') && !line.trim().startsWith('#') ? line.slice(line.indexOf('=') + 1).trim() : '';
    assert.equal(value.length <= 40, true, line);
  }
});

test('four fixture readings finish well under three seconds', () => {
  const samples = ['USDC', 'JUP', 'BONK', 'WIF'].map(() => ({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint }],
    options: { launchedAt: '2020-01-01T00:00:00.000Z', now: Date.parse('2026-12-03T00:00:00Z') },
  }));
  const times = samples.map(sample => {
    const start = performance.now();
    plainReading(sample.facts, sample.options);
    safetyCells({ facts: sample.facts, checked: true, recent: false });
    return performance.now() - start;
  });
  times.sort((a, b) => a - b);
  const median = (times[1] + times[2]) / 2;
  assert.equal(median < 3000, true);
});
