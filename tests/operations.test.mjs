import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteAdapter} from '../services/sqlite.mjs';
import {EvidenceStore,verifyLedger} from '../lib/proof/store.mjs';
import {discoverProgramPage,PUMP_CREATE_HISTORY_SOURCE,PUMP_MINT_AUTHORITY,runTick} from '../lib/proof/engine.mjs';
import {evaluateRelationships,budgetMode} from '../lib/proof/policy.mjs';
import {walletStatement,verifyWalletStatement} from '../lib/proof/claims.mjs';
import {decode58,encode58,PUMP_PROGRAM} from '../lib/proof/core.mjs';
import {runScheduledIndex} from '../lib/proof/scheduled-index.mjs';
import {readLaunchIndexHealth} from '../lib/proof/launch-index-health.mjs';
const migration=readFileSync(new URL('../drizzle/0000_clammy_shatterstar.sql',import.meta.url),'utf8');
function store(){const db=sqliteAdapter();db.database.exec(migration);return new EvidenceStore(db);}
test('evidence log deduplicates retries and detects edited source data',async()=>{const s=store();await s.append('receipt','mint',{amount:'123'},'event-1');await s.append('receipt','mint',{amount:'123'},'event-1');await s.append('correction','mint',{corrects:'event-1',note:'Amount source superseded'},'event-2');const rows=await s.ledger();assert.equal(rows.length,2);assert.equal((await verifyLedger(rows)).valid,true);rows[0].body_json='{"amount":"999"}';assert.equal((await verifyLedger(rows)).valid,false);});
test('lease prevents overlapping collectors and expires without operator input',async()=>{const s=store();assert.equal(await s.acquire('tick','one',30,100),true);assert.equal(await s.acquire('tick','two',30,110),false);assert.equal(await s.acquire('tick','two',30,131),true);await s.release('tick','one');assert.equal(await s.acquire('tick','three',30,132),false);});
test('history preserves distinct roles and does not manufacture a human identity',async()=>{const s=store();const tx={signature:'a',payer:'payer',time:'2026-01-01T00:00:00Z',launch:{mint:'mint1',name:'First',symbol:'ONE',creator:'creator'}};await s.storeLaunch(tx);await s.storeLaunch(tx);await s.storeLaunch({...tx,signature:'b',launch:{...tx.launch,mint:'mint2'}});const h=await s.history('payer');assert.equal(h.length,2);assert.ok(h.every(x=>x.role==='launch-fee-payer'));assert.ok(h.every(x=>!('person' in x)));});
test('network cursor walks the backlog before advancing its anchor',async()=>{const s=store();const item=(signature,slot)=>({signature,slot,err:null});await discoverProgramPage(s,async()=>[item('A',10),item('B',9)],'t1');await discoverProgramPage(s,async()=>[item('D',13),item('C',12)],'t2');let cursor=await s.getState('network-cursor');assert.equal(cursor.anchor,'A');assert.equal(cursor.before,'C');assert.equal(cursor.scanHead,'D');await discoverProgramPage(s,async()=>[item('A',10),item('B',9)],'t3');cursor=await s.getState('network-cursor');assert.equal(cursor.anchor,'D');assert.equal(cursor.before,null);assert.equal((await s.all('SELECT * FROM index_jobs')).length,4);});
test('provider failure cannot advance an indexing cursor; a missing anchor becomes a gap',async()=>{const s=store();await s.putState('network-cursor',{anchor:'old',before:'page-end',scanHead:'new'});await assert.rejects(()=>discoverProgramPage(s,async()=>{throw new Error('RPC down')},'now'));assert.equal((await s.getState('network-cursor')).anchor,'old');await discoverProgramPage(s,async()=>[],'later');assert.equal((await s.getState('network-cursor')).state,'gap');});
test('failed scans schedule retry and release the global lease',async()=>{const s=store();await s.track('So11111111111111111111111111111111111111112');const result=await runTick({store:s,rpc:async()=>null,scan:async()=>{throw new Error('temporary')},config:{mode:'conserve'},nowSeconds:100});assert.equal(result.status,'partial');const target=await s.first('SELECT * FROM scan_targets');assert.equal(target.failures,1);assert.ok(target.next_scan>100);assert.equal((await s.first('SELECT * FROM leases')).expires,0);});
test('shared services and dust cannot produce related-wallet findings',()=>{assert.deepEqual(evaluateRelationships({serviceAddresses:['exchange'],funding:[{source:'exchange',destination:'a',lamports:'1000000000'},{source:'exchange',destination:'b',lamports:'1000000000'},{source:'dust',destination:'a',lamports:'1'},{source:'dust',destination:'b',lamports:'1'}]}),[]);const findings=evaluateRelationships({funding:['a','b','c'].map(destination=>({source:'funder',destination,lamports:'100000000'})),trades:['a','b','c'].map((wallet,i)=>({wallet,direction:'sell',time:100+i,signature:String(i)}))});assert.equal(findings.length,2);assert.ok(findings.every(x=>x.status==='inferred'));});
test('an unconfigured operating budget stays in conserve mode',()=>{assert.equal(budgetMode({}).mode,'conserve');});
test('the scheduled index only runs on opted-in private staging with a dedicated RPC', async () => {
  const env = { DB: store().db, POT_STAGING_GATE: '1', POT_NETWORK_DISCOVERY: '1' };
  for (const bindings of [{}, { ...env, POT_STAGING_GATE: '0' },
    { ...env, POT_DEMO: '1' }, { ...env, POT_NETWORK_DISCOVERY: '0' }]) {
    assert.deepEqual(await runScheduledIndex({ env: bindings, resolveRpc: () => assert.fail('Unexpected RPC lookup') }), { status: 'off' });
  }
  await assert.rejects(runScheduledIndex({ env, resolveRpc: async () => null }), /dedicated Solana RPC/);
});

