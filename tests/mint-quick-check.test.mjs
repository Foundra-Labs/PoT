import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createQuickMintReadCache, HOLDER_FALLBACK_MS, holderFactsFromCoinGecko, isMintAddress, mintQuickSearchUrl, quickMintCheck, readUntilMintAccount, visibleMintFact } from '../lib/proof/mint-quick-check.mjs';
import { plainReading } from '../lib/proof/scanner-summary.mjs';
import { readoutTone, toneLabel } from '../lib/proof/readout.mjs';
import { safetyCells } from '../lib/proof/token-page.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';

const mint = 'So11111111111111111111111111111111111111112';
const account = '11111111111111111111111111111111';
const holder = 'SysvarRent111111111111111111111111111111111';
const now = () => Date.UTC(2026, 11, 2);
const withMint = (info = {}) => ({
  context: { slot: 123 },
  value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: null, supply: '10000', ...info } } } },
});
const withHolders = (slot = 123) => ({ context: { slot }, value: [{ address: account, amount: '100' }, { address: holder, amount: '5200' }] });
const fixture = (a, h) => method => Promise.resolve(method === 'getAccountInfo' ? a : h);

test('validates an exact address and only allows GET without a wallet', () => {
  assert.equal(isMintAddress(mint), true);
  for (const value of ['SOL', '0'.repeat(32), '1'.repeat(44), mint + '1', null]) assert.equal(isMintAddress(value), false);
  assert.equal(workspaceGate('/api/mint-quick-check', 'GET', new URLSearchParams()), null);
  assert.equal(workspaceGate('/api/mint-quick-check', 'POST', new URLSearchParams()), 'full');
});

test('new search clears only its mint navigation state and retains other exact URL fields', () => {
  const unrelated = '?api=1&campaign=two%20words&campaign=again';
  const hash = '#evidence%20section';
  const url = (pathname, search = '', fragment = hash) => ({ pathname, search, hash: fragment });
  assert.equal(mintQuickSearchUrl(url('/', unrelated + '&mint=' + mint + '&%6Dint=stale')), '/' + unrelated + hash);
  assert.equal(mintQuickSearchUrl(url('/t/' + mint, '?mint=stale&api=1')), '/?api=1' + hash);
  assert.equal(mintQuickSearchUrl(url('/public-alpha', '?mint=' + mint)), '/public-alpha' + hash);
  assert.equal(mintQuickSearchUrl(url('/t/not-a-mint', '?mint=unrelated')), '/t/not-a-mint?mint=unrelated' + hash);
  assert.equal(mintQuickSearchUrl(url('/t/' + mint + '/other', '?mint=unrelated')), '/t/' + mint + '/other?mint=unrelated' + hash);
  assert.equal(mintQuickSearchUrl(url('/', unrelated), mint), '/' + unrelated + '&mint=' + mint + hash);
});

test('reads a finalized mint and holder sample at one slot, with separate source links', async () => {
  const called = [];
  const result = await quickMintCheck(mint, (method, args) => {
    called.push(method);
    assert.equal(args[0], mint);
    assert.equal(args[1].commitment, 'finalized');
    return fixture(withMint({ freezeAuthority: account }), withHolders())(method);
  }, now);
  assert.deepEqual(called, ['getAccountInfo', 'getTokenLargestAccounts']);
  assert.equal(result.kind, 'checked');
  assert.equal(result.checkedAt, '2026-12-02T00:00:00.000Z');
  assert.equal(result.facts[0].alert, false);
  assert.equal(result.facts[0].title, 'Freeze authority is active, which is expected for wSOL');
  assert.match(result.facts[0].detail, /allowlist: canonical wrapped SOL mint/);
  assert.equal(result.facts[0].href, 'https://solscan.io/account/' + mint);
  assert.equal(result.facts[0].slot, 123);
  assert.match(result.facts[1].title, /52\.00%/);
  assert.match(result.facts[1].detail, /pool or program account/);
  assert.equal(result.facts[1].href, 'https://solscan.io/account/' + holder);
  assert.equal(result.facts[1].slot, 123);
});

test('partial coverage is shown and revocation is not represented as safety', async () => {
  const result = await quickMintCheck(mint, method => method === 'getAccountInfo'
    ? Promise.resolve(withMint()) : Promise.reject(new Error('provider unavailable')), now);
  assert.equal(result.kind, 'checked');
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].alert, false);
  assert.match(result.facts[0].detail, /not a finding that the token is safe/);
  assert.match(result.coverage[0], /holder balance was not available/);
});

