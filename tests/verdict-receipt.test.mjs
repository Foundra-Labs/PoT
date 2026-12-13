import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { proofMarkDataUrl } from '../lib/proof/brand-image.mjs';
import { shareCardCacheControl } from '../lib/proof/share-card.mjs';
import { lpNftUnread } from '../lib/proof/lp-checked.mjs';
import { toneCounts, toneLabel } from '../lib/proof/readout.mjs';
import { plainReading, readingFacts } from '../lib/proof/scanner-summary.mjs';
import { mintShareLines } from '../lib/proof/share-card.mjs';
import { alignVerdict, failedReadCount, safetyCells } from '../lib/proof/token-page.mjs';
import { buildVerdictReceipt, checkSummary, loadStoredReceipt, presentStoredReceipt, readVerdictSnapshot, receiptFigures, receiptMetadataTitle, saveVerdictSnapshot, shareCardCacheKey, verdictCacheKey, verdictSnapshotId } from '../lib/proof/verdict-receipt.mjs';
import { canonicalJson, sha256 } from '../lib/proof/store.mjs';
import { storedFactsKey, storedLpKey } from '../lib/proof/explain-packet.mjs';
import { tokenInfoKey } from '../lib/proof/token-info.mjs';
import { renderVerdictCard, verdictCardElement } from '../lib/proof/verdict-og.mjs';

const mint = '7YXCAWkvEM3EshPxRxynfv9Tie5TSED9DWhr5Exqv88z';
const href = 'https://solscan.io/account/' + mint;

function assertPillsMatch(model) {
  assert.equal(model.breadth, checkSummary(model.checks));
  const counts = { Clean: 0, Concern: 0, Watch: 0, Info: 0, 'Not read': 0, Unknown: 0 };
  for (const row of model.checks) {
    assert.equal(Object.hasOwn(counts, row.label), true, row.label);
    counts[row.label] += 1;
    if (row.measured) {
      assert.notEqual(row.label, 'Not read');
      assert.notEqual(row.label, 'Not checked');
    }
  }
  const line = model.breadth;
  const phrase = (n, one, many = one) => {
    const word = n === 1 ? one : many;
    if (n) assert.equal(line.includes(n + ' ' + word), true);
    else assert.equal(new RegExp('\\d+ ' + one).test(line), false);
  };
  phrase(counts.Clean, 'clean');
  phrase(counts.Concern, 'concern', 'concerns');
  phrase(counts.Watch, 'watch', 'watches');
  phrase(counts.Info, 'info');
  phrase(counts['Not read'], 'not read');
  phrase(counts.Unknown, 'unknown');
  const sum = Object.values(counts).reduce((total, n) => total + n, 0);
  assert.equal(line.startsWith(sum + ' check'), true);
}

test('a receipt keeps evidence figures and never treats a third party as clean', () => {
  const clean = buildVerdictReceipt({
    mint,
    checkedAt: '2026-12-03T19:49:00Z',
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
    ],
    lp: { status: 'burned', href },
    market: { priceUsd: 1.25 },
    info: {
      kind: 'info', name: 'Fixtureglass', symbol: 'FGLS', imageUrl: 'https://coin-images.coingecko.com/coins/images/1.png',
      endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
      holders: { count: 1280, lastUpdated: '2026-12-03T19:49:00.000Z' },
      attribution: 'Data by CoinGecko API',
    },
  });
  assert.equal(clean.tone, 'safe');
  assert.equal(clean.label, 'Clean');
  assert.equal(clean.checkedAt, '19:49 UTC');
  assert.equal(clean.image.startsWith('https://coin-images.coingecko.com/'), true);
  assert.equal(clean.figures.some(row => row.value === '$1.25'), true);
  assert.equal(clean.figures.some(row => row.label === 'LP' && row.value === 'burned'), true);
  assert.equal(JSON.stringify(clean).includes('N/A'), false);
  const blocked = buildVerdictReceipt({
    mint,
    info: { kind: 'info', name: 'Fixtureglass', imageUrl: 'https://evil.example/logo.png' },
  });
  assert.equal(blocked.image, null);
  const rug = buildVerdictReceipt({
    mint,
    facts: [{ title: 'RugCheck says this mint is good', alert: false, href: 'https://rugcheck.xyz/tokens/' + mint, source: 'RugCheck' }],
  });
  assert.notEqual(rug.tone, 'safe');
  assert.equal(rug.label === 'Clean', false);
  assert.equal(rug.counts, null);
  assert.equal(rug.reasons.every(row => row.tone !== 'safe'), true);
  const missed = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href }],
    lp: { unavailable: 'source unavailable' },
    market: { kind: 'unavailable' },
  });
  assert.equal(missed.figures.some(row => row.value === 'source unavailable'), true);
  assert.equal(JSON.stringify(missed).includes('N/A'), false);
  assert.deepEqual(receiptFigures({}), []);
  assert.equal(shareCardCacheControl(false), 'public, max-age=300, s-maxage=300');
  assert.equal(shareCardCacheControl(false).includes('stale-while-revalidate'), false);
  assert.equal(shareCardCacheControl(true), 'no-store');
  const key = verdictCacheKey(clean);
  assert.equal(shareCardCacheKey(mint, key).startsWith(mint + ':'), true);
  assert.equal(verdictCacheKey(rug).includes('safe'), false);
  assert.equal(verdictCacheKey(buildVerdictReceipt({ mint, facts: [], unavailable: true })), '');
});

