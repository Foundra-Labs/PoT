import assert from 'node:assert/strict';
import test from 'node:test';
import { discordLink, httpsWebsite, mintHeader, telegramLink, xHandle } from '../lib/proof/mint-header.mjs';
import { plainReading, readingFacts } from '../lib/proof/scanner-summary.mjs';
import { mintShareLines } from '../lib/proof/share-card.mjs';
import { pageHeadline, safetyCells, verdictPresentation } from '../lib/proof/token-page.mjs';
import { allowlistedQuote, claimStatus, designTone, flagPools, formatCompactCount, formatCompactUsd, formatTokenPrice, heroFigure, liquidityImplausible, readoutTone, toneCounts, toneLabel } from '../lib/proof/readout.mjs';
import { adjustSupply } from '../lib/proof/readout.mjs';

const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const now = Date.parse('2026-12-03T12:00:00Z');
const chain = {
  program: 'spl', decimals: 6, supply: '1000000', mintAuthority: null, freezeAuthority: null, metadata: null,
};

test('header hides missing fields and keeps https websites and clean handles', () => {
  const hidden = mintHeader({ mint, chain: { program: 'spl', decimals: null, supply: null, mintAuthority: null, freezeAuthority: null }, info: { kind: 'info', name: 'Jupiter', gtVerified: false, socials: [{ label: 'X', url: 'https://x.com/nope' }], website: 'http://example.com' }, now });
  assert.equal(hidden.facts.some(fact => fact.id === 'supply' || fact.id === 'decimals'), false);
  assert.equal(hidden.links.some(link => link.kind === 'website'), false);
  assert.equal(hidden.links.find(link => link.kind === 'x')?.href, 'https://x.com/nope');
  assert.equal(hidden.links.find(link => link.kind === 'x')?.declared, true);
  assert.equal(hidden.imageUrl, null);
  assert.equal(JSON.stringify(hidden).includes('N/A'), false);
  assert.equal(httpsWebsite('http://example.com'), null);
  assert.equal(httpsWebsite('https://user:pass@example.com/a'), null);
  assert.equal(httpsWebsite('https://example.com/docs')?.startsWith('https://example.com/'), true);
  assert.equal(xHandle('not a handle'), null);
  assert.equal(xHandle('@Good_Name'), 'Good_Name');
  assert.equal(telegramLink('https://evil.example/join'), null);
  assert.equal(discordLink('http://discord.gg/abc'), null);
  const shown = mintHeader({
    mint, chain, now,
    info: {
      kind: 'info', plan: 'pro', gtVerified: true, name: 'Jupiter', symbol: 'JUP',
      imageUrl: 'https://coin-images.coingecko.com/coins/images/1/large/jup.png',
      twitterHandle: 'JupiterExchange', website: 'https://jup.ag', telegram: 'jupchat', discord: 'https://discord.gg/jup',
      socials: [{ label: 'Telegram', url: 'https://t.me/jupchat' }, { label: 'Discord', url: 'https://discord.gg/jup' }],
    },
    created: { at: '2026-12-03T06:00:00Z', source: 'chain' },
  });
  assert.equal(shown.links.filter(link => link.kind === 'telegram').length, 1);
  assert.equal(shown.links.find(link => link.kind === 'x').href, 'https://x.com/JupiterExchange');
  assert.equal(shown.links.find(link => link.kind === 'website').href, 'https://jup.ag/');
  assert.equal(shown.links.find(link => link.kind === 'telegram').href, 'https://t.me/jupchat');
  assert.equal(shown.links.find(link => link.kind === 'discord').href, 'https://discord.gg/jup');
  assert.equal(shown.facts.find(fact => fact.id === 'age').value, '6h');
  assert.equal(shown.credits.filter(row => row.group === 'identity').some(row => row.label === 'CoinGecko Pro'), true);
  assert.equal(shown.credits.filter(row => row.group === 'account').some(row => row.label === 'on-chain via Solana RPC'), true);
  assert.equal(shown.credits.filter(row => row.group === 'links').some(row => row.label === 'CoinGecko Pro'), true);
  const graduated = mintHeader({ mint, chain, now, info: { kind: 'info', name: 'Jupiter' }, created: { at: '2026-12-03T01:00:00Z', source: 'info' } });
  assert.equal(graduated.facts.find(fact => fact.id === 'age'), undefined);
});