test('valid address with no account, another account type, and failed data are different', async () => {
  const missing = { context: { slot: 123 }, value: null };
  const notMint = { context: { slot: 123 }, value: { owner: account } };
  for (const [input, expected] of [[missing, 'missing'], [notMint, 'not-mint'], [null, 'unavailable'], [withMint({freezeAuthority: undefined}), 'unavailable']]) {
    const result = await quickMintCheck(mint, fixture(input, withHolders()), now);
    assert.equal(result.kind, expected);
    assert.equal(result.facts, undefined);
  }
});

test('recognizes a configured Token-2022 fee and ignores a null authority', async () => {
  const foreign = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const active = withMint({ extensions: [{ extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 50, maximumFee: '1' }, transferFeeConfigAuthority: null } }] });
  active.value.owner = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const result = await quickMintCheck(foreign, fixture(active, {context:{slot:123},value:[{address:holder,amount:'10001'}]}), now);
  assert.equal(result.facts[0].title, 'A transfer fee is configured');
  assert.equal(result.facts[0].alert, true);
  const unset = withMint({ extensions: [
    { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 0, maximumFee: '0' }, transferFeeConfigAuthority: null, withdrawWithheldAuthority: null } },
    { extension: 'mintCloseAuthority', state: { closeAuthority: null } },
    { extension: 'permanentDelegate', state: { delegate: null } },
    { extension: 'transferHook', state: { programId: null, authority: null } },
    { extension: 'pausableConfig', state: { authority: null, paused: false } },
    { extension: 'confidentialTransferMint', state: { authority: null } },
  ] });
  unset.value.owner = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const quiet = await quickMintCheck(foreign, fixture(unset, withHolders()), now, { includeHolders: false });
  assert.equal(quiet.facts.some(fact => fact.alert), false);
  const hook = withMint({ extensions: [{ extension: 'transferHook', state: { authority: account, programId: null } }] });
  hook.value.owner = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const hooked = await quickMintCheck(foreign, fixture(hook, withHolders()), now, { includeHolders: false });
  assert.equal(hooked.facts.some(fact => fact.alert && fact.title === 'A transfer hook is configured'), true);
});


test('public mint-only check never waits on largest-account RPC', async () => {
  const methods = [];
  const result = await quickMintCheck(mint, async method => {
    methods.push(method);
    assert.equal(method, 'getAccountInfo');
    return withMint({ freezeAuthority: account });
  }, now, { includeHolders: false });
  assert.deepEqual(methods, ['getAccountInfo']);
  assert.equal(result.kind, 'checked');
  assert.match(result.coverage[0], /not included/);
});

test('public reads coalesce; recent successful observations expire and outages are not cached', async () => {
  let time = 0, calls = 0;
  const read = createQuickMintReadCache(() => time, 100, 2);
  let release;
  const delayed = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const left = read(mint, delayed);
  const right = read(mint, async () => { throw Error('repeat should not read again'); });
  await Promise.resolve();
  const ok = {kind:'checked', checkedAt:'original'};
  release(ok);
  assert.deepEqual(await Promise.all([left,right]), [ok,ok]);
  assert.equal(calls,1);
  time = 99;
  assert.equal(await read(mint, async () => { throw Error('fresh cache should not read again'); }),ok);
  time = 100;
  assert.deepEqual(await read(mint, async () => ({kind:'unavailable'})), {kind:'unavailable'});
  const fresh = {kind:'checked', checkedAt:'fresh'};
  assert.equal(await read(mint, async () => fresh),fresh);
});

test('the top ten share uses exact units and excludes balances outside the top ten', async () => {
  const rows = Array.from('123456789ABC', (digit, index) => ({
    address: '1'.repeat(31) + digit,
    amount: String((index + 1) * 100),
  }));
  const result = await quickMintCheck(mint, fixture(withMint(), { context: { slot: 123 }, value: rows }), now);
  const aggregate = result.facts.find(fact => fact.source === 'Solana token holders');
  assert.equal(aggregate.title, 'Top 10 token accounts hold 75.00% of mint supply');
  assert.equal(aggregate.slot, 123);
  assert.equal(aggregate.href, 'https://solscan.io/token/' + mint + '#holders');
  assert.match(aggregate.detail, /not people or wallets/);
});