test('the card composites the proof mark PNG and is 1200 by 630', async () => {
  const file = readFileSync(new URL('../public/proof-mark.png', import.meta.url));
  const payload = Buffer.from(proofMarkDataUrl.slice(proofMarkDataUrl.indexOf(',') + 1), 'base64');
  assert.equal(createHash('sha256').update(payload).digest('hex'), createHash('sha256').update(file).digest('hex'));
  const model = buildVerdictReceipt({
    mint,
    facts: [{ title: 'Mint authority is active', alert: true, href }],
    lp: { status: 'withdrawable', href, reason: 'LP is withdrawable.' },
    info: { kind: 'info', name: 'Fixtureglass', symbol: 'FGLS' },
  });
  const element = verdictCardElement(model, proofMarkDataUrl);
  const raw = JSON.stringify(element);
  const tree = raw.replace(proofMarkDataUrl, '');
  assert.equal(raw.includes(proofMarkDataUrl), true);
  assert.equal(tree.includes('<svg'), false);
  assert.equal(tree.includes('N/A'), false);
  assert.equal(tree.includes('"width":"360px"'), false);
  assert.equal(tree.includes('Mint authority is active'), true);
  assert.equal(tree.includes('LP is withdrawable'), true);
  assert.match(tree, /not read/);
  assert.ok(model.checks.length > 3);
  for (const row of model.checks) {
    assert.equal(tree.includes(row.label), true);
    assert.equal(tree.includes(row.title.slice(0, 40)), true);
  }
  assert.equal(tree.includes('#FF5C5C'), true);
  assert.equal(tree.includes('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), false);
  assert.equal(model.tone, 'risk');
  const page = readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8');
  assert.equal(page.includes('pot-stats'), true);
  assert.equal(page.includes('pot-reasons'), true);
  assert.match(page, /model\.breadth/);
  assert.match(page, /reason\.label/);
  assert.match(page, /checkSummary/);
  assert.match(readFileSync(new URL('../lib/proof/verdict-og.mjs', import.meta.url), 'utf8'), /checkSummary/);
  assert.equal(page.includes('Share receipt'), true);
  assert.equal(page.includes('pot-btn--brand'), true);
  assert.equal(page.includes('Card image'), false);
  const thirdParty = buildVerdictReceipt({
    mint,
    facts: [{ title: 'RugCheck says this mint is good', alert: false, href: 'https://rugcheck.xyz/tokens/' + mint, source: 'RugCheck' }],
  });
  assert.equal(thirdParty.reasons[0].label, 'Info');
  const thirdPartyTree = JSON.stringify(verdictCardElement(thirdParty, proofMarkDataUrl));
  assert.equal(thirdPartyTree.includes('Unknown'), false);
  assert.equal(thirdPartyTree.includes('Info'), true);
  assert.equal(thirdPartyTree.includes('RugCheck says this mint is good'), true);
  const unlabeled = verdictCardElement({
    name: 'Fixtureglass', tone: 'risk',
    reasons: [{ title: 'Mint authority is active', tone: 'risk', label: 'Concern' }, { title: 'No flag on this row', tone: 'other' }],
  }, proofMarkDataUrl);
  const unlabeledTree = JSON.stringify(unlabeled);
  assert.equal(unlabeledTree.includes('Concern'), true);
  assert.equal(unlabeledTree.includes('No flag on this row'), true);
  assert.equal(unlabeledTree.includes('Not checked'), false);
  const idle = verdictCardElement({
    name: 'Fixtureglass', tone: 'idle', label: 'Not checked',
    reasons: [{ title: 'Holder sample was not read', label: 'Not checked', tone: 'idle' }],
  }, proofMarkDataUrl);
  assert.equal(JSON.stringify(idle).includes('Not checked'), true);
  const quietFacts = [
    { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
  ];
  const holderInfo = {
    kind: 'info', name: 'Fixtureglass', symbol: 'FGLS',
    endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
    holders: { count: 1280, lastUpdated: '2026-12-03T19:49:00.000Z' },
    attribution: 'Data by CoinGecko API',
  };
  const breadth = buildVerdictReceipt({
    mint,
    facts: quietFacts,
    lp: { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href },
    info: holderInfo,
    market: {
      liquidityUsd: 2_650_375_687, priceUsd: 1.25, pool: mint, source: 'GeckoTerminal', checkedAt: '2026-12-03T19:49:00.000Z',
      liquiditySource: 'vaults', vaultLiquidityUsd: 80000, vaultObservedAt: '2026-12-03T19:49:00.000Z',
      vaultApi: 'pool ' + mint + ' vaults https://solscan.io/account/' + mint,
    },
  });
  assert.equal(breadth.breadth, '5 checks · 4 clean · 1 info');
  assert.equal(breadth.breadth, checkSummary(breadth.checks));
  assert.equal(breadth.checks.length, 5);
  const top = breadth.checks.find(row => row.id === 'top10');
  assert.equal(top.label, 'Clean');
  assert.equal(top.tone, 'safe');
  assert.equal(top.source, 'getTokenLargestAccounts');
  assert.equal(top.asOf, 'finalized slot 4');
  assert.equal(breadth.checks.some(row => row.id === 'holders'), false);
  assert.equal(breadth.checks.find(row => row.id === 'lp').label, 'Info');
  assert.equal(breadth.checks.some(row => row.thirdParty), false);
  assertPillsMatch(breadth);
  const holders = breadth.figures.find(row => row.label === 'Holders');
  const liquidity = breadth.figures.find(row => row.label === 'Liquidity');
  assert.equal(holders.value, '1,280');
  assert.match(holders.evidence, /\/onchain\/networks\/solana\/tokens\//);
  assert.match(holders.evidence, /2026-12-03T19:49:00/);
  assert.equal(liquidity.value.startsWith('$'), true);
  assert.doesNotMatch(liquidity.value, /2\.65B|\$2\.7B|2650375687/);
  assert.match(liquidity.evidence, /as of 2026-12-03T19:49:00/);
  assert.match(liquidity.evidence, new RegExp('solscan.io/account/' + mint));
  assert.equal(breadth.figures.every(row => row.evidence && !/placeholder|N\/A/i.test(row.evidence + row.value)), true);
  const hidden = buildVerdictReceipt({
    mint,
    facts: quietFacts,
    lp: { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href },
    info: { kind: 'info', name: 'Fixtureglass', holders: { count: 4 } },
    market: { liquidityUsd: 80000, priceUsd: 1.25 },
  });
  assert.equal(hidden.figures.some(row => row.label === 'Holders' || row.label === 'Liquidity'), false);
  assert.equal(JSON.stringify(hidden.figures).includes('N/A'), false);
  assert.equal(JSON.stringify(hidden.figures).includes('placeholder'), false);
  const mixed = buildVerdictReceipt({
    mint,
    facts: [...quietFacts, { title: 'RugCheck says this mint is good', alert: false, href: 'https://rugcheck.xyz/tokens/' + mint, source: 'RugCheck' }],
    lp: { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href },
    info: holderInfo,
  });
  assert.equal(mixed.breadth, '6 checks · 4 clean · 2 info');
  assertPillsMatch(mixed);
  const rugRow = mixed.checks.find(row => row.thirdParty);
  assert.equal(rugRow.label, 'Info');
  assert.equal(rugRow.tone, 'idle');
  assert.equal(mixed.checks.some(row => row.thirdParty && (row.tone === 'safe' || row.label === 'Clean')), false);
  const cleanTree = JSON.stringify(verdictCardElement(breadth, proofMarkDataUrl));
  assert.match(cleanTree, /5 checks/);
  assert.match(cleanTree, /4 clean/);
  assert.match(cleanTree, /1 info/);
  assert.equal(cleanTree.includes(breadth.breadth), true);
  assert.equal(breadth.breadth.includes('('), false);
  assert.equal(breadth.headline, 'No major flags found in checked evidence');
  assert.equal(breadth.label, 'Clean');
  assert.equal(breadth.checks.some(row => row.label === 'Not checked'), false);
  assert.equal(cleanTree.includes('Not checked'), false);
  assert.match(cleanTree, /HOLDERS/);
  assert.match(cleanTree, /1,280/);
  assert.match(cleanTree, /LIQUIDITY/);
  for (const row of breadth.checks) {
    assert.equal(cleanTree.includes(row.label), true);
    assert.equal(cleanTree.includes(row.title.slice(0, 32)), true);
  }
  const hiddenTree = JSON.stringify(verdictCardElement(hidden, proofMarkDataUrl));
  assert.equal(hiddenTree.includes('"children":"HOLDERS"'), false);
  assert.equal(hiddenTree.includes('"children":"LIQUIDITY"'), false);
  const flagged = buildVerdictReceipt({
    mint,
    facts: [
      { title: 'Mint authority is active', alert: true, href, source: 'Solana mint account', slot: 4 },
      { title: 'Freeze authority is active', alert: true, href, source: 'Solana mint account', slot: 4 },
      { title: 'RugCheck says this mint is good', alert: false, href: 'https://rugcheck.xyz/tokens/' + mint, source: 'RugCheck' },
    ],
    lp: { status: 'withdrawable', href, reason: 'LP is withdrawable.' },
  });
  const flaggedTree = JSON.stringify(verdictCardElement(flagged, proofMarkDataUrl));
  assert.equal(flagged.breadth, '6 checks · 3 concerns · 1 clean · 1 info · 1 not read');
  assert.equal(flaggedTree.includes(flagged.breadth), true);
  assert.equal(flagged.breadth.includes('('), false);
  assert.match(flaggedTree, /concern/);
  assert.equal(flaggedTree.includes('Unknown'), false);
  assert.equal(flagged.checks.find(row => row.thirdParty).tone, 'idle');
  for (const row of flagged.checks) assert.equal(flaggedTree.includes(row.label), true);
  assertPillsMatch(flagged);
  const partial = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    lp: { status: 'burned', href, slot: 4 },
  });
  assert.equal(partial.checks.find(row => row.id === 'top10').label, 'Not read');
  assert.equal(partial.checks.find(row => row.id === 'lp').label, 'Clean');
  assertPillsMatch(partial);
  const geckoTop = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    lp: { status: 'burned', href, slot: 4 },
    info: {
      kind: 'info', name: 'Fixtureglass', symbol: 'FGLS',
      endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
      sourceUrl: 'https://www.coingecko.com/en/coins/fixtureglass',
      attribution: 'Data by CoinGecko API',
      holders: { count: 1280, top10: 64.63, lastUpdated: '2026-12-03T19:49:00.000Z' },
    },
  });
  const geckoRow = geckoTop.checks.find(row => row.id === 'top10');
  assert.equal(geckoRow.measured, true);
  assert.equal(geckoRow.label, 'Info');
  assert.equal(geckoRow.tone, 'idle');
  assert.match(geckoRow.title, /Third-party figure \(CoinGecko\): 64\.63%/);
  assert.equal(geckoRow.href, null);
  assert.equal(['Clean', 'Watch', 'Concern', 'Not checked'].includes(geckoRow.label), false);
  assert.equal(JSON.stringify(geckoRow).includes('coingecko.com'), false);
  assert.equal(geckoTop.checks.some(row => row.label === 'Concern' || row.label === 'Watch'), false);
  assertPillsMatch(geckoTop);
  const watched = buildVerdictReceipt({
    mint,
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 41.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 9 },
    ],
    lp: { status: 'burned', href, slot: 4 },
  });
  assert.equal(watched.checks.find(row => row.id === 'top10').label, 'Watch');
  assert.equal(watched.checks.find(row => row.id === 'top10').tone, 'watch');
  assertPillsMatch(watched);
  const concentrated = buildVerdictReceipt({
    mint,
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 64.63% of mint supply', alert: false, href, source: 'Solana token holders', slot: 9 },
    ],
    lp: { status: 'burned', href, slot: 4 },
  });
  assert.equal(concentrated.checks.find(row => row.id === 'top10').label, 'Concern');
  assert.equal(concentrated.checks.find(row => row.id === 'top10').tone, 'risk');
  assertPillsMatch(concentrated);
  const png = await renderVerdictCard(model, proofMarkDataUrl);
  assert.equal(Buffer.from(png.subarray(0, 8)).toString('hex'), '89504e470d0a1a0a');
  assert.equal(Buffer.from(png).readUInt32BE(16), 1200);
  assert.equal(Buffer.from(png).readUInt32BE(20), 630);
  const route = readFileSync(new URL('../app/api/share-card/route.ts', import.meta.url), 'utf8');
  assert.equal(route.includes('foundraMarkLogo') || route.includes('FOUNDRA_MARK'), false);
  assert.equal(route.includes('proofMarkDataUrl'), true);
  assert.equal(route.includes('renderVerdictCard'), true);
});