test('header credits the tier that answered and detects Token-2022 authorities and supply', () => {
  const pro = mintHeader({ mint, chain, info: { kind: 'info', plan: 'pro', name: 'Jupiter', symbol: 'JUP' }, now });
  assert.equal(pro.credits.find(row => row.id === 'info').label, 'CoinGecko Pro');
  assert.equal(pro.credits.find(row => row.id === 'info').href, 'https://www.coingecko.com/en/api');
  const terminal = mintHeader({ mint, chain: null, info: { kind: 'info', plan: 'geckoterminal', tier: 'geckoterminal', name: 'Jupiter' }, now });
  assert.equal(terminal.credits[0].label, 'public GeckoTerminal');
  assert.equal(terminal.credits[0].href, 'https://www.geckoterminal.com');
  assert.equal(terminal.facts.length, 0);
  const down = mintHeader({ mint, chain: { unavailable: true }, info: { kind: 'unavailable' }, now });
  assert.deepEqual(down.notices, ['source unavailable', 'source unavailable']);
  assert.equal(down.facts.length, 0);
  const token2022 = mintHeader({
    mint, now,
    chain: { program: 'token-2022', decimals: 6, supply: '1000000', mintAuthority: mint, freezeAuthority: null },
  });
  assert.equal(token2022.facts.find(fact => fact.id === 'program').value, 'Token-2022');
  assert.equal(token2022.facts.find(fact => fact.id === 'mint').value, 'Present');
  assert.equal(token2022.facts.find(fact => fact.id === 'freeze').value, 'Revoked');
  assert.equal(token2022.facts.find(fact => fact.id === 'supply').value, '1');
  assert.equal(token2022.facts.find(fact => fact.id === 'decimals').value, '6');
  assert.equal(adjustSupply('123456789', 6), '123.456789');
  const placeholder = mintHeader({
    mint, now, chain,
    info: { kind: 'info', plan: 'geckoterminal', name: 'Jupiter', imageUrl: 'https://assets.geckoterminal.com/missing.png' },
  });
  assert.equal(placeholder.imageUrl, null);
});