function scheduledLaunch(signature, slot) {
  const mint = 'So11111111111111111111111111111111111111112';
  const payer = '11111111111111111111111111111111';
  const data = [214, 144, 76, 236, 95, 139, 49, 180];
  for (const text of ['Example', 'EX', 'https://example.test/metadata.json']) {
    const bytes = new TextEncoder().encode(text);
    data.push(bytes.length, 0, 0, 0, ...bytes);
  }
  data.push(...decode58(payer));
  return {
    slot, blockTime: 1700000000, meta: { err: null },
    transaction: { signatures: [signature], message: {
      accountKeys: [{ pubkey: payer, signer: true }, { pubkey: mint, signer: false }, { pubkey: PUMP_MINT_AUTHORITY, signer: false }],
      instructions: [{ programId: PUMP_PROGRAM, accounts: [mint], data: encode58(data) }],
    } },
  };
}

function scheduledFixture(s, rpcResult) {
  const calls = [];
  const env = { DB: s.db, POT_STAGING_GATE: '1', POT_NETWORK_DISCOVERY: '1', POT_MODE: 'conserve' };
  const rpcUrl = 'https://rpc.example.test';
  const fetcher = async (url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push({ url, method, params });
    return Response.json({ result: rpcResult(method, params) });
  };
  return {
    calls,
    run: nowSeconds => runScheduledIndex({ env, fetcher, nowSeconds, resolveRpc: async () => rpcUrl }),
  };
}

test('scheduled mint-authority discovery spends one conserve job ahead of older program-history backlog', async () => {
  const s = store();
  const signature = encode58(new Uint8Array(64).fill(1));
  const olderSignature = encode58(new Uint8Array(64).fill(2));
  const backlogSignature = encode58(new Uint8Array(64).fill(3));
  const legacyCursor = { anchor: backlogSignature, before: backlogSignature, state: 'catching-up' };
  await s.putState('network-cursor', legacyCursor);
  await s.run("INSERT INTO index_jobs(signature,slot,status,attempts,not_before,source) VALUES(?,1,'pending',0,0,'program-history')", backlogSignature);
  const create = scheduledLaunch(signature, 12);
  const page = [{ signature, slot: 12, err: null }, { signature: olderSignature, slot: 11, err: null }];
  const { calls, run } = scheduledFixture(s, method => method === 'getSignaturesForAddress' ? page : create);

  const result = await run(100);

  assert.equal(result.status, 'succeeded');
  assert.equal(result.budget.maxJobs, 1);
  assert.equal(result.metrics.discovered, 1);
  assert.equal(result.metrics.indexed, 1);
  assert.equal(result.metrics.scanned, 0);
  assert.equal(PUMP_CREATE_HISTORY_SOURCE, 'pump-create-history');
  assert.notEqual(PUMP_MINT_AUTHORITY, PUMP_PROGRAM);
  assert.deepEqual(calls, [
    { url: 'https://rpc.example.test', method: 'getSignaturesForAddress', params: [PUMP_MINT_AUTHORITY, { limit: 5, commitment: 'finalized' }] },
    { url: 'https://rpc.example.test', method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }] },
  ]);
  const jobs = await s.all('SELECT signature,status,source FROM index_jobs ORDER BY slot');
  assert.deepEqual(jobs.map(job => ({ ...job })), [
    { signature: backlogSignature, status: 'pending', source: 'program-history' },
    { signature, status: 'done', source: PUMP_CREATE_HISTORY_SOURCE },
  ]);
  assert.deepEqual(await s.getState('network-cursor'), legacyCursor);
  const health = await readLaunchIndexHealth(s, { samplingConfigured: true, nowMs: 101_000 });
  assert.equal(health.latestRun.status, 'succeeded');
  assert.equal(health.launchesIndexed, 1);
  assert.equal(health.runFailures, 0);
  assert.equal(health.sampleStatus, 'recent');
  assert.deepEqual(health.sample, {
    at: '1970-01-01T00:01:40.000Z', ageMinutes: 0, oldestSlot: 11, newestSlot: 12, sampled: 2, queued: 1,
  });
});