test('a JUP-shaped receipt keeps a real concern and an unread LP NFT still blocks a clean bill', () => {
  const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const account = 'https://solscan.io/account/' + jup;
  const holders = 'https://solscan.io/token/' + jup + '#holders';
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href: account };
  const burned = { status: 'burned', href: account, slot: 9 };
  const chainTop = { id: 'holder-top', title: 'Top 10 token accounts hold 64.63% of mint supply', alert: false, href: holders, source: 'Solana token holders', slot: 9, api: 'getTokenLargestAccounts · finalized slot 9' };
  const quietTop = { ...chainTop, title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false };
  const base = { title: 'No mint or freeze authority is set', alert: false, href: account, source: 'Solana mint account', slot: 9 };
  const info = {
    kind: 'info', name: 'Jupiter', symbol: 'JUP',
    endpoint: '/onchain/networks/solana/tokens/' + jup + '/info',
    holders: { count: 800000, top10: 80, lastUpdated: '2026-12-03T19:49:00.000Z' },
    attribution: 'Data by CoinGecko API',
  };
  const model = buildVerdictReceipt({ mint: jup, facts: [base, chainTop], lp: nft, info });
  const cells = safetyCells({ facts: [base, chainTop], lp: nft, checked: true, recent: false, holderCount: info.holders.count, holderApi: info.endpoint, symbol: 'JUP' });
  const aligned = alignVerdict(plainReading(readingFacts({ facts: [base, chainTop], lp: nft })).headline, cells, nft);
  assert.equal(model.headline, aligned.headline);
  assert.equal(model.label, aligned.pill.label);
  assert.equal(model.tone, aligned.pill.tone);
  assert.equal(model.headline, 'Some concerns');
  assert.equal(model.label, 'Some concerns');
  assert.equal(model.headline.startsWith('Not enough evidence'), false);
  const top = model.checks.find(row => row.id === 'top10');
  assert.equal(top.label, 'Concern');
  assert.equal(top.tone, 'risk');
  assert.match(top.href, /^https:\/\/solscan\.io\//);
  assert.equal(model.checks.find(row => row.id === 'lp').label, 'Info');
  assert.equal(model.breadth, checkSummary(model.checks));
  const concernCount = model.checks.filter(row => row.label === 'Concern').length;
  assert.match(model.breadth, new RegExp('(?:^| · )' + concernCount + ' concern'));
  assert.equal(toneCounts(cells).red, concernCount);
  assert.equal(failedReadCount(cells, nft), 0);
  assert.equal(toneLabel(cells.find(row => row.id === 'top10')), 'Concern');
  assert.equal(toneLabel(cells.find(row => row.id === 'lp')), 'Info');
  const alone = buildVerdictReceipt({ mint: jup, facts: [base, quietTop], lp: nft, info });
  assert.equal(alone.headline, 'No major flags found in checked evidence');
  assert.equal(alone.label, 'Clean');
  assert.equal(alone.tone, 'safe');
  assert.equal(alone.checks.find(row => row.id === 'lp').label, 'Info');
  assert.equal(alone.checks.some(row => row.label === 'Concern'), false);
  const quietCells = safetyCells({ facts: [base, quietTop], lp: nft, checked: true, recent: false, holderCount: info.holders.count, symbol: 'JUP' });
  assert.equal(failedReadCount(quietCells, nft), 0);
  assert.equal(toneCounts(quietCells).red, 0);
  assert.equal(toneCounts(quietCells.filter(row => row.id === 'lp')).grey, 0);
  const geckoOnly = buildVerdictReceipt({ mint: jup, facts: [base], lp: burned, info });
  const gecko = geckoOnly.checks.find(row => row.id === 'top10');
  assert.equal(gecko.label, 'Info');
  assert.match(gecko.title, /Third-party figure \(CoinGecko\): 80\.00%/);
  assert.equal(gecko.href, null);
  assert.equal(geckoOnly.checks.some(row => row.label === 'Not checked' || row.label === 'Concern'), false);
  assert.equal(geckoOnly.breadth.includes('concern'), false);
  const geckoCells = safetyCells({
    facts: [base], lp: burned, checked: true, recent: false,
    holderCount: info.holders.count, topShare: 64.63, topShareApi: info.endpoint, symbol: 'JUP',
  });
  const geckoCell = geckoCells.find(row => row.id === 'top10');
  const chainCell = cells.find(row => row.id === 'top10');
  assert.equal(geckoCell.label, 'Third-party figure (CoinGecko)');
  assert.equal(geckoCell.value, '64.63%');
  assert.equal(toneLabel(geckoCell), 'Info');
  assert.equal(geckoCell.href, null);
  assert.equal(toneCounts([geckoCell]).red, 0);
  assert.equal(toneCounts([geckoCell]).grey, 0);
  assert.equal(chainCell.onChain, true);
  assert.match(chainCell.href, /solscan\.io/);
  assert.equal(chainCell.api.startsWith('getTokenLargestAccounts'), true);
  assert.notEqual(toneLabel(chainCell), 'Not checked');
  assert.notEqual(toneLabel(geckoCell), 'Not checked');
});

