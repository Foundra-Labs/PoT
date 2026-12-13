import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classifyFungibleHolders, decodeExtendedPool, raydiumLpFields, readPoolLp } from '../lib/proof/mint-market-snapshot.mjs';
import { lpRead, lpToken, poolAccounts, system } from './fixtures/lp-read.mjs';
import { plainReading, readingFacts } from '../lib/proof/scanner-summary.mjs';
import { buildVerdictReceipt, receiptFigures } from '../lib/proof/verdict-receipt.mjs';
import { buildEvidencePacket } from '../lib/proof/explain-packet.mjs';
import { compareClaims } from '../lib/proof/claim-chain.mjs';
import { lpIsChecked } from '../lib/proof/lp-checked.mjs';
import { mintShareLines } from '../lib/proof/share-card.mjs';

const load = name => JSON.parse(readFileSync(new URL('./fixtures/lp-' + name + '-pool.json', import.meta.url), 'utf8'));
const xqc = load('xqc');
const creator = xqc.accounts[xqc.holderAccount].data.parsed.info.owner;
const pumpGlobal = 'ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw';
const rayLock = '3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH';
const wallet = 'FcSCwPNo9jEi6T2hpJyS6Qyf7gnbCQBMRp9j4EQq4G58';
const incinerator = '1nc1nerator11111111111111111111111111111111';
const readXqc = (accounts = xqc.accounts, mint = xqc.mint) =>
  readPoolLp(xqc.pool, lpRead(xqc.pool, accounts, xqc.slot, [xqc.holderAccount]), mint);

test('xQc migration burn and two deposits give one wallet 29.03% across the page, receipt and share card', async () => {
  const rpc = lpRead(xqc.pool, xqc.accounts, xqc.slot);
  const methods = [];
  const lp = await readPoolLp(xqc.pool, (method, params) => {
    methods.push(method);
    return rpc(method, params);
  }, xqc.mint);
  assert.deepEqual(methods, ['getAccountInfo', 'getMultipleAccounts']);
  assert.equal(lp.status, 'withdrawable');
  assert.equal(lp.slot, 480863574);
  assert.equal(lp.lpMint, xqc.lpMint);
  assert.equal(lp.poolSupply, '5908454824604');
  assert.equal(BigInt(lp.mintSupply), 796412920082n + 918653621918n);
  assert.equal(BigInt(lp.poolSupply) - BigInt(lp.mintSupply), 4193388282504n + 100n);
  assert.deepEqual(lp.ladder, { burned: '70.97', locked: '0', wallets: '29.03', largest: '29.03', walletCount: 1 });
  assert.deepEqual(lp.bars, [{ pct: 29.03, emphasis: true }]);
  assert.equal(lp.href, 'https://solscan.io/account/' + xqc.holderAccount);
  assert.equal(lp.poolHref, 'https://solscan.io/account/' + xqc.pool);
  const hero = plainReading(readingFacts({ lp })).heroFigure;
  assert.equal(hero.value, '29.03');
  assert.match(hero.title, /one wallet/i);
  const receipt = buildVerdictReceipt({ mint: xqc.mint, lp: JSON.parse(JSON.stringify(lp)) });
  assert.equal(receipt.figure, '29.03');
  assert.deepEqual(receiptFigures({ lp }), [{ label: 'LP', value: '29.03% wallet-held', evidence: lp.poolHref }]);
  assert.equal(receipt.checks.find(c => c.id === 'lp').source, 'getMultipleAccounts');
  const claim = compareClaims([{url: 'https://x.com/post', claims: [{id: 'lp-burned'}]}], { lp })[0];
  assert.equal(claim.status, 'unchecked');
  for (const text of [lp.reason, receipt.sentence, mintShareLines({ lp }).join(' '), claim.chain, buildEvidencePacket({ lp }).facts[0].text]) {
    assert.match(text, /29\.03%/);
    assert.doesNotMatch(text, /100%|pull most|incinerator/i);
  }
});

