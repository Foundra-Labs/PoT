import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
const dev = '3gdLnLa7NDexMhS8fo3jEwZ4AVuG1GLwr6zd4heCDoD2';
const alice = 'So11111111111111111111111111111111111111112';
const bob = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const linked = encode58(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
const origin = 'https://proof.example.test';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
import { EvidenceStore } from '${new URL('../lib/proof/store.mjs', import.meta.url).href}';
export const db=sqliteAdapter();
db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL); CREATE TABLE index_jobs(status TEXT); CREATE TABLE automation_runs(kind TEXT,started_at TEXT,finished_at TEXT,status TEXT,metrics_json TEXT)");
export const env={POT_DEV_WALLET:'${dev}'};
export const fixture={wallet:null,state:{clear(){db.database.exec('DELETE FROM system_state; DELETE FROM leases; DELETE FROM index_jobs');}},adminReads:0};
const store=new EvidenceStore(db),readFirst=store.first.bind(store);
store.first=async(sql,...args)=>{if(sql.includes('supportOpen'))fixture.adminReads++;return readFirst(sql,...args);};
export function settings(){return {tokenMint:''};}
export async function session(){return fixture.wallet?{address:fixture.wallet,expires:Date.now()+10000}:null;}
export function sameOrigin(request){if(request.headers.get('origin')!==new URL(request.url).origin)throw Error('Origin mismatch');}
export async function accessFor(){return {holder:false,tier:'Community'};}
export function getStore(){return store;}
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === '../api/admin/route') return { url: new URL('../app/api/admin/route.ts', import.meta.url).href, shortCircuit: true };
  if (['cloudflare:workers', './runtime', './access', '@/lib/proof/runtime', '@/lib/proof/access'].includes(specifier)) return { url: fixtureUrl, shortCircuit: true };
  if (specifier === '@/lib/proof/accounts') return { url: new URL('../lib/proof/accounts.ts', import.meta.url).href, shortCircuit: true };
  if (specifier === '@/lib/proof/support-policy.mjs') return { url: new URL('../lib/proof/support-policy.mjs', import.meta.url).href, shortCircuit: true };
  if (specifier === '@/lib/proof/account-security.mjs') return { url: new URL('../lib/proof/account-security.mjs', import.meta.url).href, shortCircuit: true };
  if (specifier === '@/lib/proof/chain-plan.mjs') return { url: new URL('../lib/proof/chain-plan.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { accountForWallet, linkAccountWallet, walletAdmin } = await import('../lib/proof/accounts.ts');
const support = await import('../app/api/support/route.ts');
const account = await import('../app/api/account/route.ts');
const admin = await import('../app/api/admin/route.ts');
const adminPage = await import('../app/admin/route.ts');
const { fixture, db, env } = await import(fixtureUrl);
hook.deregister();
after(() => db.database.close());
const get = path => new Request(origin + path);
const post = (data, requestOrigin = origin) => new Request(origin + '/api/support', { method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify(data) });

test('account bindings persist and cannot overwrite a wallet belonging to another account', async () => {
  fixture.state.clear(); fixture.wallet = alice;
  const first = await accountForWallet(alice), second = await accountForWallet(bob);
  assert.equal((await accountForWallet(alice)).id, first.id);
  const merged = await linkAccountWallet(first.id, bob);
  assert.equal(merged.id, first.id);
  assert.equal((await accountForWallet(bob)).id, first.id);
  await linkAccountWallet(first.id, linked);
  assert.equal((await accountForWallet(linked)).id, first.id);
  assert.notEqual(second.id, first.id);
  fixture.wallet = linked;
  assert.equal(await walletAdmin(get('/')), false);
  // Even an account associated with the dev wallet does not make its other wallet an admin.
  await linkAccountWallet(first.id, dev);
  assert.equal(await walletAdmin(get('/')), false);
  fixture.wallet = dev;
  assert.equal(await walletAdmin(get('/')), true);
});
test('premium account state requires a verified session and client-submitted admin claims do not change the role', async () => {
  fixture.wallet = null;
  const anonymous = await (await account.GET(get('/api/account'))).json();
  assert.equal(anonymous.signedIn, false); assert.equal(anonymous.premiumRequiresWallet, true);
  fixture.wallet = bob;
  const response = await account.POST(post({ displayName: 'Member', admin: true, wallet: dev }));
  assert.equal(response.status, 200);
  const member = await (await account.GET(get('/api/account'))).json();
  assert.equal(member.admin, false); assert.equal(member.account.displayName, 'Member'); assert.equal(member.premium.eligible, false);
});
test('monthly scan access follows the account across linked wallets and is distinct from wallet-research access', async () => {
  fixture.state.clear(); fixture.wallet = alice;
  const owner = await accountForWallet(alice), expires = Date.now() + 86400000;
  await linkAccountWallet(owner.id, linked);
  db.database.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)')
    .run('scan-month:' + owner.id + ':fixture-receipt', String(expires), new Date().toISOString());
  for (const wallet of [alice, linked]) {
    fixture.wallet = wallet;
    const view = await (await account.GET(get('/api/account'))).json();
    assert.deepEqual(view.scanAccess, { monthlyActive: true, expiresAt: new Date(expires).toISOString() });
    assert.equal(view.premium.tier, 'Community');
    assert.equal(view.premium.eligible, false, 'scan passes do not invent wallet-research eligibility');
  }
  fixture.wallet = bob;
  assert.deepEqual((await (await account.GET(get('/api/account'))).json()).scanAccess, { monthlyActive: false, expiresAt: null });
  fixture.wallet = alice;
  db.database.prepare('UPDATE system_state SET value_json=? WHERE key=?').run(String(Date.now() - 1), 'scan-month:' + owner.id + ':fixture-receipt');
  assert.equal((await (await account.GET(get('/api/account'))).json()).scanAccess.monthlyActive, false);
});
test('admin navigation summary and dashboard require the exact active dev wallet, including for associated accounts', async () => {
  fixture.state.clear(); fixture.adminReads = 0; fixture.wallet = null;
  db.database.exec("INSERT INTO index_jobs(status) VALUES ('pending'),('pending')");
  assert.deepEqual(await (await account.GET(get('/api/account?summary=1'))).json(), {signedIn:false,address:null,admin:false});
  assert.equal((await admin.GET(get('/api/admin'))).status, 401);
  fixture.wallet = alice;
  const member = await accountForWallet(alice);
  await linkAccountWallet(member.id, dev);
  const summary = await (await account.GET(get('/api/account?summary=1'))).json();
  assert.equal(summary.admin, false);
  assert.equal((await admin.GET(new Request(origin+'/api/admin?admin=true', {headers:{'x-wallet-address':dev}}))).status, 403);
  assert.equal(fixture.adminReads, 0, 'unauthorized requests never read the admin data');
  fixture.wallet = dev;
  assert.equal((await (await account.GET(get('/api/account?summary=1'))).json()).admin, true);
  const response = await admin.GET(get('/api/admin'));
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const dashboard = await response.json();
  assert.equal(dashboard.address, dev); assert.equal(dashboard.counts.accounts, 1); assert.equal(dashboard.counts.pending, 2);
  assert.deepEqual(dashboard.checkout, {status:'missing-receiving-wallet',payment:null});
  assert.equal(dashboard.counts.openInvoices, 0);
  assert.equal(JSON.stringify(dashboard).includes('ciphertext'), false);
});
test('admin checkout readiness uses the same validated recipient and prices as checkout', async () => {
  fixture.state.clear(); fixture.wallet = dev;
  env.POT_RECEIVING_WALLET = alice;
  env.POT_SCAN_PRICE_LAMPORTS = '7000000';
  db.database.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)')
    .run('scan-invoice:account:wallet:single', '{}', new Date().toISOString());
  const view = await (await admin.GET(get('/api/admin'))).json();
  assert.deepEqual(view.checkout, {status:'ready',payment:{address:alice,price:7000000,creditPackPrice:21000000,monthlyPrice:210000000}});
  assert.equal(view.counts.openInvoices, 1);
  env.POT_SCAN_PRICE_LAMPORTS = '-1';
  assert.deepEqual((await (await admin.GET(get('/api/admin'))).json()).checkout, {status:'invalid-price',payment:null});
  env.POT_RECEIVING_WALLET = 'invalid';
  assert.deepEqual((await (await admin.GET(get('/api/admin'))).json()).checkout, {status:'invalid-receiving-wallet',payment:null});
  delete env.POT_RECEIVING_WALLET;
  env.POT_SCAN_PRICE_LAMPORTS = '7000000';
  env.POT_TREASURY = alice;
  assert.equal((await (await admin.GET(get('/api/admin'))).json()).checkout.payment.address, alice);
  env.POT_RECEIVING_WALLET = dev;
  assert.equal((await (await admin.GET(get('/api/admin'))).json()).checkout.payment.address, dev);
  delete env.POT_RECEIVING_WALLET; delete env.POT_TREASURY; delete env.POT_SCAN_PRICE_LAMPORTS;
});
test('support threads are private to the wallet account and only the exact signed-in dev wallet can manage the inbox', async () => {
  fixture.state.clear(); fixture.wallet = null;
  assert.equal((await support.GET(get('/api/support'))).status, 401);
  assert.equal((await support.POST(post({ action: 'create' }))).status, 401);
  fixture.wallet = alice;
  assert.equal((await support.POST(post({ action: 'create' }, 'https://evil.test'))).status, 403);
  const created = await support.POST(post({ action: 'create', title: 'A real issue', body: 'The chart did not load.', category: 'Charts or data', admin: true }));
  assert.equal(created.status, 201);
  const saved = await created.json(), id = saved.ticket.id;
  assert.equal(saved.admin, false); assert.equal(saved.ticket.accountId, undefined);
  fixture.wallet = bob;
  assert.equal((await support.GET(get('/api/support?ticket=' + id))).status, 404);
  assert.equal((await support.POST(post({ action: 'reply', id, body: 'Unauthorized reply' }))).status, 404);
  assert.equal((await support.GET(get('/api/support?scope=inbox'))).status, 403);
  assert.equal((await support.POST(post({ action: 'status', id, status: 'resolved', admin: true }))).status, 403);
  assert.equal((await (await support.GET(get('/api/support'))).json()).tickets.length, 0);
  fixture.wallet = dev;
  assert.equal((await (await support.GET(get('/api/support?scope=inbox'))).json()).tickets.length, 1);
  const answered = await support.POST(post({ action: 'reply', id, body: 'We are checking the provider.' }));
  assert.equal(answered.status, 200); assert.equal((await answered.json()).ticket.messages.at(-1).role, 'support');
  assert.equal((await support.POST(post({ action: 'status', id, status: 'resolved' }))).status, 200);
  fixture.wallet = alice;
  const visible = await (await support.GET(get('/api/support?ticket=' + id))).json();
  assert.equal(visible.ticket.status, 'resolved'); assert.equal(visible.ticket.messages.length, 2);
  assert.equal((await support.POST(post({ action: 'reply', id, body: 'The issue still occurs.' }))).status, 200);
  assert.equal((await (await support.GET(get('/api/support?ticket=' + id))).json()).ticket.status, 'open');
});