test('an unread LP NFT blocks Clean on the page, the receipt, and the share card', () => {
  const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const href = 'https://solscan.io/account/' + jup;
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href };
  const facts = [
    { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
  ];
  assert.equal(lpNftUnread(nft), true);
  const cells = safetyCells({ facts, lp: nft, checked: true, recent: false, holderCount: 12, symbol: 'JUP' });
  const lp = cells.find(cell => cell.id === 'lp');
  assert.equal(lp.counted, false);
  assert.equal(toneLabel(lp), 'Info');
  assert.equal(lp.value, 'Concentrated-liquidity pool (NFT positions)');
  assert.equal(toneCounts([lp]).red, 0);
  assert.equal(toneCounts([lp]).grey, 0);
  const aligned = alignVerdict(plainReading(readingFacts({ facts, lp: nft })).headline, cells, nft);
  assert.equal(failedReadCount(cells, nft), 0);
  assert.equal(aligned.headline, 'No major flags found in checked evidence');
  assert.equal(aligned.pill.label, 'Clean');
  assert.equal(aligned.pill.tone, 'safe');
  const receipt = buildVerdictReceipt({
    mint: jup, facts, lp: nft,
    info: { kind: 'info', name: 'Jupiter', symbol: 'JUP', endpoint: '/onchain/networks/solana/tokens/' + jup + '/info', holders: { count: 12, lastUpdated: '2026-12-03T00:00:00.000Z' } },
  });
  assert.equal(receipt.headline, aligned.headline);
  assert.equal(receipt.label, 'Clean');
  assert.equal(receipt.tone, 'safe');
  const card = mintShareLines({ facts, lp: nft }).join('\n');
  assert.match(card, /NOT ENOUGH EVIDENCE/);
  assert.match(card, /LP NOT CHECKED/);
  assert.equal(card.includes('NO MAJOR FLAGS'), false);
});

