import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { walletRevokeDailyLimit } from '../lib/proof/request-security.mjs';
import { walletCardRecord } from '../lib/proof/wallet-health.mjs';
import { TOKEN_PROGRAMS } from '../lib/proof/wallet.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const db = sqliteAdapter();
const store = new EvidenceStore(db);
const wallet = encode58(new Uint8Array(32).fill(4));
const account = encode58(new Uint8Array(32).fill(5));
const signature = encode58(new Uint8Array(64).fill(6));
const delegate = encode58(new Uint8Array(32).fill(7));
const revokePath = '/api/wallet-health?address=' + wallet + '&account=' + account + '&revoke=1';
const statusPath = revokePath + '&signature=' + signature;
const slot = 74;
globalThis.walletHealthRoute = {
  env: { POT_RATE_SALT: 'rate-salt-value-16', DB: db },
  store,
  rpcCalls: [],
  read: () => { throw new Error('unexpected chain read'); },
};
const stub = source => 'data:text/javascript,' + encodeURIComponent(source);
const lib = name => new URL('../lib/proof/' + name, import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: stub('export const env = globalThis.walletHealthRoute.env;'), shortCircuit: true };
    if (specifier === '@/lib/proof/runtime') return { url: stub('export function getStore(){return globalThis.walletHealthRoute.store;} export function settings(){return {rpcUrl:"https://api.mainnet.solana.com"};}'), shortCircuit: true };
    if (specifier === '@/lib/proof/rpc-transport.mjs') return { url: stub('export function mainnetReadEndpoints(){return [];} export async function readRpc(method, params){const fixture=globalThis.walletHealthRoute;fixture.rpcCalls.push([method,params]);return fixture.read(method,params);}'), shortCircuit: true };
    if (specifier === '@/lib/proof/access') return { url: stub('export async function session(){return null;}'), shortCircuit: true };
    if (specifier === '@/lib/proof/wallet-health-read.mjs') return { url: stub('export async function loadWalletHealth(){throw new Error("live read");} export function rateLimitedWalletBriefing(){return {partials:[]};}'), shortCircuit: true };
    if (specifier.startsWith('@/lib/proof/')) {
      const rest = specifier.slice('@/lib/proof/'.length);
      return { url: lib(/\.(?:mjs|ts)$/.test(rest) ? rest : rest + '.ts'), shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { GET } = await import('../app/api/wallet-health/route.ts');
hook.deregister();
after(() => db.database.close());

const origin = 'https://proofoftouch.com';
function ask(path, ip) {
  return GET(new Request(origin + path, { headers: { 'cf-connecting-ip': ip } }));
}

test('the card route ignores share=1 and renders only the stored counts', async () => {
  const id = 'ab'.repeat(16);
  const planted = 'cd'.repeat(16);
  const now = Date.now();
  const briefing = { counts: { green: 1, amber: 2, red: 3, grey: 4 }, delegates: [{ account }] };
  const plain = walletCardRecord({ briefing, now });
  await store.putState('wallet-card:v1:' + id, plain);
  await store.putState('wallet-card:v1:' + planted, { ...plain, address: wallet });
  const shared = await ask('/api/wallet-health?id=' + id + '&share=1', '203.0.113.40');
  const quiet = await ask('/api/wallet-health?id=' + id, '203.0.113.41');
  const leaked = await ask('/api/wallet-health?id=' + planted + '&share=1', '203.0.113.42');
  assert.equal(shared.status, 200);
  assert.equal(shared.headers.get('content-type'), 'image/png');
  const sharedBytes = Buffer.from(await shared.arrayBuffer());
  const quietBytes = Buffer.from(await quiet.arrayBuffer());
  const leakedBytes = Buffer.from(await leaked.arrayBuffer());
  assert.equal(sharedBytes.equals(quietBytes), true);
  assert.equal(sharedBytes.equals(leakedBytes), true);
  const saved = await store.getState('wallet-card:v1:' + id);
  assert.equal(saved.briefing, undefined);
  assert.equal(saved.delegateCount, 1);
  assert.equal(JSON.stringify(saved).includes(wallet), false);
  assert.equal(JSON.stringify(saved).includes(account), false);
});

test('a fresh wallet cache is returned without a live read', async () => {
  const id = 'ef'.repeat(16);
  const key = 'wallet-health:v1:' + await sha256(globalThis.walletHealthRoute.env.POT_RATE_SALT + '\nwallet-health\n' + wallet);
  const briefing = {
    counts: { green: 1, amber: 0, red: 0, grey: 2 },
    total: 3,
    checked: 1,
    risky: [],
    delegates: [],
    authorities: [],
    checks: [{ id: 'prices', title: 'Prices' }],
  };
  await store.putState(key, { at: Date.now(), expires: Date.now() + 60_000, briefing, cardId: id });
  const response = await ask('/api/wallet-health?address=' + wallet, '203.0.113.43');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.cardId, id);
  assert.equal(body.counts.grey, 2);
  assert.equal(body.checks[0].title, 'Prices');
  assert.equal(JSON.stringify(body).includes(wallet), false);
});

test('a fresh wallet cache hit purges expired rows', async () => {
  const id = 'aa'.repeat(16);
  const expired = 'bb'.repeat(16);
  const key = 'wallet-health:v1:' + await sha256(globalThis.walletHealthRoute.env.POT_RATE_SALT + '\nwallet-health\n' + wallet);
  const briefing = { counts: { green: 1, amber: 0, red: 0, grey: 0 }, total: 1, checked: 1, risky: [], delegates: [], authorities: [], checks: [] };
  await store.run('DELETE FROM system_state WHERE key=?', 'wallet-health:purge:v1');
  await store.putState(key, { at: Date.now(), expires: Date.now() + 60_000, briefing, cardId: id });
  await store.putState('wallet-card:v1:' + expired, { counts: { green: 0, amber: 0, red: 0, grey: 1 }, delegateCount: 0, expires: Date.now() - 1000 });
  const response = await ask('/api/wallet-health?address=' + wallet, '203.0.113.45');
  assert.equal(response.status, 200);
  assert.equal(await store.getState('wallet-card:v1:' + expired), null);
  const later = 'cc'.repeat(16);
  await store.putState('wallet-card:v1:' + later, { counts: { green: 0, amber: 0, red: 0, grey: 1 }, delegateCount: 0, expires: Date.now() - 1000 });
  const again = await ask('/api/wallet-health?address=' + wallet, '203.0.113.46');
  assert.equal(again.status, 200);
  assert.ok(await store.getState('wallet-card:v1:' + later));
});

test('the site revoke cap answers 429 before any chain read', async () => {
  const now = Date.now();
  await store.putState('wallet-revoke-daily:v1', { window: Math.floor(now / 86_400_000), used: walletRevokeDailyLimit });
  const response = await ask(revokePath, '203.0.113.44');
  assert.equal(response.status, 429);
  assert.deepEqual(globalThis.walletHealthRoute.rpcCalls, []);
});

function receipt(programId = TOKEN_PROGRAMS[0]) {
  return {
    slot,
    meta: { err: null },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [{ pubkey: wallet, signer: true, writable: true }, { pubkey: account, signer: false, writable: true }],
        instructions: [{ programId, parsed: { type: 'revoke', info: { source: account, owner: wallet } } }],
      },
    },
  };
}