test('the navigation balance is private, read-only, and follows the active account across linked wallets', async () => {
  fixture.state.clear(); fixture.wallet = null;
  const summary = () => account.GET(get('/api/account?summary=1&credits=1'));
  assert.equal((await (await summary()).json()).paidCredits, null);
  fixture.wallet = bob;
  assert.equal((await (await summary()).json()).paidCredits, null, 'the summary does not create a wallet account');
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state").get().n, 0);
  const owner = await accountForWallet(alice);
  await linkAccountWallet(owner.id, linked);
  await accountForWallet(bob);
  const put = (key, value) => db.database.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)')
    .run(key, JSON.stringify(value), new Date().toISOString());
  put('scan-credit:' + owner.id + ':fixture', 9);
  put('chain-scan:' + owner.id, {spent:1,used:0});
  put('chain-scan-job:' + owner.id + ':completed', {status:'completed',debit:2});
  put('chain-scan-job:' + owner.id + ':pending', {status:'pending',debit:3});
  put('scan-month:' + owner.id + ':pass', Date.now() + 60000);
  for (const [wallet, expected] of [[alice,6],[linked,6],[bob,0],[null,null]]) {
    fixture.wallet = wallet;
    const response = await summary();
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal((await response.json()).paidCredits, expected);
  }
});