test('Raydium AMM v4 uses lp_amount, including a position below a hundredth of a percent', async () => {
  const v4 = load('v4');
  const fields = raydiumLpFields(v4.owner, [v4.data, 'base64']);
  assert.equal(fields.lpReserve, 5171434183391601n);
  assert.equal(fields.lpMint, v4.lpMint);
  // Recorded pool and supply, with one synthetic holder of the entire remaining mint.
  const accounts = poolAccounts(v4, fields, v4.lpMintSupply, '435310841622145241', '85209182055047');
  accounts[xqc.holderAccount] = lpToken(v4.lpMint, v4.lpMintSupply, wallet);
  accounts[wallet] = { owner: system };
  const read = lpRead(v4.pool, accounts, v4.slot, [xqc.holderAccount]);
  const lp = await readPoolLp(v4.pool, read, fields.quoteMint);
  assert.equal(lp.ladder.burned, 'more than 99.99%');
  assert.equal(lp.ladder.wallets, 'less than 0.01%');
  assert.equal(lp.bars[0].label, lp.ladder.wallets);
  assert.equal(plainReading(readingFacts({ lp })).heroFigure.value, '<0.01');
  const paused = Buffer.from(v4.data, 'base64');
  paused.writeBigUInt64LE(2n);
  accounts[v4.pool].data = [paused.toString('base64'), 'base64'];
  assert.equal((await readPoolLp(v4.pool, read)).status, 'not-verified');
});

test('Raydium CPMM subtracts direct burns once and recognizes the System-owned Burn & Earn authority', async () => {
  const cpmm = load('cpmm');
  const fields = decodeExtendedPool(cpmm.owner, [cpmm.data, 'base64']);
  const accounts = poolAccounts(cpmm, fields, '34254170791', '100000000', '800000000');
  const addresses = [xqc.pool, xqc.holderAccount, xqc.mint];
  for (const [i, owner] of [wallet, rayLock, incinerator].entries()) {
    accounts[addresses[i]] = lpToken(cpmm.lpMint, ['13701668316', '13701668316', '6850834159'][i], owner);
    accounts[owner] = { owner: system };
  }
  const read = lpRead(cpmm.pool, accounts, cpmm.slot, addresses);
  const lp = await readPoolLp(cpmm.pool, read);
  assert.deepEqual(lp.ladder, { burned: '60', locked: '20', wallets: '20', largest: '20', walletCount: 1 });
  const paused = Buffer.from(cpmm.data, 'base64');
  paused[329] |= 2;
  accounts[cpmm.pool].data = [paused.toString('base64'), 'base64'];
  assert.equal((await readPoolLp(cpmm.pool, read)).status, 'not-verified');
});

test('wallet totals count unique owners and require full mint coverage, authority and pool supply', () => {
  const row = (address, owner, amount) => ({ address, owner, amount, accountOwner: system });
  const a = row(xqc.pool, wallet, 11n), b = row(xqc.holderAccount, wallet, 19n), c = row(xqc.mint, creator, 25n);
  const classify = (holders, lpReserve = 100n) => classifyFungibleHolders(xqc.lpMint, 55n, holders, 10,
    { base: 100000n, quote: 200000n, lpReserve, withdrawalsEnabled: true });
  const lp = classify([a, b, c]);
  assert.deepEqual(lp.ladder, { burned: '45', locked: '0', wallets: '55', largest: '30', walletCount: 2 });
  assert.deepEqual(lp.bars.map(bar => bar.pct), [30, 25]);
  assert.doesNotMatch(plainReading(readingFacts({ lp })).heroFigure.title, /one wallet/i);
  for (const result of [classify([a, b]), classify([a, b, { ...c, address: a.address }]), classify([a, b, c], 54n),
    classify([a, b, c], null), classify([a, b, c], 0n), classify([a, b, { ...c, owner: xqc.holderAccount }]),
    classify([a, b, { ...c, accountOwner: null }])]) {
    assert.equal(result.status, 'not-verified');
    assert.equal(lpIsChecked(result), false);
    assert.equal(result.ladder, undefined);
  }
});

