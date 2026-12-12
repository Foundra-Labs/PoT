import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Keypair } from '@solana/web3.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { CLUSTER_CONCERN_SUPPLY_SHARE, CLUSTER_MIN_HOLDERS, CLUSTER_RELATIVE_BAND, clusterAsOfLabel, holderClusterFact, holderIsExcluded } from '../lib/proof/holder-cluster.mjs';
import { classifyLargestSample, loadHolderExclusions } from '../lib/proof/holder-sample.mjs';
import { classifyHolderOwner } from '../lib/proof/holder-map.mjs';
import { holderFactsFromCoinGecko, quickMintCheck, visibleMintFact } from '../lib/proof/mint-quick-check.mjs';
import { presentHero, readoutTone } from '../lib/proof/readout.mjs';
import { plainReading } from '../lib/proof/scanner-summary.mjs';
import { alignVerdict, safetyCells, verdictPresentation } from '../lib/proof/token-page.mjs';
import { pumpBondingCurve } from '../lib/proof/supply-read.mjs';

const mint = 'So11111111111111111111111111111111111111112';
const system = '11111111111111111111111111111111';
const burn = '1nc1nerator11111111111111111111111111111111';
const raydium = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const poolAuthority = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
const pump = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const now = () => Date.UTC(2026, 11, 2);
const asOf = '2026-12-02T00:00:00.000Z';
const asOfLabel = '00:00 UTC';
const key = () => Keypair.generate().publicKey.toBase58();
const href = address => 'https://solscan.io/account/' + address;
const byAddress = list => [...list].sort((a, b) => a.localeCompare(b)).map(href);

const withMint = (info = {}) => ({
  context: { slot: 123 },
  value: {
    owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: null, supply: '10000', ...info } } },
  },
});
const holders = rows => ({ context: { slot: 123 }, value: rows });
const readOf = (account, largest) => method => Promise.resolve(method === 'getAccountInfo' ? account : largest);

function bandFact(rows, supply = 10000n) {
  return holderClusterFact(rows, {
    supply,
    source: 'Solana token holders',
    slot: 123,
    asOf,
    sampleSize: Array.isArray(rows) ? rows.length : 0,
    provenance: 'Balances and mint supply are from the same finalized slot. Known program, LP, and burn accounts are excluded.',
  });
}

test('thresholds stay the named cluster band', () => {
  assert.equal(CLUSTER_MIN_HOLDERS, 3);
  assert.equal(CLUSTER_RELATIVE_BAND, 0.01);
  assert.equal(CLUSTER_CONCERN_SUPPLY_SHARE, 0.10);
});

test('a clear cluster reports its size, combined supply share, and an account link for each holder', () => {
  const [a, b, c, d] = [key(), key(), key(), key()];
  const fact = bandFact([
    { address: a, amount: 400n },
    { address: c, amount: 400n },
    { address: b, amount: 400n },
    { address: d, amount: 500n },
  ]);
  assert.equal(fact.level, 'concern');
  assert.equal(fact.alert, true);
  assert.equal(clusterAsOfLabel(asOf), asOfLabel);
  assert.equal(fact.title, '3 of 4 sampled accounts hold 12.00% of supply in balances within 1% of each other as of ' + asOfLabel);
  assert.match(fact.detail, /3 of 4 sampled accounts/);
  assert.match(fact.detail, /as of 00:00 UTC/);
  assert.equal(fact.asOf, asOf);
  assert.doesNotMatch(fact.title, /T00:00/);
  assert.doesNotMatch(fact.title + fact.detail, /exchange/);
  assert.match(fact.detail, /12\.00%/);
  assert.deepEqual(fact.links, byAddress([a, b, c]));
  assert.equal(fact.href, fact.links[0]);
  assert.equal(fact.links.includes(href(d)), false);
  assert.equal(visibleMintFact(fact), true);
  assert.equal(fact.slot, 123);
});

