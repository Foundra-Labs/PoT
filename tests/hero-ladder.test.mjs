import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { classifyFungibleHolders } from '../lib/proof/mint-market-snapshot.mjs';
import { claimStatus, designTone, heroFigure, presentHero, toneLabel } from '../lib/proof/readout.mjs';
import { plainReading, readingFacts } from '../lib/proof/scanner-summary.mjs';
import { alignVerdict, safetyCells, uncheckedChecks } from '../lib/proof/token-page.mjs';
import { attentionCount, attentionHeadline, couldNotRead, failedSources, partialRead, walletHeroTone } from '../lib/proof/wallet-sections.mjs';
import { lpBucketLabels } from '../lib/proof/mint-market-snapshot.mjs';

const href = 'https://solscan.io/tx/5'.padEnd(60, '1');
const early = count => count + ' wallets other than the creation fee payer bought in the creation slot or the next 3 slots';

test('heroFigure follows the concern, watch, unchecked, and clean ladder', () => {
  const lp = heroFigure([{ title: '62% of the LP can be withdrawn by one wallet', status: 'withdrawable', href }]);
  assert.equal(lp.value, '62');
  assert.equal(lp.unit, '%');
  assert.equal(lp.tone, 'risk');
  assert.equal(lp.tone, designTone({ title: '62% of the LP can be withdrawn by one wallet', status: 'withdrawable' }));
  assert.equal(lp.title, 'LP shares held in wallets');

  const buyers = heroFigure([{ title: early(4), alert: true, href }]);
  assert.equal(buyers.value, '4');
  assert.equal(buyers.unit, 'wallets');
  assert.equal(buyers.tone, 'risk');
  assert.match(buyers.sentence, /creation fee payer/);
  assert.match(buyers.sentence, /receipt/);

  const live = heroFigure([{ title: 'Mint authority is active', alert: true, href }]);
  assert.equal(live.value, 'Live');
  assert.equal(live.unit, null);
  assert.equal(live.tone, 'risk');

  const top = heroFigure([{ title: 'Top 10 token accounts hold 41.20% of mint supply', alert: true, href }]);
  assert.equal(top.value, '41.20');
  assert.equal(top.unit, '%');
  assert.equal(top.tone, 'risk');

  const ranked = heroFigure([
    { title: 'Top 10 token accounts hold 41% of mint supply', alert: true, href },
    { title: 'Mint authority is active', alert: true, href },
    { title: early(4), alert: true, href },
    { title: '62% of the LP can be withdrawn by one wallet', status: 'withdrawable', href },
  ]);
  assert.equal(ranked.value, '62');
  assert.equal(ranked.tone, 'risk');

  const watch = heroFigure([{ title: early(2), level: 'watch', href }]);
  assert.equal(watch.value, '2');
  assert.equal(watch.unit, 'wallets');
  assert.equal(watch.tone, 'watch');
  assert.equal(watch.tone, designTone({ title: early(2), level: 'watch' }));

  const watchedMint = heroFigure([{ title: 'Mint authority is active, which is expected for USDC', alert: true, expected: true, href }]);
  assert.equal(watchedMint.value, 'Live');
  assert.equal(watchedMint.tone, 'watch');

  const idle = heroFigure([], 'Not enough evidence', { notChecked: 3 });
  assert.equal(idle.value, '3');
  assert.equal(idle.unit, 'checks not read');
  assert.equal(idle.tone, 'idle');
  assert.equal(idle.title, 'Not enough evidence');
  assert.equal(idle.sentence, 'Not enough evidence to call it safe. Open any grey card to see why.');

  const blank = heroFigure([], 'Not enough evidence');
  assert.equal(blank.value, null);
  assert.equal(blank.sentence, null);
  assert.equal(blank.tone, 'idle');

  const clean = heroFigure([{ title: 'No mint or freeze authority is set', alert: false, href }], 'No major flags found in checked evidence');
  assert.equal(clean.value, null);
  assert.equal(clean.sentence, 'Nothing concerning in what we checked');
  assert.equal(clean.tone, 'safe');

  const quietTop = heroFigure([{ title: 'Top 10 token accounts hold 64.63% of mint supply', alert: false, href }], 'No major flags found in checked evidence');
  assert.equal(quietTop.value, null);
  assert.equal(quietTop.tone, 'safe');
});