test('scheduled indexing retries an unmatched finalized transaction and records its launch once', async () => {
  const s = store();
  const signature = encode58(new Uint8Array(64).fill(1));
  const create = scheduledLaunch(signature, 11);
  const page = [{ signature, slot: create.slot, err: null }];
  let matched = false;
  const { calls, run } = scheduledFixture(s, method => method === 'getSignaturesForAddress'
    ? page
    : matched ? create : { ...create, slot: 10 });
  const transactionReads = () => calls.filter(call => call.method === 'getTransaction');

  const rejected = await run(100);
  assert.equal(rejected.status, 'partial');
  assert.equal(rejected.metrics.failed, 1);
  assert.equal((await s.status()).counts.launches, 0);
  const scheduled = await s.first('SELECT status,attempts,not_before FROM index_jobs WHERE signature=?', signature);
  assert.equal(scheduled.status, 'pending');
  assert.equal(scheduled.attempts, 1);
  assert.ok(scheduled.not_before > 100);

  matched = true;
  await run(scheduled.not_before - 1);
  assert.equal(transactionReads().length, 1);
  const accepted = await run(scheduled.not_before);
  assert.equal(accepted.status, 'succeeded');
  assert.equal(accepted.metrics.indexed, 1);
  assert.equal(accepted.metrics.scanned, 0);
  await run(scheduled.not_before + 120);
  assert.deepEqual(transactionReads().map(call => call.params[0]), [signature, signature]);
  const status = await s.status();
  assert.equal(status.counts.launches, 1);
  assert.equal(status.counts.pending, 0);
  assert.equal((await s.first('SELECT signature FROM launches')).signature, signature);
  assert.equal((await s.first("SELECT COUNT(*) AS count FROM evidence_log WHERE kind='launch'")).count, 1);
});

test('a finalized mint-authority touch without Pump Create does not establish a launch', async () => {
  const s = store();
  const signature = encode58(new Uint8Array(64).fill(1));
  const transaction = scheduledLaunch(signature, 11);
  // The create-shaped bytes belong to a different program in this receipt.
  transaction.transaction.message.instructions[0].programId = '11111111111111111111111111111111';
  const page = [{ signature, slot: transaction.slot, err: null }];
  const { run } = scheduledFixture(s, method => method === 'getSignaturesForAddress' ? page : transaction);

  const result = await run(100);

  assert.equal(result.status, 'succeeded');
  assert.equal(result.metrics.discovered, 1);
  assert.equal(result.metrics.indexed, 0);
  assert.equal((await s.first('SELECT status FROM index_jobs WHERE signature=?', signature)).status, 'done');
  assert.equal((await s.status()).counts.launches, 0);
  assert.equal((await s.first("SELECT COUNT(*) AS count FROM evidence_log WHERE kind='launch'")).count, 0);
});

test('scheduled discovery preserves its last sample when the mint-authority read fails', async () => {
  const s = store();
  const signature = encode58(new Uint8Array(64).fill(1));
  const create = scheduledLaunch(signature, 11);
  const page = [{ signature, slot: create.slot, err: null }];
  let unavailable = false;
  const { run } = scheduledFixture(s, method => {
    if (method !== 'getSignaturesForAddress') return create;
    if (unavailable) throw new Error('RPC down');
    return page;
  });
  assert.equal((await run(100)).status, 'succeeded');
  const cursor = await s.getState('pump-create-cursor');
  assert.ok(cursor);

  unavailable = true;
  const failed = await run(220);
  assert.equal(failed.status, 'partial');
  assert.equal(failed.metrics.discovered, 0);
  assert.deepEqual(await s.getState('pump-create-cursor'), cursor);
});

test('wallet signatures verify key control, while impersonated or expired statements fail',async()=>{const pair=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']),wallet=encode58(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey))),now=Date.now(),input={origin:'https://example.com',wallet,alias:'Self-claimed name',issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()};const signature=encode58(new Uint8Array(await crypto.subtle.sign('Ed25519',pair.privateKey,new TextEncoder().encode(walletStatement(input)))));const result=await verifyWalletStatement(input,signature,now);assert.equal(result.status,'wallet-control-verified_identity-self-claimed');await assert.rejects(()=>verifyWalletStatement({...input,alias:'Another person'},signature,now));await assert.rejects(()=>verifyWalletStatement(input,signature,now+120000));});