test('the receipt and OG card ignore a raw pool reserve and use vault liquidity', () => {
  const reserve = 2_650_375_687.7939;
  const observed = '2026-12-05T19:24:00.000Z';
  const vault = 'https://solscan.io/account/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
  const rawOnly = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    market: { liquidityUsd: reserve, priceUsd: 1.001, pool: mint, source: 'GeckoTerminal', checkedAt: observed },
  });
  assert.equal(rawOnly.figures.some(row => row.label === 'Liquidity'), false);
  const rawTree = JSON.stringify(verdictCardElement(rawOnly, proofMarkDataUrl));
  assert.equal(rawTree.includes('LIQUIDITY'), false);
  assert.equal(rawTree.includes('2.65'), false);
  assert.equal(rawTree.includes('2650375687'), false);

  const vaulted = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    market: {
      liquidityUsd: reserve, priceUsd: 1.001, pool: mint, source: 'GeckoTerminal', checkedAt: observed,
      liquiditySource: 'vaults', vaultLiquidityUsd: 85_473_385, vaultObservedAt: observed,
      vaultApi: 'pool SOL / USDC ' + vault + ' vaults ' + vault,
      vaultWarnings: [{ status: 'imbalanced', reason: 'One side is priced at more than 1000× the other.' }],
    },
  });
  const liquidity = vaulted.figures.find(row => row.label === 'Liquidity');
  assert.match(liquidity.value, /\$85/);
  assert.match(liquidity.value, /Imbalanced/);
  assert.doesNotMatch(liquidity.value, /2\.65B|2650375687/);
  assert.match(liquidity.evidence, /as of 2026-12-05T19:24:00/);
  assert.match(liquidity.evidence, /solscan\.io\/account\//);
  const tree = JSON.stringify(verdictCardElement(vaulted, proofMarkDataUrl));
  assert.match(tree, /LIQUIDITY/);
  assert.match(tree, /Imbalanced/);
  assert.equal(tree.includes('2.65'), false);
  assert.equal(tree.includes('2650375687'), false);

  const drained = receiptFigures({
    market: {
      liquidityUsd: reserve, liquiditySource: 'warning', vaultLiquidityUsd: null, vaultObservedAt: observed,
      vaultApi: 'drained pool ACR / USDC ' + vault + ' vaults ' + vault + ' · One vault is empty.',
      vaultWarnings: [{ status: 'drained', reason: 'One vault is empty.' }],
    },
  });
  assert.equal(drained.find(row => row.label === 'Liquidity').value, 'Drained');
  assert.match(drained.find(row => row.label === 'Liquidity').evidence, /solscan\.io\/account\//);
});