test('an unchecked count does not replace a concern or a watch, and a RugCheck-only reading stays off green', () => {
  const concern = heroFigure([{ title: 'Mint authority is active', alert: true, href }]);
  const kept = presentHero(concern, 'Some concerns', 4);
  assert.equal(kept.value, 'Live');
  assert.equal(kept.tone, 'risk');
  const safe = heroFigure([{ title: 'No mint or freeze authority is set', href }], 'No major flags found in checked evidence');
  const counted = presentHero(safe, 'No major flags found in checked evidence', 2);
  assert.equal(counted.value, '2');
  assert.equal(counted.tone, 'idle');
  const downgraded = presentHero(safe, 'Not enough evidence · LP not checked', 1);
  assert.equal(downgraded.value, '1');
  assert.equal(downgraded.unit, 'check not read');
  assert.equal(heroFigure([{ title: early(1), alert: true, href }]).unit, 'wallet');
  const onlyRug = plainReading([{ title: 'RugCheck reported a flag', alert: true, href: 'https://rugcheck.xyz/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' }]);
  assert.notEqual(onlyRug.heroFigure.tone, 'safe');
  assert.notEqual(onlyRug.heroFigure.sentence, 'Nothing concerning in what we checked');
});

test('unchecked checks skip the launch-window omission and an unread NFT LP', () => {
  const facts = [
    { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
  ];
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href };
  const cells = safetyCells({ facts, lp: nft, checked: true, recent: false, holderCount: 12 });
  assert.equal(cells.some(cell => cell.id === 'largest'), false);
  assert.equal(uncheckedChecks(cells, nft), 0);
  assert.equal(cells.find(cell => cell.id === 'lp').counted, false);
  assert.equal(cells.find(cell => cell.id === 'lp').value, 'Concentrated-liquidity pool (NFT positions)');
  assert.equal(toneLabel(cells.find(cell => cell.id === 'lp')), 'Info');
  assert.equal(cells.some(cell => cell.gap === 'omission'), false);
  const down = { unavailable: 'source unavailable', href };
  const failedCells = safetyCells({ facts, lp: down, checked: true, recent: false, holderCount: 12 });
  assert.ok(uncheckedChecks(failedCells, down) >= 1);
  const burned = { status: 'burned', reason: 'LP mint supply is zero.', href, slot: 4 };
  const clean = safetyCells({ facts, lp: burned, checked: true, recent: false, holderCount: 12 });
  assert.equal(clean.some(cell => cell.gap === 'omission'), false);
  assert.equal(clean.some(cell => cell.id === 'creator' || cell.id === 'early'), false);
  assert.equal(uncheckedChecks(clean, burned), 0);
});

test('LP headlines distinguish one wallet from a group even when shares round to the same label', () => {
  for (const [walletCount, share, value, title] of [
    [1, '29.03%', '29.03', 'LP shares held by one wallet'],
    [1, '50%', '50', 'LP shares held by one wallet'],
    [1, '50.01%', '50.01', 'One wallet holds most of the LP shares'],
    [1, 'less than 0.01%', '<0.01', 'LP shares held by one wallet'],
    [1, 'more than 99.99%', '>99.99', 'One wallet holds most of the LP shares'],
    [3, '80%', '80', 'LP shares held in wallets'],
  ]) {
    const reason = (walletCount === 1 ? 'One wallet holds ' : '3 wallets hold ') + share + ' of this pool’s LP shares.';
    const wallets = share.replace(/%$/, '');
    const lp = { status: 'withdrawable', reason, href, ladder: { walletCount, wallets, largest: wallets } };
    const reading = plainReading(readingFacts({ lp }));
    assert.equal(reading.reasons[0].title, reason);
    assert.deepEqual(reading.heroFigure, { value, unit: '%', title, sentence: reason, tone: 'risk' });
  }
  const legacy = { status: 'withdrawable', reason: 'Held in wallets.', href, ladder: { wallets: '81', largest: '81' } };
  const reading = plainReading(readingFacts({ lp: legacy }));
  assert.equal(reading.heroFigure.title, legacy.reason);
  assert.equal(reading.heroFigure.value, null);
  const stale = { ...legacy, reason: '100% of the LP can be withdrawn by one wallet.' };
  assert.equal(plainReading(readingFacts({ lp: stale })).heroFigure.value, null);
  assert.deepEqual(readingFacts({ lp: { ...legacy, unavailable: 'source unavailable' } }), []);
});

test('a mixed pool does not settle a blanket LP burn claim', () => {
  for (const status of ['locked', 'withdrawable']) {
    for (const burned of ['70.97', 'less than 0.01%', 'more than 99.99%']) {
      assert.equal(claimStatus('lp-burned', { lp: { status, ladder: { burned } } }), 'unchecked');
    }
    assert.equal(claimStatus('lp-burned', { lp: { status, ladder: { burned: '0' } } }), 'mismatch');
  }
});

