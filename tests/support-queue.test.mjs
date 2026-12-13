import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { noteHealthSnapshot } from '../lib/proof/health-snapshot.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { handleQueueGet, handleQueuePost, handleQueueReply, severityHint, tokensEqual } from '../lib/proof/support-queue.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const origin = 'https://proofoftouch.com';
const salt = { POT_RATE_SALT: 'rate-salt-value-16' };
const token = 'support-read-token1';
const staff = { ...salt, POT_SUPPORT_READ_TOKEN: token };
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const ip = '203.0.113.44';

function store() {
  return new EvidenceStore(sqliteAdapter());
}

function post(body, headers = {}) {
  return new Request(origin + '/api/support/queue', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...headers },
    body: JSON.stringify(body),
  });
}

const report = (extra = {}) => ({ category: 'other', message: 'The chart label overlaps the price on my phone.', company: '', ...extra });

test('token compare checks every byte and does not return early', () => {
  const source = tokensEqual.toString();
  assert.match(source, /diff \|=/);
  assert.match(source, /for \(let i = 0; i < length/);
  assert.equal(/return [^;]*\bi ===/.test(source), false);
  assert.equal(tokensEqual(token, token), true);
  assert.equal(tokensEqual(token, token.slice(0, -1) + '2'), false);
  assert.equal(tokensEqual(token, token + 'x'), false);
  assert.equal(tokensEqual(token, token.slice(1)), false);
  assert.equal(tokensEqual('', token), false);
});

test('token compare covers equal, same-length, prefix, and empty inputs', () => {
  assert.equal(tokensEqual('support-read-token1', 'support-read-token1'), true);
  assert.equal(tokensEqual('support-read-token1', 'support-read-token2'), false);
  assert.equal(tokensEqual('support-read', 'support-read-token1'), false);
  assert.equal(tokensEqual('support-read-token1', 'support-read'), false);
  assert.equal(tokensEqual('', ''), true);
  assert.equal(tokensEqual('', 'x'), false);
  assert.equal(tokensEqual('x', ''), false);
  const zero = String.fromCharCode(0);
  assert.equal(tokensEqual('a' + zero + 'b', 'a' + zero + 'b'), true);
  assert.equal(tokensEqual('a' + zero + 'b', 'a' + zero + 'c'), false);
});

test('token compare flags a length mismatch without returning before the byte loop', () => {
  const source = tokensEqual.toString();
  assert.match(source, /lengthMismatch/);
  const loopAt = source.indexOf('for (let i = 0; i < length');
  assert.equal(loopAt > 0, true);
  assert.equal(/return\b/.test(source.slice(0, loopAt)), false);
  const shorter = token.slice(0, -1);
  assert.equal(tokensEqual(token, shorter), false);
  assert.equal(tokensEqual(shorter, token), false);
  assert.equal(tokensEqual('aaaa', 'bbbb'), false);
  assert.equal(tokensEqual(token, token), true);
});

test('support reports validate, hide the reply contact, and set severity', async () => {
  noteHealthSnapshot('down');
  const db = store();
  const saved = await handleQueuePost(post(report({
    replyContact: 'Reader@Example.com',
    address: mint,
    page: origin + '/wallet',
    id: 'client-id',
    status: 'resolved',
    health: 'ok',
    severityHint: 'MINOR',
    ip,
    session: 'sess',
  })), { store: db, env: salt });
  assert.equal(saved.status, 201);
  const body = await saved.json();
  assert.equal(body.status, 'open');
  assert.equal(Object.hasOwn(body, 'replyContact'), false);
  assert.equal(JSON.stringify(body).includes('Reader'), false);
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  const record = await db.getState('support-queue:' + body.id);
  assert.equal(record.replyContact, 'reader@example.com');
  assert.equal(record.address, mint);
  assert.equal(record.page, '/wallet');
  assert.equal(record.health, 'degraded');
  assert.equal(record.severityHint, 'MINOR');
  assert.equal(record.id === 'client-id', false);
  assert.equal(record.ip, undefined);
  assert.equal(record.session, undefined);
  assert.equal(JSON.stringify(record).includes(ip), false);
  noteHealthSnapshot('ok');
  const healthy = await (await handleQueuePost(post(report({ message: 'Labels overlap the axis on mobile.' })), { store: db, env: salt })).json();
  assert.equal((await db.getState('support-queue:' + healthy.id)).health, 'ok');
  const queue = await handleQueueGet(new Request(origin + '/api/support/queue', { headers: { authorization: 'Bearer ' + token } }), { store: db, env: staff });
  assert.equal(queue.headers.get('cache-control'), 'no-store');
  const listed = await queue.json();
  assert.equal(listed.reports.some(row => row.replyContact === 'reader@example.com'), true);
  assert.equal(severityHint({ category: 'security report', message: 'Something odd.', address: null }), 'MAJOR');
  for (const word of ['drained', 'stolen', 'hack', 'phishing', 'revoke failed', 'payment', 'charge', 'site down']) {
    assert.equal(severityHint({ category: 'other', message: 'Issue: ' + word + ' today please help', address: null }), 'MAJOR', word);
  }
  assert.equal(severityHint({ category: 'wrong or confusing verdict', message: 'This verdict looks wrong to me.', address: mint }), 'MAJOR');
  assert.equal(severityHint({ category: 'wrong or confusing verdict', message: 'This verdict looks wrong for ' + mint + ' today.', address: null }), 'MAJOR');
  assert.equal(severityHint({ category: 'wrong or confusing verdict', message: 'This verdict looks wrong to me.', address: null }), 'MINOR');
});

test('honeypot, size, validation, and a missing salt or store fail closed', async () => {
  const db = store();
  await db.getState('support-queue:probe');
  const honeypot = await handleQueuePost(post(report({ company: 'acme' })), { store: db, env: salt });
  assert.equal(honeypot.status, 400);
  const omitted = report();
  delete omitted.company;
  const missingField = await handleQueuePost(post(omitted), { store: db, env: salt });
  assert.equal(missingField.status, 400);
  assert.equal((await db.all("SELECT key FROM system_state WHERE key >= 'support-queue:' AND key < 'support-queue;'")).length, 0);
  const huge = await handleQueuePost(post(report(), { 'content-length': '9000' }), { store: db, env: salt });
  assert.equal(huge.status, 413);
  const longMessage = await handleQueuePost(post(report({ message: 'x'.repeat(2001) })), { store: db, env: salt });
  assert.equal(longMessage.status, 400);
  const shortMessage = await handleQueuePost(post(report({ message: 'too short' })), { store: db, env: salt });
  assert.equal(shortMessage.status, 400);
  const markup = await handleQueuePost(post(report({ message: '<b>bold text is not plain</b>' })), { store: db, env: salt });
  assert.equal(markup.status, 400);
  const badCategory = await handleQueuePost(post(report({ category: 'billing' })), { store: db, env: salt });
  assert.equal(badCategory.status, 400);
  const badAddress = await handleQueuePost(post(report({ address: 'not-a-mint' })), { store: db, env: salt });
  assert.equal(badAddress.status, 400);
  const offsite = await handleQueuePost(post(report({ page: 'https://evil.test/phish' })), { store: db, env: salt });
  assert.equal(offsite.status, 400);
  const badContact = await handleQueuePost(post(report({ replyContact: 'not an email' })), { store: db, env: salt });
  assert.equal(badContact.status, 400);
  const handle = await handleQueuePost(post(report({ replyContact: 'proof_touch' })), { store: db, env: salt });
  assert.equal(handle.status, 201);
  assert.equal((await db.getState('support-queue:' + (await handle.clone().json()).id)).replyContact, '@proof_touch');
  const closed = await handleQueuePost(post(report({ message: 'The page layout jumped after the check.' })), { store: db, env: {} });
  assert.equal(closed.status, 503);
  const before = (await db.all("SELECT key FROM system_state WHERE key >= 'support-queue:' AND key < 'support-queue;'")).length;
  const missingStore = await handleQueuePost(post(report({ message: 'Another layout jump after checking.' })), { store: null, env: salt });
  assert.equal(missingStore.status, 503);
  const broken = store();
  broken.run = async () => { throw new Error('database unavailable'); };
  const stored = await handleQueuePost(post(report({ message: 'The footer link is hard to see.' })), { store: broken, env: salt });
  assert.equal(stored.status, 503);
  assert.equal((await db.all("SELECT key FROM system_state WHERE key >= 'support-queue:' AND key < 'support-queue;'")).length, before);
});

test('a support report removes rate hashes older than 24 hours and keeps fresh ones', async () => {
  const db = store();
  const now = Date.now();
  const oldAt = new Date(now - 86_400_000 - 60_000).toISOString();
  const freshAt = new Date(now - 60_000).toISOString();
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:support-queue:old', '{}', oldAt);
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:support-queue:fresh', '{}', freshAt);
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:mint-quick-check:old', '{}', oldAt);
  const saved = await handleQueuePost(post(report({ message: 'The chart label overlaps the price on my phone.' })), { store: db, env: salt });
  assert.equal(saved.status, 201);
  assert.equal(await db.getState('auth-rate:v1:support-queue:old'), null);
  assert.deepEqual(await db.getState('auth-rate:v1:support-queue:fresh'), {});
  assert.deepEqual(await db.getState('auth-rate:v1:mint-quick-check:old'), {});
});

test('a support request finishes the rate-hash purge within the request cap', async () => {
  const db = store();
  const oldAt = new Date(Date.now() - 86_400_000 - 60_000).toISOString();
  const freshAt = new Date().toISOString();
  for (let i = 0; i < 40; i += 1) {
    await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:support-queue:old-' + i, '{}', oldAt);
  }
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:support-queue:fresh', '{}', freshAt);
  const rejected = await handleQueuePost(post(report({ message: 'too short' })), { store: db, env: salt });
  assert.equal(rejected.status, 400);
  const left = await db.all("SELECT key FROM system_state WHERE key >= 'auth-rate:v1:support-queue:' AND key < 'auth-rate:v1:support-queue;'");
  assert.deepEqual(left.map(row => row.key).sort(), ['auth-rate:v1:support-queue:fresh']);
});

test('a rate-limited support request still removes expired rate hashes', async () => {
  const db = store();
  for (let i = 0; i < 8; i += 1) {
    const saved = await handleQueuePost(post(report({ message: 'The chart label overlaps the price ' + i + '.' })), { store: db, env: salt });
    assert.equal(saved.status, 201, String(i));
  }
  const oldAt = new Date(Date.now() - 86_400_000 - 60_000).toISOString();
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:support-queue:limited-old', '{}', oldAt);
  const limited = await handleQueuePost(post(report({ message: 'The chart label overlaps the price again.' })), { store: db, env: salt });
  assert.equal(limited.status, 429);
  assert.equal(await db.getState('auth-rate:v1:support-queue:limited-old'), null);
});

test('a rejected support request still removes expired rate hashes', async () => {
  const db = store();
  const oldAt = new Date(Date.now() - 86_400_000 - 60_000).toISOString();
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:support-queue:stale', '{}', oldAt);
  await db.run('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)', 'auth-rate:v1:mint-quick-check:stale', '{}', oldAt);
  const rejected = await handleQueuePost(post(report({ message: 'too short' })), { store: db, env: salt });
  assert.equal(rejected.status, 400);
  assert.equal(await db.getState('auth-rate:v1:support-queue:stale'), null);
  assert.deepEqual(await db.getState('auth-rate:v1:mint-quick-check:stale'), {});
});

test('the support form always sends the honeypot and states the IP hash retention', () => {
  const source = readFileSync(new URL('../components/support-form.tsx', import.meta.url), 'utf8');
  assert.match(source, /company: company/);
  assert.equal(/company:\s*[^,\n]*\?/.test(source), false);
  assert.match(source, /We keep only a salted one-way hash of your IP for rate limiting\. Each support request removes hashes older than 24 hours, up to 256 per request\./);
  assert.equal(source.includes('We do not store your IP address'), false);
});

test('the staff queue fails closed and notes stay internal', async () => {
  const db = store();
  const created = await (await handleQueuePost(post(report({ replyContact: '@reader' })), { store: db, env: salt })).json();
  const open = await handleQueueGet(new Request(origin + '/api/support/queue'), { store: db, env: salt });
  assert.equal(open.status, 503);
  const wrong = await handleQueueGet(new Request(origin + '/api/support/queue', { headers: { authorization: 'Bearer ' + token.slice(0, -1) + 'z' } }), { store: db, env: staff });
  assert.equal(wrong.status, 401);
  const short = await handleQueueGet(new Request(origin + '/api/support/queue', { headers: { authorization: 'Bearer short' } }), { store: db, env: { ...salt, POT_SUPPORT_READ_TOKEN: 'short' } });
  assert.equal(short.status, 503);
  const noted = await handleQueueReply(post({ note: 'Looking at the saved reading.', status: 'investigating' }, { authorization: 'Bearer ' + token }), created.id, { store: db, env: staff });
  assert.equal(noted.status, 200);
  assert.equal(noted.headers.get('cache-control'), 'no-store');
  const notedBody = await noted.json();
  assert.equal(notedBody.status, 'investigating');
  assert.equal(Object.hasOwn(notedBody, 'replyContact'), false);
  const record = await db.getState('support-queue:' + created.id);
  assert.equal(record.notes.length, 1);
  assert.equal(record.notes[0].body, 'Looking at the saved reading.');
  assert.equal(record.status, 'investigating');
  const resolved = await handleQueueReply(post({ note: 'Reading matches the chain.', status: 'resolved' }, { authorization: 'Bearer ' + token }), created.id, { store: db, env: staff });
  assert.equal((await resolved.json()).status, 'resolved');
  const badStatus = await handleQueueReply(post({ note: 'No.', status: 'emailed' }, { authorization: 'Bearer ' + token }), created.id, { store: db, env: staff });
  assert.equal(badStatus.status, 400);
  const handler = readFileSync(new URL('../lib/proof/support-queue.mjs', import.meta.url), 'utf8');
  const replyRoute = readFileSync(new URL('../app/api/support/queue/[id]/reply/route.ts', import.meta.url), 'utf8');
  assert.equal(/mailto|nodemailer|sendMail|resend|api\.x\.com/i.test(handler + replyRoute), false);
  assert.equal(handler.includes('fetch('), false);
});