test('a pair and a band just over 1% do not flag', () => {
  const [a, b, c] = [key(), key(), key()];
  assert.equal(bandFact([{ address: a, amount: 1000n }, { address: b, amount: 1000n }]), null);
  const edge = bandFact([
    { address: a, amount: 1000n },
    { address: b, amount: 1000n },
    { address: c, amount: 1010n },
  ]);
  assert.equal(edge.title, '3 of 3 sampled accounts hold 30.10% of supply in balances within 1% of each other as of ' + asOfLabel);
  assert.equal(bandFact([
    { address: a, amount: 1000n },
    { address: b, amount: 1000n },
    { address: c, amount: 1011n },
  ]), null);
});

test('program, LP, and burn accounts stay out of the cluster', () => {
  const wallets = [key(), key(), key()];
  const [lp, burned] = [key(), key()];
  assert.equal(holderIsExcluded({ type: 'vault' }), true);
  assert.equal(holderIsExcluded({ type: 'pda', programOwned: true }), true);
  assert.equal(holderIsExcluded({ owner: burn }), true);
  assert.equal(holderIsExcluded({ address: burn }), true);
  assert.equal(holderIsExcluded({ type: 'wallet', label: 'system-account' }), false);
  const mixed = bandFact([
    ...wallets.map(address => ({ address, amount: 400n, type: 'wallet' })),
    { address: lp, amount: 400n, type: 'vault' },
    { address: burned, amount: 400n, owner: burn },
  ]);
  assert.equal(mixed.links.length, 3);
  assert.deepEqual(mixed.links, byAddress(wallets));
  assert.match(mixed.title, /^3 of 5 sampled accounts/);
  assert.equal(bandFact([
    { address: lp, amount: 400n, type: 'vault' },
    { address: burned, amount: 400n, label: 'burn' },
    { address: key(), amount: 400n, programOwned: true },
  ]), null);
});

test('unverified rows never cluster', () => {
  const unverified = [key(), key(), key()].map(address => ({ address, amount: 400n, type: 'unverified' }));
  assert.equal(holderIsExcluded(unverified[0]), true);
  assert.equal(bandFact(unverified), null);
  const wallets = [key(), key(), key()];
  const fact = bandFact([
    ...wallets.map(address => ({ address, amount: 400n, type: 'wallet' })),
    ...unverified,
  ]);
  assert.deepEqual(fact.links, byAddress(wallets));
  assert.match(fact.title, /^3 of 6 sampled accounts/);
});

test('an exchange-like owner is excluded only when the existing classification marks it', () => {
  const owner = key();
  const account = key();
  const unmarked = classifyHolderOwner({ read: true, accountOwner: system, label: null, address: owner });
  assert.equal(unmarked.type, 'wallet');
  const program = classifyHolderOwner({ read: true, accountOwner: system, label: null, address: system });
  assert.notEqual(program.type, 'wallet');
  assert.notEqual(program.label, 'Wallet');
  assert.equal(holderIsExcluded({ address: account, owner, programOwned: false, label: 'Binance', type: unmarked.type }), false);
  const marked = classifyHolderOwner({ read: true, accountOwner: system, label: 'Binance', address: owner });
  assert.equal(marked.type, 'exchange');
  assert.equal(holderIsExcluded({ address: account, owner, type: marked.type, label: marked.label }), true);
  const wallets = [key(), key(), key()];
  const lookalike = key();
  const kept = bandFact([
    ...wallets.map(address => ({ address, amount: 400n, type: 'wallet' })),
    { address: lookalike, amount: 400n, type: 'wallet', label: 'Binance' },
  ]);
  assert.equal(kept.links.length, 4);
  assert.equal(kept.links.includes(href(lookalike)), true);
  const dropped = bandFact([
    ...wallets.map(address => ({ address, amount: 400n, type: 'wallet' })),
    { address: lookalike, amount: 400n, type: marked.type, label: marked.label },
  ]);
  assert.equal(dropped.links.includes(href(lookalike)), false);
  assert.equal(dropped.links.length, 3);
});