test('a verified LP read carries burned, locked, and wallet shares', () => {
  const system = '11111111111111111111111111111111';
  const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const owner = 'Fyod7DTnRkNALxUDJAdMpKDxHs2CU32bRqv2GRNnRUWE';
  const held = classifyFungibleHolders(mint, 5n, [{ owner, amount: 5n, address: mint, accountOwner: system }], 9, { base: 4n, quote: 4n, lpReserve: 5n, withdrawalsEnabled: true });
  assert.equal(held.status, 'withdrawable');
  assert.equal(held.ladder.burned, '0');
  assert.equal(held.ladder.locked, '0');
  assert.equal(held.ladder.wallets, '100');
  assert.equal(held.ladder.largest, '100');
  assert.equal(held.bars.length, 1);
  assert.equal(held.bars[0].pct, 100);
  assert.equal(held.bars[0].emphasis, true);
  const rows = readingFacts({ lp: held });
  assert.match(rows[0].title, /^One wallet holds 100%/);
  assert.equal(plainReading(rows).heroFigure.value, '100');
  assert.equal(plainReading(rows).heroFigure.tone, 'risk');
});

test('a wallet briefing collapses several failed sources into one card and keeps a partial failure retryable', () => {
  const down = {
    priceStatus: 'unavailable', listingStatus: 'unavailable', mintStatus: 'unavailable', airdropStatus: 'unavailable',
    coverage: [{ programId: 'token', status: 'unavailable' }],
    checked: 0, total: 4,
  };
  const unread = couldNotRead(down);
  assert.equal(failedSources(down).length >= 5, true);
  assert.equal(unread.title, "We couldn't read this wallet right now");
  assert.match(unread.reason, /source unavailable/);
  assert.equal(partialRead(down), null);
  const partial = { priceStatus: 'unavailable', listingStatus: 'ok', mintStatus: 'ok', airdropStatus: 'ok', coverage: [{ status: 'ok' }], authorityStatus: 'ok' };
  assert.equal(couldNotRead(partial), null);
  assert.match(partialRead(partial).reason, /prices: source unavailable/);
  assert.equal(failedSources(partial).length, 1);
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(view, /Connect wallet/);
  assert.match(view, /data-briefing="loading"/);
  assert.match(view, /Reading tokens · Reading approvals · Reading owner changes/);
  assert.match(view, /'signed-out'/);
  assert.match(view, /data-briefing="unread"/);
  assert.equal(view.split('>Retry<').length - 1, 2);
  assert.doesNotMatch(view, /scans are free|N\/A/);
  assert.match(view, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  const grid = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
  assert.match(grid, /pot-safety/);
  assert.match(grid, /pot-hero__figure/);
  assert.match(grid, /className="pot-gauge"|<Gauge /);
  assert.match(grid, /pot-ladder/);
  assert.match(grid, /item\.id !== 'largest'/);
});

test('a window omission leaves the pill and the hero clean, and a failed read downgrades both', () => {
  const facts = [
    { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
  ];
  const burned = { status: 'burned', reason: 'LP mint supply is zero.', href, slot: 4 };
  const omitted = safetyCells({ facts, lp: burned, checked: true, recent: true, holderCount: 12, symbol: 'JUP' });
  assert.equal(omitted.some(cell => cell.id === 'creator' || cell.id === 'early'), false);
  const fromInfo = safetyCells({
    facts, lp: burned, checked: true, recent: false, holderCount: 12, symbol: 'JUP',
    holding: { amountText: '4.2%', href, slot: 0 },
  });
  assert.match(fromInfo.find(cell => cell.id === 'creator').value, /4\.2%/);
  const quiet = alignVerdict('No major flags found in checked evidence', omitted, burned);
  const quietHero = presentHero({ value: null, unit: null, title: 'Nothing concerning in what we checked', sentence: 'Nothing concerning in what we checked', tone: 'safe' }, quiet.headline, quiet.failedCount);
  assert.equal(quiet.failedCount, 0);
  assert.equal(quiet.pill.tone, 'safe');
  assert.equal(quiet.pill.label, 'Clean');
  assert.equal(quietHero.tone, 'safe');
  const missed = safetyCells({
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    lp: burned, checked: true, recent: false, holderCount: 12,
  });
  const top = missed.find(cell => cell.id === 'top10');
  assert.equal(top.reason, 'Largest token accounts were not returned for this mint slot.');
  assert.equal(top.gap, 'failed');
  const failed = alignVerdict('No major flags found in checked evidence', missed, burned);
  const failedHero = presentHero({ value: null, unit: null, title: 'Nothing concerning in what we checked', sentence: 'Nothing concerning in what we checked', tone: 'safe' }, failed.headline, failed.failedCount);
  assert.ok(failed.failedCount > 0);
  assert.equal(failed.pill.tone, 'idle');
  assert.equal(failed.pill.label, 'Not checked');
  assert.equal(failed.headline, 'Not enough evidence');
  assert.equal(failedHero.tone, 'idle');
  assert.equal(failedHero.value, String(failed.failedCount));
  assert.equal(uncheckedChecks(missed, burned), failed.failedCount);
});

test('LP bucket labels round with the largest remainder and keep a tiny share visible', () => {
  const even = lpBucketLabels([1n, 1n, 1n], 3n);
  assert.deepEqual(even, ['33.34', '33.33', '33.33']);
  const sum = even.reduce((total, label) => total + Number(label), 0);
  assert.equal(Math.round(sum * 100), 10000);
  const tiny = lpBucketLabels([1n, 1n, 99998n], 100000n);
  assert.equal(tiny[0], 'less than 0.01%');
  assert.equal(tiny[1], 'less than 0.01%');
  assert.equal(tiny[2], 'more than 99.99%');
});

test('the wallet hero is green only when every source was checked and nothing needs a look', () => {
  const ready = {
    priceStatus: 'ok', listingStatus: 'ok', mintStatus: 'ok', airdropStatus: 'ok', authorityStatus: 'ok',
    coverage: [{ status: 'ok' }], checked: 2, counts: { green: 2, amber: 0, red: 0, grey: 0 },
    delegates: [], authorities: [],
  };
  assert.equal(walletHeroTone(ready), 'safe');
  assert.equal(walletHeroTone({ ...ready, partials: [{ label: 'GeckoTerminal is rate-limited right now, so pool figures are not shown' }] }), 'idle');
  assert.equal(walletHeroTone({ ...ready, priceStatus: 'unavailable' }), 'idle');
  assert.equal(walletHeroTone({ ...ready, checked: 0, total: 4 }), 'idle');
  assert.equal(walletHeroTone({ ...ready, counts: { ...ready.counts, amber: 1, green: 1 } }), 'watch');
  assert.equal(attentionCount({ ...ready, delegates: [{ account: 'a' }, { account: 'b' }], counts: { ...ready.counts, red: 1 } }), 3);
  assert.equal(walletHeroTone({ ...ready, delegates: [{ account: 'a' }] }), 'risk');
  assert.equal(walletHeroTone({ ...ready, authorities: [{ kind: 'owner', inbound: false }] }), 'risk');
  assert.equal(walletHeroTone({ ...ready, authorities: [{ kind: 'owner', inbound: true }] }), 'watch');
  const view = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(view, /disabled=\{busy\} aria-busy=\{busy\}/);
  assert.equal(view.includes('if (!offset) setBriefing(null)'), false);
});

test('the verdict hero renders each ladder step', async () => {
  const ts = createRequire(import.meta.url)('typescript');
  const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(createRequire(import.meta.url).resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`);
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const view = compile(readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const cells = [
    { id: 'lp', label: 'LP', value: null, href: null, reason: 'Liquidity positions are NFTs; not checked', api: null },
    { id: 'top10', label: 'Top 10 holders', value: '41.00%', href, reason: null, api: null },
    { id: 'mint', label: 'Mint authority', value: 'Revoked', href, reason: null, api: null },
  ];
  const render = (hero, bars = [{ pct: 62, emphasis: true }, { pct: 38 }]) => renderToStaticMarkup(createElement(View, {
    name: 'Jupiter', symbol: 'JUP', imageUrl: null, initials: 'JU', figures: [],
    headline: hero.title || 'Verdict', verdictTone: hero.tone, verdictLabel: hero.tone === 'risk' ? 'Some concerns' : hero.tone === 'safe' ? 'Clean' : 'Not checked',
    reasons: [], advice: 'This is not investment advice.', cells, apiOn: false, onToggle: () => {}, disagreements: [], gt: null, hero,
    strip: { kind: 'lp', bars },
    split: { wallets: 25.6, programs: 38.4 },
  }));
  const concern = render(heroFigure([{ title: early(4), alert: true, href }]));
  assert.match(concern, /pot-hero__figure/);
  assert.match(concern, />4</);
  assert.match(concern, /wallets/);
  assert.match(concern, /pot-safety/);
  assert.match(concern, /pot-ladder/);
  assert.match(concern, /Burned or reserved/);
  assert.match(concern, /Largest LP wallet holds 62% of the pool shares/);
  const tiny = render(heroFigure([{ title: 'One wallet holds less than 0.01% of this pool’s LP shares.', status: 'withdrawable', lpWalletCount: 1, href }]), [{ pct: 0.01, label: 'less than 0.01%' }]);
  assert.match(tiny, /&lt;0\.01<sup>%<\/sup>/);
  assert.match(tiny, /Largest LP wallet holds less than 0\.01% of the pool shares/);
  assert.match(concern, /Not checked/);
  const watch = render(heroFigure([{ title: 'Top 10 token accounts hold 41% of mint supply', level: 'watch', href }]));
  assert.match(watch, /data-tone="watch"/);
  assert.match(watch, /41/);
  const idle = render(heroFigure([], 'Not enough evidence', { notChecked: 3 }));
  assert.match(idle, />3</);
  assert.match(idle, /checks not read/);
  assert.match(idle, /Open any grey card/);
  const clean = render(heroFigure([], 'No major flags found in checked evidence'));
  assert.match(clean, /pot-hero__clean/);
  assert.match(clean, /Nothing concerning in what we checked/);
  assert.doesNotMatch(clean, /pot-hero__figure/);
  assert.match(concern, /class="pot-track"/);
  assert.doesNotMatch(concern, /class="pot-barstrip"/);
  assert.match(concern, /25\.6%/);
  assert.match(concern, /in wallets/);
  assert.match(concern, /in pool and program accounts/);
  assert.match(concern, /var\(--pot-watch\)/);
  assert.match(concern, /var\(--pot-type-program\)/);
  assert.match(concern, /role="list"/);
  assert.match(concern, /aria-label="Safety checks"/);
});

test('the wallet entry, unread card, revoke, and share match the briefing mockup', async () => {
  const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  const walletCss = readFileSync(new URL('../components/wallet-health.module.css', import.meta.url), 'utf8');
  assert.match(css, /\.pot-track\{[^}]*height:10px/);
  assert.match(css, /\.pot-hero__unit\{[^}]*white-space:nowrap/);
  assert.doesNotMatch(css, /\.pot-hero__unit\{[^}]*max-width:18ch/);
  assert.match(css, /\.pot-btn\{[^}]*min-height:var\(--pot-tap\)/);
  assert.match(css, /\.pot-btn--danger\{/);
  assert.match(walletCss, /grid-template-columns:minmax\(0,7fr\) minmax\(0,5fr\)/);
  assert.match(walletCss, /\.sections\{grid-template-columns:1fr 1fr/);
  assert.match(walletCss, /\.paste input\{[^}]*min-height:56px/);
  const ts = createRequire(import.meta.url)('typescript');
  const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(createRequire(import.meta.url).resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(createRequire(import.meta.url).resolve('@solana/web3.js')).href}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}${new URL('../components/wallet-picker.tsx', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${new URL('../components/ui/pot.tsx', import.meta.url).href}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const picker = 'export function openWalletPicker() {}';
  const view = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])[^'"]*pot\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(pot).toString('base64')}${quote}`)
    .replace(/from (['"])[^'"]*wallet-picker\.tsx\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(picker).toString('base64')}${quote}`);
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const html = renderToStaticMarkup(createElement(View));
  assert.match(html, /placeholder="Solana wallet address"/);
  assert.match(html, />Paste</);
  assert.match(html, /aria-label="Example briefing"/);
  assert.match(html, /This card is an example of the layout\. It is not a reading of a wallet\./);
  assert.match(html, /Your first 3 health checks each day are on us\. The Scanner is part of Pro\./);
  assert.equal((html.match(/class="pot-pip"/g) || []).length, 3);
  assert.doesNotMatch(html, /class="pot-hero"/);
  assert.doesNotMatch(html, /scans are free|N\/A|\$\d|of 3 used/);
  const source = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  assert.match(source, /pot-btn pot-btn--danger pot-btn--sm/);
  assert.match(source, />Revoke</);
  assert.match(source, />Share this briefing</);
  assert.match(source, /attentionHeadline\(attention\)/);
  assert.match(source, /unread \? null : <Card/);
  assert.equal(attentionHeadline(1), 'thing needs attention now');
  assert.equal(attentionHeadline(3), 'things need attention now');
  assert.match(source, /await reviewWalletTransaction\(/);
  assert.match(source, /await approveWalletTransaction\(/);
  assert.match(source, /openWalletPicker\(\)/);
});