test('status mapping, tiny prices, and implausible liquidity', () => {
  assert.equal(readoutTone({ id: 'mint', value: 'Revoked' }), 'green');
  assert.equal(readoutTone({ id: 'mint', value: 'Present', alert: true, expected: true }), 'amber');
  assert.equal(readoutTone({ id: 'freeze', value: 'Present', alert: true }), 'red');
  assert.equal(readoutTone({ id: 'mint', value: null }), 'grey');
  assert.equal(readoutTone({ id: 'top10', value: '64.63%' }), 'grey');
  assert.equal(readoutTone({ id: 'holders', value: '825,272' }), 'grey');
  assert.equal(readoutTone({ id: 'creator', value: '0 JUP' }), 'grey');
  assert.equal(readoutTone({ id: 'top10', value: '64.63%', alert: true }), 'red');
  assert.equal(readoutTone({ id: 'lp', value: 'burned', status: 'burned' }), 'green');
  assert.equal(readoutTone({ id: 'lp', value: 'locked', status: 'locked' }), 'green');
  assert.equal(readoutTone({ id: 'lp', value: 'withdrawn', status: 'withdrawn', alert: true }), 'red');
  assert.equal(readoutTone({ id: 'lp', value: 'Liquidity positions are NFTs; not checked', status: 'not-verified' }), 'grey');
  assert.equal(readoutTone({ id: 'token2022', value: 'None in the mint account' }), 'green');
  assert.equal(readoutTone({ id: 'token2022', value: '1 flag', alert: true }), 'red');
  assert.equal(readoutTone({ id: 'token2022', value: '1 flag', alert: true, expected: true }), 'amber');
  assert.equal(readoutTone({ level: 'watch', title: 'A watch item' }), 'amber');
  assert.equal(formatTokenPrice(0), null);
  assert.equal(formatTokenPrice(-1), null);
  assert.equal(formatTokenPrice(Number.NaN), null);
  assert.equal(formatTokenPrice(Number.POSITIVE_INFINITY), null);
  assert.equal(formatTokenPrice(0.00000208), '$0.0₅208');
  assert.equal(formatTokenPrice(2e-8), '$0.0₇2');
  assert.equal(formatTokenPrice(1e-7), '$0.0₆1');
  assert.equal(formatTokenPrice(0.5), '$0.50');
  assert.equal(formatTokenPrice(0.22563), '$0.2256');
  assert.equal(formatTokenPrice(0.99746), '$0.9975');
  assert.equal(formatTokenPrice(1), '$1.00');
  assert.equal(formatCompactCount(1435), '1,435');
  assert.equal(formatCompactCount(9635874), '9.6M');
  assert.equal(formatCompactCount(1e20), null);
  assert.equal(formatCompactUsd(1e20), '$1T');
  assert.equal((formatCompactUsd(1e20) || '').length < 8, true);
  assert.equal(formatTokenPrice(0.99746).includes('$1.00'), false);
  for (const sample of [0.00000208, 0.22563, 0.99746, 1, 1500]) {
    const shown = formatTokenPrice(sample);
    assert.equal(shown == null || /e/i.test(shown), shown == null);
  }
  assert.equal(liquidityImplausible(900_000, 0), true);
  assert.equal(liquidityImplausible(50_000_000, 30_000), true);
  assert.equal(liquidityImplausible(9_560_000_000, 116_000), true);
  assert.equal(liquidityImplausible(1_000_000, 2_000_000), false);
  assert.equal(liquidityImplausible(100, null), false);
  assert.equal(allowlistedQuote('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'), true);
  const fake = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  const flagged = flagPools([
    { pool: 'allow', liquidityUsd: 100_000, volumeUsd: 80_000, quoteMint: 'So11111111111111111111111111111111111111112' },
    { pool: 'fake', liquidityUsd: 900_000, volumeUsd: 0, quoteMint: fake },
  ]);
  assert.equal(flagged.find(row => row.pool === 'fake').flagged, true);
  assert.equal(flagged.find(row => row.pool === 'allow').flagged, false);
  assert.equal(claimStatus('lp-burned', { lp: { status: 'not-verified', reason: 'not decoded' } }), 'unchecked');
  assert.equal(claimStatus('lp-burned', { lp: { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked' } }), 'unchecked');
  assert.equal(claimStatus('lp-burned', { lp: { reason: 'This pool program is not decoded for an LP mint.' } }), 'unchecked');
  assert.equal(claimStatus('lp-burned', { lp: { status: 'burned', reason: 'LP mint supply is zero.' } }), 'match');
  assert.equal(claimStatus('lp-burned', { lp: { status: 'withdrawable', reason: 'A wallet holds the LP.' } }), 'mismatch');
});

test('red pill count matches the reading concern count and the share card', () => {
  const href = 'https://solscan.io/account/' + mint;
  const facts = [
    { title: 'Mint authority is active', alert: true, expected: false, href, source: 'Solana mint account', slot: 4 },
    { title: 'Freeze authority is active', alert: true, expected: false, href, source: 'Solana mint account', slot: 4 },
    { title: 'A transfer hook is configured', alert: true, expected: false, href, source: 'Solana mint account', slot: 4 },
    { title: 'A transfer fee is configured', alert: true, expected: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-largest', title: 'One token account holds 52.00% of the reported supply', alert: true, expected: false, href, source: 'Solana largest token accounts', slot: 4 },
    { title: 'Top 10 token accounts hold 64.63% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
  ];
  const lp = { status: 'withdrawn', reason: 'Liquidity withdrawn.', href, slot: 4 };
  const rows = readingFacts({ facts, lp });
  const concerns = rows.filter(row => row.alert && !row.expected);
  const redFacts = rows.filter(row => readoutTone(row) === 'red');
  assert.equal(redFacts.length, concerns.length);
  const cells = safetyCells({ facts, lp, checked: true, recent: false, holderCount: 12, symbol: 'JUP' });
  assert.equal(toneCounts(cells).red, concerns.length);
  assert.equal(readoutTone(cells.find(cell => cell.id === 'top10')), 'red');
  assert.equal(cells.find(cell => cell.id === 'top10').onChain, true);
  assert.equal(readoutTone(cells.find(cell => cell.id === 'largest')), 'red');
  assert.equal(cells.some(cell => cell.id === 'holders'), false);
  assert.equal(cells.filter(cell => cell.id === 'token2022').length, 1);
  assert.equal(readoutTone(cells.find(cell => cell.id === 'token2022')), 'red');
  assert.match(cells.find(cell => cell.id === 'token2022').value, /transfer hook/i);
  assert.match(cells.find(cell => cell.id === 'token2022').value, /transfer fee/i);
  assert.equal(readoutTone(cells.find(cell => cell.id === 'lp')), 'red');
  const lines = mintShareLines({ facts, lp }).join('\n');
  assert.match(lines, /HIGH CONCERN/);
  assert.match(plainReading(rows).headline, /High concern/);
  const expected = [
    { title: 'Mint authority is active, which is expected for USDC', alert: true, expected: true, href, source: 'Solana mint account', slot: 4 },
    { title: 'Freeze authority is active, which is expected for USDC', alert: true, expected: true, href, source: 'Solana mint account', slot: 4 },
  ];
  const burned = { status: 'burned', reason: 'LP mint supply is zero.', href, slot: 4 };
  const quiet = readingFacts({ facts: expected, lp: burned });
  assert.equal(quiet.filter(row => readoutTone(row) === 'red').length, 0);
  assert.equal(toneCounts(safetyCells({ facts: expected, lp: burned, checked: true, recent: false })).red, 0);
  assert.match(mintShareLines({ facts: expected, lp: burned }).join('\n'), /ISSUER-CONTROLLED/);
  const quietFacts = [{ title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 }];
  const nft = { status: 'not-verified', reason: 'Liquidity positions are NFTs; not checked', href };
  const clean = plainReading(readingFacts({ facts: quietFacts, lp: nft }));
  assert.equal(pageHeadline(clean.headline, nft), 'No major flags found in checked evidence');
  assert.equal(readoutTone(safetyCells({ facts: quietFacts, lp: nft, checked: true, recent: false }).find(cell => cell.id === 'lp')), 'grey');
  const unavailable = { unavailable: 'source unavailable', href };
  assert.equal(pageHeadline('No major flags found in checked evidence', unavailable), 'Not enough evidence · LP not checked');
  assert.equal(readoutTone(safetyCells({ facts: quietFacts, lp: unavailable, checked: true, recent: false }).find(cell => cell.id === 'lp')), 'grey');
  assert.equal(pageHeadline('High concern', nft), 'High concern');
  assert.equal(pageHeadline('No major flags found in checked evidence', burned), 'No major flags found in checked evidence');
  assert.equal(pageHeadline('No major flags found in checked evidence', undefined), 'Not enough evidence · LP not checked');
  assert.equal(pageHeadline('High concern', undefined), 'High concern');
  const lpStates = [undefined, null, unavailable];
  for (const lp of lpStates) {
    const headline = pageHeadline('No major flags found in checked evidence', lp);
    const pill = verdictPresentation(headline);
    assert.equal(headline.startsWith('Not enough evidence'), true);
    assert.equal(pill.tone, 'idle');
    assert.equal(pill.label, 'Not checked');
    assert.equal(pill.hideSentence, true);
  }
  const headlines = [
    'Not enough evidence',
    'Not enough evidence · LP not checked',
    'High concern',
    'Some concerns',
    'Issuer-controlled token: expected issuer powers shown',
    'No major flags found in checked evidence',
    'Reading finalized Solana data…',
  ];
  for (const headline of headlines) {
    const pill = verdictPresentation(headline);
    if (pill.tone === 'safe') assert.match(headline, /^No major flags found in checked evidence/);
    if (headline.startsWith('Not enough evidence')) {
      assert.equal(pill.label, 'Not checked');
      assert.equal(pill.tone, 'idle');
    }
    assert.equal(pill.tone === 'safe' && !headline.startsWith('No major flags'), false);
  }
  assert.equal(verdictPresentation('No major flags found in checked evidence').label, 'Clean');
  assert.equal(verdictPresentation('Some concerns').tone, 'risk');
  assert.equal(verdictPresentation('Issuer-controlled token: expected issuer powers shown').tone, 'watch');
  const lpHero = plainReading([{ title: '62% of the LP can be withdrawn by one wallet', status: 'withdrawable', href }]);
  assert.equal(lpHero.heroFigure.value, '62');
  assert.equal(lpHero.heroFigure.unit, '%');
  assert.equal(lpHero.heroFigure.tone, 'risk');
  const live = plainReading([{ title: 'Mint authority is active', alert: true, href }]);
  assert.equal(live.heroFigure.value, 'Live');
  assert.equal(live.heroFigure.tone, 'risk');
  const top = plainReading([{ title: 'Top 10 token accounts hold 64.63% of mint supply', alert: true, href }]);
  assert.equal(top.heroFigure.value, '64.63');
  assert.equal(top.heroFigure.unit, '%');
  assert.equal(top.heroFigure.tone, 'risk');
  const quietTop = plainReading([{ title: 'Top 10 token accounts hold 64.63% of mint supply', alert: false, href }]);
  assert.equal(quietTop.heroFigure.value, null);
  assert.equal(designTone({ id: 'top10', value: '64.63%' }), 'idle');
  const clear = plainReading([{ title: 'No mint or freeze authority is set', alert: false, href }]);
  assert.equal(clear.heroFigure.value, null);
  assert.equal(clear.heroFigure.sentence, 'Nothing concerning in what we checked');
  assert.equal(clear.heroFigure.tone, 'safe');
  assert.equal(toneLabel({ id: 'holders', value: '12' }), 'Info');
  assert.equal(heroFigure([], 'Not enough evidence').value, null);
  assert.equal(heroFigure([], 'Not enough evidence').sentence, null);
  const missingLp = mintShareLines({ facts: quietFacts });
  assert.match(missingLp.join('\n'), /NOT ENOUGH EVIDENCE/);
  assert.match(missingLp.join('\n'), /LP NOT CHECKED/);
});