test('mixed slots cannot produce a largest-account alert or a combined share', async () => {
  const result = await quickMintCheck(mint, fixture(withMint(), withHolders(124)), now);
  assert.equal(result.kind, 'checked');
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].alert, false);
  assert.equal(result.facts[0].title, 'No mint or freeze authority is set');
  assert.match(result.coverage[0], /matching finalized slot/);
});

test('canonical USDC, BONK and WIF mint accounts stay readable, including a null from the first endpoint', async () => {
  const fixtures = JSON.parse(readFileSync(new URL('./fixtures/canonical-mints.json', import.meta.url), 'utf8'));
  for (const row of fixtures) {
    const result = await quickMintCheck(row.mint, () => Promise.resolve(row.account), now, { includeHolders: false });
    assert.equal(result.kind, 'checked', row.symbol);
    assert.equal(result.facts[0].href, 'https://solscan.io/account/' + row.mint);
    assert.equal(result.facts[0].slot, row.account.context.slot);
    assert.equal(result.facts.every(fact => fact.href && fact.slot), true);
    if (row.symbol === 'USDC') {
      assert.equal(result.facts[0].alert, false);
      assert.match(result.facts[0].detail, /Expected for USDC/);
    } else {
      assert.equal(result.facts[0].alert, false);
      assert.match(result.facts[0].title, /No mint or freeze authority/);
    }
  }
  const [usdc] = fixtures;
  let calls = 0;
  const recovered = await readUntilMintAccount(['https://rpc.a', 'https://rpc.b'], async () => {
    calls += 1;
    return calls === 1 ? { context: { slot: 1 }, value: null } : usdc.account;
  });
  assert.equal(recovered, usdc.account);
  assert.equal(calls, 2);
  const callsFor = async (impl) => {
    const seen = [];
    const value = await readUntilMintAccount(['https://rpc.a', 'https://rpc.b'], async endpoint => {
      seen.push(endpoint);
      return impl(endpoint, seen);
    });
    return { seen, value };
  };
  const allError = await callsFor(() => { throw new Error('rpc down'); });
  assert.deepEqual(allError.seen, ['https://rpc.a', 'https://rpc.b']);
  assert.equal(allError.value.unavailable, 'source unavailable');
  const errorThenNull = await callsFor(endpoint => {
    if (endpoint.endsWith('.a')) throw new Error('rpc down');
    return { context: { slot: 1 }, value: null };
  });
  assert.deepEqual(errorThenNull.seen, ['https://rpc.a', 'https://rpc.b']);
  assert.equal(errorThenNull.value.unavailable, 'source unavailable');
  const errorThenAccount = await callsFor(endpoint => {
    if (endpoint.endsWith('.a')) throw new Error('rpc down');
    return usdc.account;
  });
  assert.deepEqual(errorThenAccount.seen, ['https://rpc.a', 'https://rpc.b']);
  assert.equal(errorThenAccount.value, usdc.account);
  const surfaced = await quickMintCheck(fixtures[0].mint, async () => allError.value, now, { includeHolders: false });
  assert.equal(surfaced.kind, 'unavailable');
  assert.equal(surfaced.unavailable, 'source unavailable');
  const missing = await quickMintCheck(fixtures[0].mint, async () => ({ context: { slot: 1 }, value: null }), now, { includeHolders: false });
  assert.equal(missing.kind, 'missing');
});

test('PYUSD issuer controls and Token-2022 extensions are not a high concern', async () => {
  const pyusd = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
  const authority = 'DRXA1H9SjZPyPCEeuAWpfwk8GqVW6dZsKFAtdfpFwApX';
  const sample = withMint({
    mintAuthority: authority,
    freezeAuthority: authority,
    extensions: [
      { extension: 'mintCloseAuthority', state: { closeAuthority: authority } },
      { extension: 'permanentDelegate', state: { delegate: authority } },
      { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 0, maximumFee: 0 }, transferFeeConfigAuthority: authority, withdrawWithheldAuthority: authority } },
      { extension: 'confidentialTransferMint', state: { authority } },
      { extension: 'transferHook', state: { authority, programId: null } },
    ],
  });
  sample.value.owner = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const result = await quickMintCheck(pyusd, fixture(sample, withHolders()), now, { includeHolders: false });
  assert.equal(result.facts.some(fact => fact.alert), false);
  assert.match(result.facts[0].detail, /Expected for PYUSD/);
  const reading = plainReading(result.facts);
  assert.equal(reading.headline, 'Issuer-controlled token: expected issuer powers shown');
  assert.equal(reading.reasons.length, result.facts.length);
  assert.equal(reading.reasons.some(row => row.title.includes('permanent delegate')), true);
  assert.equal(reading.reasons.some(row => row.title.includes('transfer hook')), true);
});