test('rendered receipt and OG card show the vault as-of, and a stored reserve row is not Liquidity', async () => {
  const observed = '2026-12-05T19:24:00.000Z';
  const model = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
    checkedAt: observed,
    market: {
      liquiditySource: 'vaults', vaultLiquidityUsd: 85_473_385, vaultObservedAt: observed, priceUsd: 1,
      vaultApi: 'pool SOL / USDC https://solscan.io/account/' + mint + ' vaults https://solscan.io/account/' + mint,
    },
  });
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compile = source => ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`);
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const mintView = compile(readFileSync(new URL('../components/receipt-mint.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`);
  const mintUrl = 'data:text/javascript;base64,' + Buffer.from(mintView).toString('base64');
  const view = compile(readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/from (['"])\.\/receipt-mint\1/g, (_, quote) => `from ${quote}${mintUrl}${quote}`);
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const html = renderToStaticMarkup(createElement(View, { model }));
  const visible = html.replace(/ title="[^"]*"/g, '');
  assert.match(visible, /as of 19:24 UTC/);
  assert.match(visible, />Liquidity</);
  const tree = JSON.stringify(verdictCardElement(model, proofMarkDataUrl));
  assert.match(tree, /as of 19:24 UTC/);
  assert.match(tree, /LIQUIDITY/);

  const stale = { ...model, figures: [{ label: 'Liquidity', value: '$2.65B', evidence: 'GeckoTerminal · pool ' + mint }] };
  const payload = { schema: 'proof-of-touch-verdict-receipt/1', model: stale };
  const id = await sha256(canonicalJson(payload));
  const store = { async getState(key) { return String(key).endsWith(id) ? payload : null; } };
  const shown = await readVerdictSnapshot(store, mint, id);
  assert.equal(shown.figures[0].label, 'Pool reserve');
  assert.equal(presentStoredReceipt(stale).figures.some(row => row.label === 'Liquidity'), false);
  const oldHtml = renderToStaticMarkup(createElement(View, { model: shown }));
  assert.match(oldHtml, /Pool reserve/);
  assert.doesNotMatch(oldHtml, />Liquidity</);
  assert.equal(JSON.stringify(verdictCardElement(shown, proofMarkDataUrl)).includes('LIQUIDITY'), false);
  assert.equal(JSON.stringify(verdictCardElement(shown, proofMarkDataUrl)).includes('$2.65B'), false);
});

test('a stored LP row with a vault summary is passed into the latest receipt', async () => {
  const checkedAt = new Date().toISOString();
  const rows = new Map();
  const store = { async getState(key) { return rows.get(key) ?? null; } };
  rows.set(storedFactsKey(mint), {
    mint, checkedAt,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }],
  });
  rows.set(storedLpKey(mint), {
    mint, checkedAt,
    market: {
      liquiditySource: 'vaults', vaultLiquidityUsd: 1200, vaultObservedAt: '2026-12-05T19:24:00.000Z',
      vaultApi: 'pool SOL / USDC https://solscan.io/account/' + mint + ' vaults https://solscan.io/account/' + mint,
    },
  });
  const loaded = await loadStoredReceipt(store, mint);
  const row = loaded.figures.find(item => item.label === 'Liquidity');
  assert.equal(row.asOf, 'as of 19:24 UTC');
  assert.match(row.value, /\$1\.2K/);
  assert.equal(loaded.figures.some(item => item.value === '$2.65B'), false);
});