test('mobile admin is a complete uncached document with no JS, and exact-wallet privacy applies before its data reads', async () => {
  fixture.state.clear();
  const prior=fixture.adminReads;
  for(const [wallet,status] of [[null,401],[alice,403]]) {
    fixture.wallet=wallet;
    const reply=await adminPage.GET(get('/admin'));
    assert.equal(reply.status,status);
    const html=await reply.text();
    assert.match(html,/Sign in with dev wallet/);
    assert.doesNotMatch(html,/Free admin scans|Registered|Manage requests|<script|_next\/static/i);
  }
  assert.equal(fixture.adminReads,prior);
  fixture.wallet=dev;
  const reply=await adminPage.GET(get('/admin'));
  assert.equal(reply.status,200);
  assert.match(reply.headers.get('cache-control'),/private.*no-store/);
  assert.match(reply.headers.get('content-security-policy'),/default-src 'none'/);
  const html=await reply.text();
  assert.match(html,/Dev wallet verified/);
  assert.match(html,/Open the scanner/);
  assert.match(html,/Manage requests/);
  assert.match(html,/Launch index health/);
  assert.match(html,/Pump sampling is off/);
  assert.doesNotMatch(html,/Open swap pilot|Receiving treasury/);
  assert.doesNotMatch(html,/<script|<link|_next\/static/i);
  assert.equal(fixture.adminReads,prior+1);
});