test('Token-2022 extension flags include pause, freeze-by-default, close, confidential transfer and non-transferable', async () => {
  const sample = withMint({ extensions: [
    { extension: 'nonTransferable' },
    { extension: 'defaultAccountState', state: 'frozen' },
    { extension: 'mintCloseAuthority', state: { closeAuthority: account } },
    { extension: 'confidentialTransferMint', state: { authority: account } },
    { extension: 'pausableConfig', state: { authority: account, paused: false } },
    { extension: 'defaultAccountState', state: 'initialized' },
    { extension: 'mintCloseAuthority', state: { closeAuthority: null } },
  ] });
  sample.value.owner = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const foreign = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const result = await quickMintCheck(foreign, fixture(sample, withHolders()), now, { includeHolders: false });
  const titles = result.facts.map(fact => fact.title);
  for (const title of ['This mint is non-transferable', 'New token accounts start frozen', 'A mint close authority is set', 'Confidential transfer is configured', 'This mint can be paused']) {
    assert.equal(titles.includes(title), true, title);
  }
  assert.equal(titles.filter(title => title === 'New token accounts start frozen').length, 1);
});

test('duplicate, malformed and inconsistent balances never become concentration percentages', async () => {
  const row = { address: holder, amount: '5200' };
  for (const rows of [
    [row, row],
    [row, { address: 'bad', amount: '400' }],
    [row, { address: account, amount: '5000' }],
    [{ ...row, amount: '18446744073709551616' }],
    [{ ...row, amount: '0' }],
  ]) {
    const result = await quickMintCheck(mint, fixture(withMint(), { context: { slot: 123 }, value: rows }), now);
    assert.equal(result.kind, 'checked');
    assert.equal(result.facts.length, 1);
    assert.match(result.coverage[0], /holder balance was not available/);
  }
});

test('the token page renders every reason with evidence or a source-unavailable marker', () => {
  const page = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  const overview = readFileSync(new URL('../components/token-overview.tsx', import.meta.url), 'utf8');
  const launch = readFileSync(new URL('../components/live-launch-receipt.tsx', import.meta.url), 'utf8');
  for (const source of [page, overview]) {
    assert.match(source, /reason\.href/);
    assert.match(source, /source unavailable/);
  }
  assert.match(page, /result && <LiveLaunchReceipt/);
  assert.doesNotMatch(launch, /launch evidence limit/i);
  assert.match(launch, /X source unavailable|source unavailable|Creator holding: source unavailable/);
});