function tokenAccount(info = {}, programId = TOKEN_PROGRAMS[0], contextSlot = slot + 1) {
  return {
    context: { slot: contextSlot },
    value: { owner: programId, data: { parsed: { type: 'account', info: { owner: wallet, ...info } } } },
  };
}

test('a finalized revoke refreshes its token account without refreshing the briefing', async () => {
  const fixture = globalThis.walletHealthRoute;
  const key = 'wallet-health:v1:' + await sha256(fixture.env.POT_RATE_SALT + '\nwallet-health\n' + wallet);
  const datedBriefing = await store.getState(key);
  for (const program of TOKEN_PROGRAMS) {
    fixture.rpcCalls = [];
    fixture.read = method => method === 'getTransaction' ? receipt(program) : tokenAccount({}, program);
    const response = await ask(statusPath, '203.0.113.50');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { observedAt, ...result } = await response.json();
    assert.ok(Number.isFinite(Date.parse(observedAt)));
    assert.deepEqual(result, { status: 'finalized', slot, approval: 'cleared' });
    assert.deepEqual(fixture.rpcCalls, [
      ['getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]],
      ['getAccountInfo', [account, { encoding: 'jsonParsed', commitment: 'finalized', minContextSlot: slot }]],
    ]);
  }
  assert.deepEqual(await store.getState(key), datedBriefing);
  assert.equal(await store.getState('wallet-health-daily:v1'), null);
});

test('pending, failed, mismatched and unavailable receipts leave current approval unverified', async () => {
  const fixture = globalThis.walletHealthRoute;
  const failed = receipt();
  failed.meta.err = { InstructionError: [0, 'InvalidArgument'] };
  const wrongAccount = receipt();
  wrongAccount.transaction.message.instructions[0].parsed.info.source = delegate;
  const wrongSignature = receipt();
  wrongSignature.transaction.signatures[0] = 'wrong';
  const noSigner = receipt();
  noSigner.transaction.message.accountKeys[0].signer = false;
  const extraInstruction = receipt();
  extraInstruction.transaction.message.instructions.unshift({ programId: TOKEN_PROGRAMS[0], parsed: { type: 'approve' } });
  const providerError = new Error('RPC down');
  const unavailableYet = Object.assign(new Error('Not finalized yet'), { code: 'NOT_AVAILABLE' });
  for (const [tx, status] of [[null, 'pending'], [unavailableYet, 'pending'], [failed, 'failed'], [wrongAccount, 'mismatch'],
    [wrongSignature, 'mismatch'], [noSigner, 'mismatch'], [extraInstruction, 'mismatch'], [providerError, 'unavailable']]) {
    fixture.rpcCalls = [];
    fixture.read = () => {
      if (tx instanceof Error) throw tx;
      return tx;
    };
    const response = await ask(statusPath, '203.0.113.51');
    assert.deepEqual(await response.json(), { status });
    assert.deepEqual(fixture.rpcCalls.map(([method]) => method), ['getTransaction']);
  }
});

test('a verified revoke can be followed by a new approval or an unavailable account read', async () => {
  const fixture = globalThis.walletHealthRoute;
  const tx = receipt();
  tx.transaction.message.instructions.unshift({ programId: 'ComputeBudget111111111111111111111111111111', parsed: { type: 'setComputeUnitPrice' } });
  for (const [value, approval] of [
    [tokenAccount({ delegate, delegatedAmount: { amount: '10' } }), 'active'],
    [tokenAccount({}, TOKEN_PROGRAMS[0], slot - 1), 'unavailable'],
    [tokenAccount({ delegate }), 'unavailable'],
    [tokenAccount({ owner: delegate }), 'owner-changed'],
    [{ context: { slot }, value: null }, 'closed'],
  ]) {
    fixture.read = method => method === 'getTransaction' ? tx : value;
    const result = await (await ask(statusPath, '203.0.113.52')).json();
    assert.equal(result.status, 'finalized');
    assert.equal(result.approval, approval);
    if (approval === 'active') assert.equal(result.delegate, delegate);
  }
});

test('revoke confirmation refuses wide or malformed queries and uses a separate site cap', async () => {
  const fixture = globalThis.walletHealthRoute;
  fixture.rpcCalls = [];
  for (const path of [revokePath + '&signature=wrong', statusPath + '&offset=1', statusPath + '&address=' + wallet, statusPath.replace('&revoke=1', '')]) {
    assert.equal((await ask(path, '203.0.113.53')).status, 400);
  }
  const now = Date.now();
  await store.putState('wallet-revoke-status-daily:v1', { window: Math.floor(now / 86_400_000), used: walletRevokeDailyLimit });
  assert.equal((await ask(statusPath, '203.0.113.53')).status, 429);
  assert.deepEqual(fixture.rpcCalls, []);
});