test('only the dev wallet can see index run counts and Pump sample details', async () => {
  fixture.state.clear();
  const at = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  db.database.prepare('INSERT INTO automation_runs VALUES(?,?,?,?,?)')
    .run('index-tick', at, at, 'succeeded', JSON.stringify({indexed:0,failed:0}));
  db.database.prepare('INSERT INTO system_state VALUES(?,?,?)').run('pump-create-cursor', JSON.stringify({
    state:'sampled', updatedAt:at, oldestSlot:481200001, newestSlot:481200030, sampled:5, queued:0,
  }),at);
  env.POT_NETWORK_DISCOVERY='1';
  env.POT_STAGING_GATE='1';
  try {
    for (const [wallet, status] of [[null,401],[alice,403],[dev,200]]) {
      fixture.wallet = wallet;
      const response=await admin.GET(get('/api/admin'));
      assert.equal(response.status,status);
      const data=await response.json();
      if (wallet === dev) {
        assert.equal(data.indexer.launchesIndexed,0);
        assert.equal(data.indexer.lastSucceededAt,at);
        assert.equal(data.indexer.sampleStatus,'stale');
        assert.equal(data.indexer.sample.oldestSlot,481200001);
      } else {
        assert.equal(data.indexer,undefined);
      }
    }
    const html=await (await adminPage.GET(get('/admin'))).text();
    assert.match(html,/The last Pump sample is at least 15 minutes old/);
    assert.match(html,/<dt>Launches indexed in latest run<\/dt><dd>0<\/dd>/);
    assert.match(html,/481,200,030/);
  } finally {
    delete env.POT_NETWORK_DISCOVERY;
    delete env.POT_STAGING_GATE;
    db.database.exec('DELETE FROM automation_runs');
    fixture.state.clear();
  }
});

test('the analytics report requires the signed dev wallet at both entry points',async()=>{
  const request=get('/admin?tab=analytics');
  for(const [wallet,status] of [[null,401],[bob,403]]){
    fixture.wallet=wallet;
    for(const route of [admin,adminPage]){
      const denied=await route.GET(request);
      assert.equal(denied.status,status);assert.doesNotMatch(await denied.text(),/Recent visitors|wallets":|totals":/);
    }
  }
  db.database.exec(readFileSync(new URL('../drizzle/0002_site_activity.sql',import.meta.url),'utf8'));
  db.database.exec(readFileSync(new URL('../drizzle/0003_scan_attempts.sql',import.meta.url),'utf8'));
  fixture.wallet=dev;
  const allowed=await adminPage.GET(request);
  assert.equal(allowed.status,200);assert.match(allowed.headers.get('cache-control'),/no-store/);
  const html=await allowed.text();for(const heading of ['Recent visitors','Common paths','Search referral landings','Verified wallets'])assert.ok(html.includes(heading),heading);
});