test('owner classification uses the existing program, LP, and burn labels', () => {
  const tokenAccounts = [key(), key(), key(), key(), key()];
  const wallets = [key(), key()];
  const curve = pumpBondingCurve(mint);
  const owners = [wallets[0], wallets[1], poolAuthority, curve, burn];
  const programs = [system, system, system, pump, system];
  const sample = classifyLargestSample(mint, tokenAccounts, {
    context: { slot: 9 },
    value: owners.map(owner => ({ data: { parsed: { info: { owner, mint } } } })),
  }, {
    context: { slot: 9 },
    value: programs.map(owner => ({ owner })),
  });
  assert.deepEqual(sample.rows.map(row => row.excluded), [false, false, true, true, true]);
  assert.equal(classifyLargestSample(mint, tokenAccounts, {
    context: { slot: 9 },
    value: owners.map(owner => ({ data: { parsed: { info: { owner, mint } } } })),
  }, {
    context: { slot: 10 },
    value: programs.map(owner => ({ owner })),
  }), null);
});

test('a modest cluster is a watch and a cluster over 10% of supply is a concern', () => {
  const wallets = [key(), key(), key()];
  const watch = bandFact(wallets.map(address => ({ address, amount: 300n })));
  const concern = bandFact(wallets.map(address => ({ address, amount: 400n })));
  const exact = bandFact([
    { address: wallets[0], amount: 333n },
    { address: wallets[1], amount: 333n },
    { address: wallets[2], amount: 334n },
  ]);
  assert.equal(watch.level, 'watch');
  assert.equal(watch.alert, false);
  assert.match(watch.title, /9\.00%/);
  assert.equal(exact.level, 'watch');
  assert.match(exact.title, /10\.00%/);
  assert.equal(concern.level, 'concern');
  assert.equal(concern.alert, true);
  for (const fact of [watch, concern]) {
    const reading = plainReading([
      { title: 'No mint or freeze authority is set', alert: false, href: href(mint), source: 'Solana mint account', slot: 123 },
      fact,
    ]);
    const aligned = alignVerdict(reading.headline, [], { status: 'burned', href: href(mint) });
    const hero = presentHero(reading.heroFigure, aligned.headline, aligned.failedCount);
    assert.equal(reading.headline, 'Some concerns');
    assert.equal(aligned.pill.tone, verdictPresentation(reading.headline).tone);
    assert.notEqual(aligned.pill.tone, 'safe');
    assert.notEqual(aligned.pill.label, 'Clean');
    assert.equal(hero.tone, fact.level === 'concern' ? 'risk' : 'watch');
    assert.notEqual(hero.tone, 'safe');
    assert.notEqual(readoutTone(fact), 'green');
    const reason = reading.reasons.find(row => row.title === fact.title);
    assert.equal(reason.links.length, 3);
    assert.equal(reason.tone, fact.level === 'concern' ? 'risk' : 'watch');
    const alone = plainReading([fact]);
    assert.notEqual(verdictPresentation(alone.headline).label, 'Clean');
    assert.notEqual(alone.heroFigure.tone, 'safe');
  }
});

test('missing holder data emits no cluster fact and stays unchecked', async () => {
  assert.equal(bandFact(null), null);
  assert.equal(bandFact([]), null);
  assert.equal(holderClusterFact([{ address: key(), amount: 1n }], { supply: 0n, source: 'Solana token holders', provenance: 'x' }), null);
  const missed = await quickMintCheck(mint, method => method === 'getAccountInfo'
    ? Promise.resolve(withMint()) : Promise.reject(new Error('provider unavailable')), now);
  assert.equal(missed.facts.some(fact => fact.id === 'holder-cluster' || /within 1%/.test(fact.title)), false);
  assert.match(missed.coverage[0], /holder balance was not available/);
  const top = safetyCells({ facts: missed.facts, checked: true, recent: false }).find(cell => cell.id === 'top10');
  assert.equal(top.gap, 'failed');
  let classified = 0;
  const mismatched = await quickMintCheck(mint, readOf(withMint(), { context: { slot: 124 }, value: [
    { address: key(), amount: '400' }, { address: key(), amount: '400' }, { address: key(), amount: '400' },
  ] }), now, { classifyHolders: async () => { classified += 1; return { rows: [] }; } });
  assert.equal(classified, 0);
  assert.equal(mismatched.facts.some(fact => fact.id === 'holder-cluster'), false);
});