test('a 429 partial cannot seal Clean on the receipt or the share card', async () => {
  const asOf = '2026-12-05T21:06:00.000Z';
  const sentence = 'GeckoTerminal is rate-limited right now, so pool figures are not shown';
  const dexSentence = 'DEX Screener is rate-limited right now, so pool figures are not shown';
  const model = buildVerdictReceipt({
    mint,
    checkedAt: asOf,
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
    ],
    lp: { status: 'burned', href },
    market: {
      priceUsd: 1.25,
      source: 'CoinGecko',
      partials: [
        { provider: 'GeckoTerminal', label: sentence, asOf },
        { provider: 'DEX Screener', label: dexSentence, asOf },
      ],
    },
    info: {
      kind: 'info', name: 'Fixtureglass', symbol: 'FGLS',
      endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
      holders: { count: 1280, lastUpdated: asOf },
      attribution: 'Data by CoinGecko API',
    },
  });
  assert.equal(model.headline, 'Not enough evidence');
  assert.equal(model.label, 'Not checked');
  assert.notEqual(model.tone, 'safe');
  assert.notEqual(model.label, 'Clean');
  const gecko = model.figures.find(row => row.label === 'GeckoTerminal');
  const dex = model.figures.find(row => row.label === 'DEX Screener');
  assert.equal(gecko.value, sentence);
  assert.equal(gecko.asOf, 'as of 21:06 UTC');
  assert.equal(dex.value, dexSentence);
  assert.equal(dex.asOf, 'as of 21:06 UTC');
  assert.match(model.credits.map(row => row.label).join(' '), /Data by CoinGecko API/);
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const compile = source => ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`);
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const mintView = compile(readFileSync(new URL('../components/receipt-mint.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`);
  const view = compile(readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/from (['"])\.\/receipt-mint\1/g, (_, quote) => `from ${quote}data:text/javascript;base64,${Buffer.from(mintView).toString('base64')}${quote}`);
  const View = (await import('data:text/javascript;base64,' + Buffer.from(view).toString('base64'))).default;
  const html = renderToStaticMarkup(createElement(View, { model }));
  assert.match(html, /pot-pill--lg[^>]*>Not checked</);
  assert.doesNotMatch(html, /pot-pill--lg[^>]*>Clean</);
  assert.match(html, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(html, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.match(html, /as of 21:06 UTC/);
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  const tree = JSON.stringify(verdictCardElement(model, proofMarkDataUrl));
  assert.match(tree, /Not checked/);
  assert.doesNotMatch(tree, /No major flags found in checked evidence/);
  assert.match(tree, /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  assert.match(tree, /DEX Screener is rate-limited right now, so pool figures are not shown/);
  assert.match(tree, /as of 21:06 UTC/);
});

test('a stored receipt is Clean only when the saved market read is complete', async () => {
  const asOf = new Date().toISOString();
  const facts = [
    { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
  ];
  const info = {
    kind: 'info', name: 'Fixtureglass', symbol: 'FGLS', address: mint,
    endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
    holders: { count: 1280, lastUpdated: asOf },
    attribution: 'Data by CoinGecko API',
  };
  const lp = { status: 'burned', href };
  const vault = {
    liquiditySource: 'vaults', vaultLiquidityUsd: 1200, vaultObservedAt: asOf,
    vaultApi: 'pool SOL / USDC https://solscan.io/account/' + mint + ' vaults https://solscan.io/account/' + mint,
    priceUsd: 1, source: 'CoinGecko', pool: mint,
  };
  const rows = new Map();
  const store = {
    async getState(key) { return rows.get(key) ?? null; },
    async putState(key, value) { rows.set(key, value); },
  };
  rows.set(storedFactsKey(mint), { mint, checkedAt: asOf, facts });
  rows.set(tokenInfoKey(mint), info);
  const missing = await loadStoredReceipt(store, mint);
  assert.equal(missing.marketUnread, true);
  assert.notEqual(missing.label, 'Clean');
  assert.notEqual(missing.tone, 'safe');
  rows.set(storedLpKey(mint), {
    mint, checkedAt: asOf, lp,
    market: {
      unread: true,
      partials: [{ provider: 'GeckoTerminal', label: 'GeckoTerminal is rate-limited right now, so pool figures are not shown', asOf }],
    },
  });
  const partial = await loadStoredReceipt(store, mint);
  assert.equal(partial.marketUnread, true);
  assert.equal(partial.headline, 'Not enough evidence');
  assert.equal(partial.label, 'Not checked');
  assert.notEqual(partial.label, 'Clean');
  const row = partial.figures.find(item => item.label === 'GeckoTerminal');
  assert.equal(row.value, 'GeckoTerminal is rate-limited right now, so pool figures are not shown');
  assert.match(row.asOf, /^as of \d{2}:\d{2} UTC$/);
  const sealedId = await verdictSnapshotId(partial);
  assert.equal(await saveVerdictSnapshot(store, mint, sealedId), true);
  const sealed = await readVerdictSnapshot(store, mint, sealedId);
  assert.equal(sealed.label, 'Not checked');
  assert.notEqual(sealed.label, 'Clean');
  assert.match(JSON.stringify(verdictCardElement(sealed, proofMarkDataUrl)), /GeckoTerminal is rate-limited right now, so pool figures are not shown/);
  rows.set(storedLpKey(mint), { mint, checkedAt: asOf, lp, market: vault });
  const complete = await loadStoredReceipt(store, mint);
  assert.notEqual(complete.marketUnread, true);
  assert.equal(complete.label, 'Clean');
  assert.equal(complete.figures.some(item => item.source === 'partial'), false);
});

test('a #51 sealed Clean snapshot still verifies and renders unchanged', async () => {
  const model = buildVerdictReceipt({
    mint,
    checkedAt: '2026-12-03T19:49:00Z',
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
    ],
    lp: { status: 'burned', href },
    market: { priceUsd: 1.25, source: 'CoinGecko', pool: mint },
    info: {
      kind: 'info', name: 'Fixtureglass', symbol: 'FGLS',
      endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
      holders: { count: 1280, lastUpdated: '2026-12-03T19:49:00.000Z' },
      attribution: 'Data by CoinGecko API',
    },
  });
  assert.equal(model.label, 'Clean');
  assert.equal(model.tone, 'safe');
  const sealedModel = { ...model };
  delete sealedModel.credits;
  delete sealedModel.marketUnread;
  const id = await verdictSnapshotId(sealedModel);
  assert.match(id, /^[0-9a-f]{64}$/);
  const rows = new Map();
  const store = {
    async getState(key) { return rows.get(key) ?? null; },
    async putState(key, value) { rows.set(key, value); },
  };
  await store.putState('alpha-public-verdict:v1:' + id, {
    schema: 'proof-of-touch-verdict-receipt/1',
    model: sealedModel,
  });
  const read = await readVerdictSnapshot(store, mint, id);
  assert.equal(read.label, 'Clean');
  assert.equal(read.tone, 'safe');
  assert.equal(read.headline, sealedModel.headline);
  assert.equal(await verdictSnapshotId(read), id);
  const rendered = JSON.stringify(verdictCardElement(read, proofMarkDataUrl));
  assert.equal(rendered, JSON.stringify(verdictCardElement(sealedModel, proofMarkDataUrl)));
  assert.match(rendered, /Clean/);
  assert.equal(rendered.includes('NO MAJOR FLAGS'), false);
  assert.equal(await readVerdictSnapshot(store, mint, 'ab'.repeat(32)), null);
});

test('receipt open graph title uses Some concerns when a 64.71 percent share exists', () => {
  const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const account = 'https://solscan.io/account/' + jup;
  const info = {
    kind: 'info', name: 'Jupiter', symbol: 'JUP',
    endpoint: '/onchain/networks/solana/tokens/' + jup + '/info',
    holders: { count: 800000, top10: 64.71, lastUpdated: '2026-12-13T04:00:00.000Z' },
    attribution: 'Data by CoinGecko API',
  };
  const unreadLp = buildVerdictReceipt({
    mint: jup,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: account, source: 'Solana mint account', slot: 9 }],
    info,
  });
  assert.equal(unreadLp.label, 'Some concerns');
  assert.equal(unreadLp.figure, '64.71');
  const title = receiptMetadataTitle(unreadLp);
  assert.equal(title, 'JUP · Some concerns | Proof of Touch');
  assert.equal(title.includes('Not checked'), false);
  const stale = receiptMetadataTitle({ symbol: 'JUP', label: 'Not checked', headline: 'Some concerns' });
  assert.equal(stale, 'JUP · Some concerns | Proof of Touch');
  assert.equal(stale.includes('Not checked'), false);
  const idle = receiptMetadataTitle({ symbol: 'JUP', label: 'Not checked', headline: 'Not enough evidence' });
  assert.equal(idle, 'JUP · Not checked | Proof of Touch');
  const page = readFileSync(new URL('../app/receipt/[mint]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /receiptMetadataTitle\(model\)/);
  assert.doesNotMatch(page, /model\.label \+ ' \| Proof of Touch'/);
});
