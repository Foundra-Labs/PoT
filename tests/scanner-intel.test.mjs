import assert from 'node:assert/strict';
import test from 'node:test';
import { currentKolCohort, exactDeployer, kolRecord, launchRows, walletId } from '../lib/proof/scanner-intel.ts';
import { encode58 } from '../lib/proof/core.mjs';
import { momentumChecks, sortScannerTokens } from '../lib/proof/token-scanner.ts';

const mint = 'CSocnzcRpgSCr1naKcNTieWZUxb6rABe45j844m7pump';
const wallet = '7ufmve7ZSFCzuNcKRunYrGtyb2Ka1MXzkWwf7jZhVsmL';
test('launch feed and exact mint lookup use the same pre-launch denominator',()=>{
  const [listed] = launchRows({columns:['creator','deployer_graduations_before','mint','deployer_launches_before'], launches:[[wallet,2,mint,5]]});
  const report = {mint,launch:{mint,deployer:{address:wallet,launches:6,graduations:2}}};
  assert.deepEqual(exactDeployer(mint,report),listed);
  assert.equal(exactDeployer(wallet,report),null);
  assert.equal(exactDeployer(mint,{mint,launch:{mint,deployer:{address:wallet,launches:1,graduations:0}}}).prior,0);
});
test('KOL records preserve actual zero activity and unknowns separately',()=>{
  const leader = {address:wallet,name:'Test',sourceUrl:'https://kolscan.io/account/'+wallet};
  assert.equal(kolRecord(leader,1,undefined).flow,null);
  assert.equal(kolRecord(leader,1,{pnl_sol:0}).flow,0);
  assert.equal(kolRecord(leader,1,{class:'new'}).label,'Newly seen in this sample');
});
test('activity cohort expands current source labels while excluding dated reference listings', () => {
  const now = 1795811609000, collectedAt = new Date(now - 10000).toISOString();
  const label = (byte, changes = {}) => {
    const address = encode58(new Uint8Array(32).fill(byte));
    return { address, name: 'Label ' + byte, sourceUrl: 'https://kolscan.io/account/' + address,
      directoryUrl: 'https://kolscan.io/leaderboard', source: 'Kolscan', collectedAt, ...changes };
  };
  const records = [label(1), label(2, { collectedAt: new Date(now - 86400000).toISOString() }),
    label(3, { source: 'reference' }), label(4, { directoryUrl: 'https://example.test/' }),
    label(5, { sourceUrl: 'https://kolscan.io/account/' + wallet }), label(6, { name: '' }),
    ...Array.from({ length: 55 }, (_, index) => label(20 + index))];
  const base = { status: 'available', collectedAt, leaders: [label(1), label(1)], records };
  const selected = currentKolCohort(base, now);
  assert.equal(selected.length, 50);
  assert.equal(new Set(selected.map(row => row.address)).size, 50);
  assert.equal(selected[0].address, label(1).address);
  assert.equal(selected[1].address, label(20).address);
  for (const invalid of [{ status: 'reference-only' }, { status: 'cached-source-unavailable' },
    { collectedAt: 'invalid' }, { collectedAt: new Date(now + 60000).toISOString() },
    { collectedAt: new Date(now - 6 * 3600000 - 1).toISOString() }]) {
    assert.deepEqual(currentKolCohort({ ...base, ...invalid }, now), []);
  }
});
test('deployer identities reject malformed keys, ambiguous columns and contradictory launch rows', () => {
  const columns = ['mint','creator','deployer_launches_before'];
  const row = [mint, wallet, 2];
  assert.equal(walletId('A'.repeat(32)), false);
  assert.equal(walletId('z'.repeat(44)), false);
  assert.equal(launchRows({ columns, launches: [row, null, row] }).length, 1);
  assert.deepEqual(launchRows({ columns, launches: [row, [mint, encode58(new Uint8Array(32).fill(17)), 3], row] }), []);
  assert.throws(() => launchRows({ columns: [...columns, 'creator'], launches: [row] }), /format unavailable/);
  assert.throws(() => launchRows(null), /format unavailable/);
});
test('insufficient market data stays unrated and sorts below observed momentum',()=>{
  const token={mint,createdAt:1,checkedAt:100000,liquidity:20000,change:{m5:2,h1:1},volume:{m5:2000,h1:14000},txns:{m5:{buys:10,sells:5}}};
  const unknown={...token,liquidity:null};
  assert.equal(momentumChecks(token),4); assert.equal(momentumChecks(unknown),null);
  assert.equal(sortScannerTokens([unknown,token],'momentum')[0],token);
});