test('rounds large raw supplies without floating point conversion and distinguishes lockers from direct burns', () => {
  const reserve = 10000000000000000000n;
  const accounts = [{ address: xqc.holderAccount, owner: rayLock, amount: reserve / 4n, accountOwner: system }];
  const vaults = { base: 10n, quote: 10n, lpReserve: reserve, withdrawalsEnabled: true };
  const locked = classifyFungibleHolders(xqc.lpMint, reserve / 4n, accounts, 10, vaults);
  assert.equal(locked.status, 'locked');
  assert.equal(locked.ladder.locked, '25');
  assert.equal(locked.ladder.burned, '75');
  assert.equal(locked.ladder.wallets, '0');
  const amount = reserve - 1n;
  const walletHeld = classifyFungibleHolders(xqc.lpMint, amount, [{ ...accounts[0], owner: creator, amount }], 11, vaults);
  assert.equal(walletHeld.ladder.wallets, 'more than 99.99%');
  assert.equal(walletHeld.ladder.burned, 'less than 0.01%');
  const unknown = classifyFungibleHolders(xqc.lpMint, amount, [{ ...accounts[0], owner: creator, amount }], 11,
    { ...vaults, withdrawalsEnabled: undefined });
  assert.equal(unknown.status, 'not-verified');
});

test('per-pool reads fail closed on mismatched, stale, malformed, frozen or disabled accounts', async () => {
  assert.equal((await readXqc(xqc.accounts, wallet)).status, 'not-verified');
  for (const change of [
    accounts => { accounts[xqc.lpMint].data.parsed.info.supply = '5908454824605'; },
    accounts => { accounts[xqc.holderAccount].data.parsed.info.mint = wallet; },
    accounts => { accounts[xqc.holderAccount].data.parsed.info.state = 'frozen'; },
    accounts => { accounts[xqc.holderAccount].data.parsed.info.delegate = wallet; },
    accounts => { accounts[xqc.holderAccount].data.parsed.info.tokenAmount.amount = '1'; },
    accounts => { accounts[xqc.pool].data = [Buffer.from(accounts[xqc.pool].data[0], 'base64').subarray(0, 210).toString('base64'), 'base64']; },
    accounts => { delete accounts[pumpGlobal]; },
    accounts => {
      const bytes = Buffer.from(accounts[pumpGlobal].data[0], 'base64');
      bytes[56] |= 4;
      accounts[pumpGlobal].data[0] = bytes.toString('base64');
    },
  ]) {
    const accounts = structuredClone(xqc.accounts);
    change(accounts);
    const lp = await readXqc(accounts);
    assert.equal(lp.status, 'not-verified');
    assert.equal(lp.ladder, undefined);
    assert.deepEqual(readingFacts({ lp }), []);
  }
});

test('the last single-slot snapshot supersedes stale discovery balances and pool totals', async () => {
  const accounts = structuredClone(xqc.accounts);
  // A partial creator balance must take the full discovery path.
  accounts[xqc.holderAccount].data.parsed.info.tokenAmount.amount = '500000000000';
  const rpc = lpRead(xqc.pool, accounts, xqc.slot, [xqc.holderAccount]);
  let discovered = false;
  const lp = await readPoolLp(xqc.pool, async (method, params) => {
    if (method === 'getTokenLargestAccounts') discovered = true;
    if (discovered && method === 'getMultipleAccounts' && params[0].includes(xqc.pool) && params[0].includes(creator)) {
      const bytes = Buffer.from(accounts[xqc.pool].data[0], 'base64');
      bytes.writeBigUInt64LE(4000000000000n, 203);
      accounts[xqc.pool].data[0] = bytes.toString('base64');
      accounts[xqc.lpMint].data.parsed.info.supply = '1000000000000';
      accounts[xqc.holderAccount].data.parsed.info.tokenAmount.amount = '1000000000000';
      return { ...await rpc(method, params), context: { slot: xqc.slot + 1 } };
    }
    return rpc(method, params);
  });
  assert.ok(discovered);
  assert.equal(lp.slot, xqc.slot + 1);
  assert.equal(lp.ladder.wallets, '25');
});

test('position-based and undecoded pools never inherit a fungible withdrawal percentage', async () => {
  const clmm = load('clmm');
  for (const owner of [clmm.owner, 'REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2',
    'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', system]) {
    const lp = await readPoolLp(clmm.pool, lpRead(clmm.pool, { [clmm.pool]: { owner, data: [clmm.data, 'base64'] } }, clmm.slot));
    assert.equal(lpIsChecked(lp), false);
    assert.equal(lp.status, 'not-verified');
    assert.equal(lp.ladder, undefined);
    assert.match(lp.reason, owner === system ? /not decoded/ : /not checked/);
  }
});