test('the quick check flags a classified same-slot cluster and skips it when classification is missing', async () => {
  const wallets = [key(), key(), key()].sort((a, b) => a.localeCompare(b));
  const burned = key();
  const rows = [...wallets, burned].map(address => ({ address, amount: '400' }));
  let seenSlot = 0;
  const flagged = await quickMintCheck(mint, readOf(withMint(), holders(rows)), now, {
    classifyHolders: async (addresses, holderSlot) => {
      seenSlot = holderSlot;
      assert.deepEqual(addresses, rows.map(row => row.address));
      return { rows: addresses.map(address => ({ address, excluded: address === burned })) };
    },
  });
  const fact = flagged.facts.find(row => row.id === 'holder-cluster');
  assert.equal(seenSlot, 123);
  assert.equal(fact.slot, 123);
  assert.equal(fact.level, 'concern');
  assert.equal(fact.title, '3 of 4 sampled accounts hold 12.00% of supply in balances within 1% of each other as of ' + asOfLabel);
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
  const html = renderToStaticMarkup(createElement(View, {
    name: '', symbol: '', imageUrl: null, initials: '', figures: [],
    headline: 'Some concerns', verdictTone: 'risk', verdictLabel: 'Some concerns',
    reasons: [{ title: fact.title, href: fact.href, links: fact.links, asOf: fact.asOf, tone: 'risk', proof: 'evidence' }],
    advice: '', cells: [], apiOn: false, onToggle: () => {}, disagreements: [], gt: null,
  }));
  assert.match(html, /<time dateTime="2026-12-02T00:00:00\.000Z" title="2026-12-02T00:00:00\.000Z">00:00 UTC<\/time>/);
  assert.doesNotMatch(fact.title + fact.detail, /exchange|top holders/);
  assert.deepEqual(fact.links, wallets.map(href));
  assert.equal(visibleMintFact(fact), true);
  const unclassified = await quickMintCheck(mint, readOf(withMint(), holders(rows)), now);
  assert.equal(unclassified.facts.some(row => row.id === 'holder-cluster'), false);

  const quiet = await quickMintCheck('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', method => (
    method === 'getAccountInfo' ? Promise.resolve(withMint()) : Promise.reject(new Error('largest unavailable'))
  ), now, {
    holderFallback: async () => ({
      kind: 'holders',
      tier: 'coingecko',
      attribution: 'Data by CoinGecko API',
      endpoint: '/onchain/networks/solana/tokens/jup/top_holders',
      fetchedAt: asOf,
      rows: [
        ...wallets.map(address => ({ address, percent: 3, type: 'wallet' })),
        { address: burned, percent: 3, type: 'exchange', label: 'Binance' },
      ],
    }),
  });
  assert.equal(quiet.facts.some(row => row.id === 'holder-cluster' || /sampled accounts hold/.test(row.title)), false);
  assert.equal(quiet.facts.some(row => row.id === 'holder-largest'), true);
  const listedOnly = holderFactsFromCoinGecko(mint, {
    kind: 'holders',
    tier: 'coingecko',
    rows: wallets.map(address => ({ address, percent: 10, type: 'wallet' })),
  });
  assert.equal(listedOnly.some(row => row.id === 'holder-cluster'), false);
  assert.equal(holderFactsFromCoinGecko(mint, { kind: 'holders', rows: [] }), null);

  const owners = wallets.map(owner => ({ data: { parsed: { info: { owner, mint } } } }));
  const programs = wallets.map(() => ({ owner: system }));
  const sequenced = (programSlot) => {
    let calls = 0;
    return async (method, params) => {
      calls += 1;
      assert.equal(method, 'getMultipleAccounts');
      assert.equal(params[1].commitment, 'finalized');
      return calls === 1
        ? { context: { slot: 123 }, value: owners }
        : { context: { slot: programSlot }, value: programs };
    };
  };
  const same = await loadHolderExclusions(sequenced(123), mint, wallets, 123);
  assert.deepEqual(same.rows.map(row => row.excluded), [false, false, false]);
  const drifted = await loadHolderExclusions(sequenced(124), mint, wallets, 123);
  assert.equal(drifted, null);
  const route = readFileSync(new URL('../app/api/mint-quick-check/route.ts', import.meta.url), 'utf8');
  assert.match(route, /classifyHolders:/);
  assert.match(route, /loadHolderExclusions/);
});