test('a failed or empty largest-account read falls back to CoinGecko and never reads as Clean', async () => {
  const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const map = {
    kind: 'holders',
    tier: 'coingecko',
    attribution: 'Data by CoinGecko API',
    endpoint: '/onchain/networks/solana/tokens/' + jup + '/top_holders',
    fetchedAt: '2026-12-02T00:00:00.000Z',
    rows: [{ address: holder, percent: 12.5 }, { address: account, percent: 4.25 }],
  };
  const reject = method => method === 'getAccountInfo'
    ? Promise.resolve(withMint())
    : Promise.reject(Object.assign(new Error('Onchain read getTokenLargestAccounts failed (RPC_-32601).'), { code: -32601 }));
  const empty = fixture(withMint(), { context: { slot: 123 }, value: [] });
  const holderTone = result => safetyCells({ facts: result.facts, checked: true, recent: false })
    .filter(cell => cell.id === 'top10' || cell.id === 'largest');
  const assertNotClean = result => {
    const cells = holderTone(result);
    assert.equal(cells.length > 0, true);
    for (const cell of cells) {
      assert.notEqual(readoutTone(cell), 'green');
      assert.notEqual(toneLabel(cell), 'Clean');
    }
  };

  const missed = await quickMintCheck(jup, reject, now);
  assert.match(missed.coverage[0], /holder balance was not available/);
  assertNotClean(missed);
  const blank = await quickMintCheck(jup, empty, now, { holderFallback: async () => ({ kind: 'unavailable' }) });
  assert.match(blank.coverage[0], /holder balance was not available/);
  assertNotClean(blank);

  for (const read of [reject, empty]) {
    const result = await quickMintCheck(jup, read, now, { holderFallback: async () => map });
    assert.equal(result.coverage.some(line => /holder balance was not available/.test(line)), false);
    const largest = result.facts.find(fact => fact.id === 'holder-largest');
    const top = result.facts.find(fact => fact.id === 'holder-top');
    assert.equal(largest.source, 'CoinGecko top holders');
    assert.equal(top.source, 'CoinGecko top holders');
    assert.match(largest.detail, /CoinGecko/);
    assert.match(largest.api, /top_holders/);
    assert.equal(largest.slot, null);
    assert.equal(visibleMintFact(largest), true);
    assert.equal(visibleMintFact({ ...largest, source: 'Solana largest token accounts' }), false);
    const cells = holderTone(result);
    assert.match(cells.find(cell => cell.id === 'largest').api, /top_holders/);
    assert.match(cells.find(cell => cell.id === 'top10').api, /CoinGecko/);
    assertNotClean(result);
  }

  const route = readFileSync(new URL('../app/api/mint-quick-check/route.ts', import.meta.url), 'utf8');
  const probe = readFileSync(new URL('../lib/proof/mint-quick-check.mjs', import.meta.url), 'utf8');
  assert.match(route, /holderFallback: fallbackSignal => loadHolderMap/);
  assert.match(route, /reservePro: \(signal\?: AbortSignal\) =>/);
  const holders = readFileSync(new URL('../lib/proof/holder-map.mjs', import.meta.url), 'utf8');
  assert.match(holders, /getState\?\.\(key, null, signal\)/);
  assert.match(holders, /putState\?\.\(key, result, signal\)/);
  assert.match(holders, /reservePro\(signal\)/);
  assert.match(probe, /AbortSignal\.any\(\[signal, limit\]\)/);
  assert.equal(HOLDER_FALLBACK_MS, 3_000);
  assert.equal(holderFactsFromCoinGecko(jup, { kind: 'holders', rows: [] }), null);
  const dust = holderFactsFromCoinGecko(jup, {
    kind: 'holders', tier: 'coingecko', attribution: 'Data by CoinGecko API',
    endpoint: '/onchain/networks/solana/tokens/' + jup + '/top_holders',
    rows: [{ address: holder, percent: 0.002 }, { address: account, percent: 0.001 }],
  });
  assert.match(dust.find(fact => fact.id === 'holder-largest').title, /less than 0\.01%/);
  assert.match(dust.find(fact => fact.id === 'holder-top').title, /less than 0\.01%/);
  assert.equal(dust.some(fact => /0\.00%/.test(fact.title)), false);
});

test('the holder fallback follows the caller signal and stops at about 3s', async () => {
  const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const reject = method => method === 'getAccountInfo'
    ? Promise.resolve(withMint())
    : Promise.reject(new Error('Onchain read getTokenLargestAccounts failed (RPC_-32601).'));
  const keep = setInterval(() => {}, 50);
  const wait = signal => new Promise(resolve => {
    if (signal.aborted) resolve({ kind: 'unavailable' });
    else signal.addEventListener('abort', () => resolve({ kind: 'unavailable' }), { once: true });
  });
  try {
    const caller = new AbortController();
    const starter = setTimeout(() => caller.abort(), 40);
    const started = Date.now();
    let seen = null;
    const fast = await quickMintCheck(jup, reject, now, {
      signal: caller.signal,
      holderFallback: signal => { seen = signal; return wait(signal); },
    });
    clearTimeout(starter);
    assert.ok(Date.now() - started < 1000);
    assert.equal(seen.aborted, true);
    assert.match(fast.coverage[0], /holder balance was not available/);
    const slowStart = Date.now();
    const slow = await quickMintCheck(jup, reject, now, { holderFallback: wait });
    const elapsed = Date.now() - slowStart;
    assert.ok(elapsed >= 2_500 && elapsed < 4_500, String(elapsed));
    assert.match(slow.coverage[0], /holder balance was not available/);
  } finally {
    clearInterval(keep);
  }
});
