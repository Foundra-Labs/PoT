import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { openSecret, sealSecret } from '../lib/proof/private-vault.mjs';
import { EvidenceStore } from '../lib/proof/store.mjs';
import { buildVerdictReceipt } from '../lib/proof/verdict-receipt.mjs';
import {
  activeProForX, botRefreshKey, claimXReply, composeXReply, parseXMention, releaseXReply,
  resolveXMention, restoreXReplyCredit, runXReplyBot, textHasUrl, X_BOT_USER_DAILY_CAP, X_REPLY_PRO_CREDITS,
  xBotEnabled, xReplyCredits,
} from '../lib/proof/x-reply-bot.mjs';
import { sqliteAdapter } from '../services/sqlite.mjs';

const mint = '7YXCAWkvEM3EshPxRxynfv9Tie5TSED9DWhr5Exqv88z';
const other = 'So11111111111111111111111111111111111111112';
const clientId = 'x-reply-bot-client';
const clientSecret = 'x-reply-bot-client-secret';
const seed = 'seed-refresh-token-value-0001';
const rotated = 'rotated-refresh-token-value-0002';
const href = 'https://solscan.io/account/' + mint;
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);

function memoryStore() {
  const db = sqliteAdapter();
  db.database.exec(`CREATE TABLE system_state(key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT);
    CREATE TABLE leases(name TEXT PRIMARY KEY, owner TEXT, expires INTEGER)`);
  return { store: new EvidenceStore(db), db };
}

async function link(store, xUserId, { pro = false, credit = false, expired = false } = {}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await store.putState('account:x:' + xUserId, { id });
  await store.putState('account:profile:' + id, {
    id, displayName: 'Reader', primaryWallet: '', wallets: [], createdAt: now, updatedAt: now, xUserId, xHandle: 'reader',
  });
  if (pro) {
    await store.putState('scan-month:' + id + ':pass', Date.now() + 86_400_000);
    await store.putState('x-reply-optin:' + xUserId, true);
    await store.putState('x-reply-credit:' + xUserId, 5);
  }
  if (expired) await store.putState('scan-month:' + id + ':pass', Date.now() - 1000);
  if (credit) await store.putState('scan-credit:' + id + ':receipt', 1);
  return id;
}

function model() {
  return {
    label: 'Watch', tone: 'watch', symbol: 'BONK', unavailable: false, marketUnread: false,
    figures: [{ label: 'Price', value: '$0.000021', evidence: 'CoinGecko pool', asOf: 'as of 14:02 UTC' }],
    checks: [{ label: 'Watch' }],
  };
}

function mockX({ mentions = [], refresh = [rotated], failMedia = 0, failPost = 0 } = {}) {
  const calls = [];
  let refreshes = 0;
  let mediaTries = 0;
  let postTries = 0;
  const fetchImpl = async (url, init = {}) => {
    const address = String(url);
    const body = typeof init.body === 'string' ? init.body
      : init.body instanceof URLSearchParams ? init.body.toString() : '';
    calls.push({ address, method: init.method || 'GET', body });
    if (address === 'https://api.x.com/2/oauth2/token') {
      const next = refresh[Math.min(refreshes, refresh.length - 1)];
      refreshes += 1;
      return Response.json({ token_type: 'bearer', access_token: 'access-token-value-' + refreshes, refresh_token: next });
    }
    if (address === 'https://api.x.com/2/users/me') return Response.json({ data: { id: '4242', username: 'proofbot' } });
    if (address.startsWith('https://api.x.com/2/users/4242/mentions')) {
      const since = new URL(address).searchParams.get('since_id');
      const data = mentions.filter(row => !since || BigInt(row.id) > BigInt(since));
      return Response.json({ data });
    }
    if (address.endsWith('/media/upload/initialize')) {
      mediaTries += 1;
      if (mediaTries <= failMedia) return new Response('no', { status: 500 });
      return Response.json({ data: { id: '555001' } });
    }
    if (address.endsWith('/append') || address.endsWith('/finalize')) return new Response(null, { status: 200 });
    if (address === 'https://api.x.com/2/tweets') {
      postTries += 1;
      if (postTries <= failPost) return new Response('no', { status: 500 });
      return Response.json({ data: { id: '777001' } }, { status: 201 });
    }
    return new Response('missing', { status: 404 });
  };
  return { fetchImpl, calls, tweets: () => calls.filter(call => call.address === 'https://api.x.com/2/tweets') };
}

function baseEnv(extra = {}) {
  return {
    POT_DEMO: '1',
    POT_X_BOT_ENABLED: 'true',
    POT_X_BOT_DAILY_CAP: '20',
    POT_X_CLIENT_ID: clientId,
    POT_X_CLIENT_SECRET: clientSecret,
    POT_X_BOT_REFRESH_TOKEN: seed,
    ...extra,
  };
}

function stored(db) {
  return db.database.prepare('SELECT key, value_json FROM system_state').all().map(row => row.key + '=' + row.value_json).join('\n');
}

test('parsing keeps the mint or cashtag after the mark and ignores everything else', () => {
  assert.deepEqual(parseXMention('hey 🔎 $bonk please'), { kind: 'cashtag', cashtag: '$BONK', symbol: 'BONK' });
  assert.deepEqual(parseXMention('🔎' + mint + '.'), { kind: 'mint', mint });
  assert.equal(parseXMention('🔎 $BONK,').symbol, 'BONK');
  assert.equal(parseXMention('no mark $BONK ' + mint), null);
  assert.equal(parseXMention('🔎 hello'), null);
  assert.equal(parseXMention('🔎 https://example.com/' + mint), null);
  assert.equal(parseXMention('🔎'), null);
});

test('a cashtag resolves only when one exact mint matches', async () => {
  const one = { kind: 'matches', candidates: [
    { mint, symbol: 'BONK', name: 'Bonk', liquidityUsd: 10 },
    { mint: other, symbol: 'OTHER', name: 'Other', liquidityUsd: 99 },
  ] };
  assert.equal(await resolveXMention(parseXMention('🔎 $bonk'), async () => one), mint);
  const crowded = { kind: 'matches', candidates: [
    { mint, symbol: 'BONK', liquidityUsd: 10 },
    { mint: other, symbol: 'BONK', liquidityUsd: 9 },
  ] };
  assert.equal(await resolveXMention(parseXMention('🔎 $BONK'), async () => crowded), null);
  let called = false;
  assert.equal(await resolveXMention(parseXMention('🔎 ' + mint), async () => { called = true; return one; }), mint);
  assert.equal(called, false);
});

test('the reply has no URL, drops figures without evidence or an as-of time, and does not say Clean on a partial read', () => {
  const clean = composeXReply({
    label: 'Clean', tone: 'safe', symbol: 'BONK', unavailable: false, marketUnread: false,
    figures: [
      { label: 'Price', value: '$0.000021', evidence: 'CoinGecko pool', asOf: 'as of 14:02 UTC' },
      { label: 'Liquidity', value: '$1.2K', evidence: '', asOf: 'as of 14:02 UTC' },
      { label: 'Holders', value: '10', evidence: 'holders', asOf: '' },
      { label: 'Note', value: 'https://example.com/card', evidence: 'link', asOf: 'as of 14:03 UTC' },
    ],
    checks: [{ label: 'Clean' }],
  });
  assert.equal(textHasUrl(clean), false);
  assert.match(clean, /^\$BONK — Clean\nPrice \$0\.000021 as of 14:02 UTC\nData by CoinGecko API$/);
  assert.equal(clean.includes('http'), false);
  assert.equal(clean.includes('example.com'), false);
  const partial = buildVerdictReceipt({
    mint,
    checkedAt: '2026-12-05T21:06:00.000Z',
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 10.00% of mint supply', alert: false, href, source: 'Solana token holders', slot: 4 },
    ],
    lp: { status: 'burned', href },
    market: {
      priceUsd: 1.25, source: 'CoinGecko',
      partials: [{ provider: 'GeckoTerminal', label: 'GeckoTerminal is rate-limited right now, so pool figures are not shown', asOf: '2026-12-05T21:06:00.000Z' }],
    },
    info: {
      kind: 'info', name: 'Fixtureglass', symbol: 'FGLS',
      endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
      holders: { count: 1280, lastUpdated: '2026-12-05T21:06:00.000Z' },
      attribution: 'Data by CoinGecko API',
    },
  });
  const text = composeXReply(partial);
  assert.equal(partial.label, 'Not checked');
  assert.equal(text.includes('Clean'), false);
  assert.equal(textHasUrl(text), false);
  assert.equal(text.includes('https://'), false);
  assert.equal(text.includes('coingecko.com'), false);
  assert.equal(text.includes('solscan'), false);
  assert.equal(text.includes('proofoftouch.com'), false);
  assert.match(text, /Not checked/);
  assert.match(text, /Holders 1,280 as of 21:06 UTC/);
  assert.match(text, /Data by CoinGecko API/);
  assert.equal(text.includes('rate-limited'), false);
  const forced = composeXReply({ label: 'Clean', tone: 'safe', marketUnread: true, symbol: 'BONK', figures: [] });
  assert.equal(forced.includes('Clean'), false);
  assert.equal(textHasUrl(forced), false);
});

test('the kill switch stays off unless it is exactly true, including on the public demo', async () => {
  const { store } = memoryStore();
  const fetchImpl = () => { throw new Error('fetch'); };
  for (const value of [undefined, '', '1', 'TRUE', ' true', 'false']) {
    const env = { POT_DEMO: '1', POT_X_BOT_DAILY_CAP: '5', POT_X_CLIENT_ID: clientId, POT_X_CLIENT_SECRET: clientSecret, POT_X_BOT_REFRESH_TOKEN: seed };
    if (value !== undefined) env.POT_X_BOT_ENABLED = value;
    assert.equal(xBotEnabled(env), false);
    const result = await runXReplyBot({ env, store, fetch: fetchImpl });
    assert.equal(result.status, 'off');
    assert.equal(result.replied, 0);
  }
  const missingCap = await runXReplyBot({
    env: baseEnv({ POT_X_BOT_DAILY_CAP: undefined }), store, fetch: fetchImpl,
  });
  assert.equal(missingCap.status, 'capped-config');
});

test('only a linked account with an active Pro pass gets a reply', async () => {
  const { store } = memoryStore();
  await link(store, '1001');
  await link(store, '1002', { credit: true });
  await link(store, '1003', { expired: true });
  await link(store, '1004', { pro: true });
  assert.equal(await activeProForX(store, '1001'), null);
  assert.equal(await activeProForX(store, '1002'), null);
  assert.equal(await activeProForX(store, '1003'), null);
  assert.equal((await activeProForX(store, '1004'))?.id.length, 36);
  await store.putState('x-reply-optin:' + '1001', true);
  await store.putState('x-reply-credit:' + '1001', 0);
  await store.putState('x-reply-credit:' + '1002', 1);
  const mentions = [
    { id: '10', author_id: '1001', text: '🔎 $BONK' },
    { id: '11', author_id: '1002', text: '🔎 $BONK' },
    { id: '12', author_id: '1003', text: '🔎 $BONK' },
    { id: '13', author_id: '1004', text: '🔎 $BONK' },
    { id: '14', author_id: '1004', text: 'hello' },
    { id: '15', author_id: '4242', text: '🔎 $BONK' },
  ];
  const x = mockX({ mentions });
  const result = await runXReplyBot({
    env: baseEnv(), store, fetch: x.fetchImpl, now: Date.UTC(2026, 11, 6, 12),
    search: async () => ({ kind: 'matches', candidates: [{ mint, symbol: 'BONK', liquidityUsd: 3 }] }),
    readReceipt: async () => model(),
    renderCard: async () => png,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.replied, 1);
  assert.equal(x.tweets().length, 1);
  const posted = JSON.parse(x.tweets()[0].body);
  assert.equal(posted.reply.in_reply_to_tweet_id, '13');
  assert.deepEqual(posted.media.media_ids, ['555001']);
  assert.equal(textHasUrl(posted.text), false);
  assert.match(posted.text, /Watch/);
  assert.match(posted.text, /as of 14:02 UTC/);
  assert.match(posted.text, /Data by CoinGecko API/);
  assert.equal(posted.text.includes('http'), false);
});

test('per-user and global daily caps stop further replies', async () => {
  const { store } = memoryStore();
  const now = Date.UTC(2026, 11, 6, 15);
  assert.equal(await claimXReply(store, { mentionId: '1', xUserId: '7', now, userCap: 1, globalCap: 5 }), 'claimed');
  assert.equal(await claimXReply(store, { mentionId: '2', xUserId: '7', now, userCap: 1, globalCap: 5 }), 'user-cap');
  assert.equal(await claimXReply(store, { mentionId: '3', xUserId: '8', now, userCap: 1, globalCap: 5 }), 'claimed');
  assert.equal(X_BOT_USER_DAILY_CAP >= 1, true);
  const { store: live } = memoryStore();
  await link(live, '2001', { pro: true });
  await link(live, '2002', { pro: true });
  const mentions = [
    { id: '30', author_id: '2001', text: '🔎 ' + mint },
    { id: '31', author_id: '2002', text: '🔎 ' + mint },
  ];
  const x = mockX({ mentions });
  const first = await runXReplyBot({
    env: baseEnv({ POT_X_BOT_DAILY_CAP: '1' }), store: live, fetch: x.fetchImpl, now,
    search: async () => { throw new Error('search'); },
    readReceipt: async () => model(),
    renderCard: async () => png,
  });
  assert.equal(first.replied, 1);
  const second = await runXReplyBot({
    env: baseEnv({ POT_X_BOT_DAILY_CAP: '1' }), store: live, fetch: x.fetchImpl, now,
    search: async () => { throw new Error('search'); },
    readReceipt: async () => model(),
    renderCard: async () => png,
  });
  assert.equal(second.replied, 0);
  assert.equal(x.tweets().length, 1);
});

test('the same mention is never replied to twice, including after a retry', async () => {
  const { store, db } = memoryStore();
  await link(store, '3001', { pro: true });
  const mentions = [{ id: '40', author_id: '3001', text: '🔎 ' + mint }];
  const x = mockX({ mentions });
  const options = {
    env: baseEnv(), store, fetch: x.fetchImpl, now: Date.UTC(2026, 11, 6, 16),
    readReceipt: async () => model(),
    renderCard: async () => png,
  };
  assert.equal((await runXReplyBot(options)).replied, 1);
  assert.equal((await runXReplyBot(options)).replied, 0);
  db.database.prepare("DELETE FROM system_state WHERE key='x-bot:since-id'").run();
  assert.equal((await runXReplyBot(options)).replied, 0);
  assert.equal(x.tweets().length, 1);
  const overlapping = mockX({ mentions });
  const { store: shared } = memoryStore();
  await link(shared, '3001', { pro: true });
  const again = {
    env: baseEnv(), store: shared, fetch: overlapping.fetchImpl, now: Date.UTC(2026, 11, 6, 16),
    readReceipt: async () => model(),
    renderCard: async () => png,
  };
  const pair = await Promise.all([runXReplyBot(again), runXReplyBot(again)]);
  assert.equal(pair.reduce((sum, row) => sum + row.replied, 0), 1);
  assert.equal(overlapping.tweets().length, 1);
});

test('a failed media upload can be retried once, and a sent reply is not repeated', async () => {
  const { store } = memoryStore();
  await link(store, '3002', { pro: true });
  const mentions = [{ id: '41', author_id: '3002', text: '🔎 ' + mint }];
  const x = mockX({ mentions, failMedia: 1 });
  const options = {
    env: baseEnv(), store, fetch: x.fetchImpl, now: Date.UTC(2026, 11, 6, 17),
    readReceipt: async () => model(),
    renderCard: async () => png,
  };
  assert.equal((await runXReplyBot(options)).replied, 0);
  assert.equal((await runXReplyBot(options)).replied, 1);
  assert.equal((await runXReplyBot(options)).replied, 0);
  assert.equal(x.tweets().length, 1);
});

test('the rotated refresh token is stored encrypted and the seed is not reused', async () => {
  const { store, db } = memoryStore();
  await link(store, '4001', { pro: true });
  const logs = [];
  const originals = ['log', 'warn', 'error', 'info'].map(name => [name, console[name]]);
  for (const [name] of originals) console[name] = (...args) => logs.push(args.map(String).join(' '));
  try {
    const x = mockX({ mentions: [{ id: '50', author_id: '4001', text: '🔎 ' + mint }], refresh: [rotated, 'third-refresh-token-value-0003'] });
    const options = {
      env: baseEnv(), store, fetch: x.fetchImpl, now: Date.UTC(2026, 11, 6, 18),
      readReceipt: async () => model(),
      renderCard: async () => png,
    };
    assert.equal((await runXReplyBot(options)).status, 'ok');
    const row = db.database.prepare("SELECT value_json FROM system_state WHERE key='x-bot:refresh'").get();
    assert.equal(row.value_json.includes(seed), false);
    assert.equal(row.value_json.includes(rotated), false);
    assert.equal(row.value_json.includes(clientSecret), false);
    assert.equal(await openSecret(JSON.parse(row.value_json), await botRefreshKey(clientSecret), 'x-bot-refresh'), rotated);
    const dump = stored(db);
    for (const secret of [seed, rotated, clientSecret, 'access-token-value-1']) assert.equal(dump.includes(secret), false);
    assert.equal((await runXReplyBot(options)).status, 'ok');
    const refreshes = x.calls.filter(call => call.address === 'https://api.x.com/2/oauth2/token');
    assert.equal(new URLSearchParams(refreshes[0].body).get('refresh_token'), seed);
    assert.equal(new URLSearchParams(refreshes[1].body).get('refresh_token'), rotated);
    assert.equal(refreshes.every(call => call.body.includes('client_secret')), false);
    const opened = await openSecret(JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key='x-bot:refresh'").get().value_json), await botRefreshKey(clientSecret), 'x-bot-refresh');
    assert.equal(opened, 'third-refresh-token-value-0003');
    assert.equal(logs.join('\n').includes(seed), false);
    assert.equal(logs.join('\n').includes(rotated), false);
    assert.equal(logs.join('\n').includes(clientSecret), false);
  } finally {
    for (const [name, fn] of originals) console[name] = fn;
  }
});

test('the reply bot reads the D1 refresh token before the env seed', async () => {
  const { store } = memoryStore();
  const storedToken = 'd1-refresh-token-value-0009';
  const hex = await botRefreshKey(clientSecret);
  await store.putState('x-bot:refresh', await sealSecret(storedToken, hex, 'x-bot-refresh'));
  const x = mockX({ mentions: [] });
  const result = await runXReplyBot({
    env: baseEnv(), store, fetch: x.fetchImpl, now: Date.UTC(2026, 11, 6, 22),
  });
  assert.equal(result.status, 'ok');
  const sent = new URLSearchParams(x.calls.find(call => call.address === 'https://api.x.com/2/oauth2/token').body).get('refresh_token');
  assert.equal(sent, storedToken);
  assert.notEqual(sent, seed);
});

test('releasing a claim lets that mention be claimed again', async () => {
  const { store } = memoryStore();
  const now = Date.UTC(2026, 11, 6, 19);
  assert.equal(await claimXReply(store, { mentionId: '9', xUserId: '9', now, globalCap: 2 }), 'claimed');
  assert.equal(await claimXReply(store, { mentionId: '9', xUserId: '9', now, globalCap: 2 }), 'duplicate');
  assert.equal(await releaseXReply(store, { mentionId: '9', xUserId: '9', now }), true);
  assert.equal(await claimXReply(store, { mentionId: '9', xUserId: '9', now, globalCap: 2 }), 'claimed');
});

test('url detection fails closed on domains and schemes without flagging ordinary reply text', () => {
  for (const sample of [
    'bit.ly/x', 'foo.ai', 'name.sol', 'example.co', 'sub.domain.xyz/path',
    'www.example.com', 'http://example.com/a', 'https://x.com',
    'see drop.international today', 'mint.cryptocurrency',
  ]) assert.equal(textHasUrl(sample), true, sample);
  for (const sample of [
    '1.25', 'as of 14:02 UTC', '$BONK', 'Data by CoinGecko API',
    '$0.000021', 'Price $1.2K', 'Holders 1,280',
  ]) assert.equal(textHasUrl(sample), false, sample);
});

function failRefreshWrites(store, times, timeline) {
  const run = store.run.bind(store);
  let failed = 0;
  store.run = async (sql, ...args) => {
    const refreshWrite = typeof sql === 'string' && sql.includes('UPDATE system_state') && args[2] === 'x-bot:refresh';
    const lost = typeof args[0] === 'string' && args[0].includes('"lost":true');
    if (refreshWrite && !lost && failed < times) {
      failed += 1;
      throw new Error('refresh store unavailable');
    }
    const result = await run(sql, ...args);
    if (refreshWrite && !lost && result?.meta?.changes === 1) timeline.push('persist');
    return result;
  };
}

function watchUse(fetchImpl, timeline) {
  return async (url, init) => {
    const address = String(url);
    if (address.endsWith('/users/me') || address.includes('/media/') || address === 'https://api.x.com/2/tweets') timeline.push('use');
    return fetchImpl(url, init);
  };
}

test('a refresh-store failure retries, and the new token is saved before it is used', async () => {
  const { store, db } = memoryStore();
  await link(store, '5001', { pro: true });
  const timeline = [];
  failRefreshWrites(store, 2, timeline);
  const x = mockX({ mentions: [{ id: '60', author_id: '5001', text: '🔎 ' + mint }] });
  const result = await runXReplyBot({
    env: baseEnv(), store, fetch: watchUse(x.fetchImpl, timeline), now: Date.UTC(2026, 11, 6, 20),
    readReceipt: async () => model(), renderCard: async () => png,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.replied, 1);
  assert.equal(timeline.filter(item => item === 'persist').length, 1);
  assert.ok(timeline.indexOf('persist') < timeline.indexOf('use'));
  const row = JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key='x-bot:refresh'").get().value_json);
  assert.equal(await openSecret(row, await botRefreshKey(clientSecret), 'x-bot-refresh'), rotated);
  assert.equal(JSON.stringify(result).includes(rotated), false);
});

test('a refresh store that never succeeds does not post or reuse the dead token', async () => {
  const { store, db } = memoryStore();
  await link(store, '5002', { pro: true });
  failRefreshWrites(store, 9, []);
  const x = mockX({ mentions: [{ id: '61', author_id: '5002', text: '🔎 ' + mint }] });
  const result = await runXReplyBot({
    env: baseEnv(), store, fetch: x.fetchImpl, now: Date.UTC(2026, 11, 6, 21),
    readReceipt: async () => model(), renderCard: async () => png,
  });
  assert.equal(result.status, 'refresh-not-stored');
  assert.equal(result.replied, 0);
  assert.equal(x.tweets().length, 0);
  assert.equal(x.calls.some(call => String(call.address).endsWith('/users/me')), false);
  assert.equal(JSON.parse(db.database.prepare("SELECT value_json FROM system_state WHERE key='x-bot:refresh'").get().value_json).lost, true);
  const next = mockX({ mentions: [{ id: '62', author_id: '5002', text: '🔎 ' + mint }] });
  const again = await runXReplyBot({
    env: baseEnv(), store, fetch: next.fetchImpl, now: Date.UTC(2026, 11, 6, 21, 2),
    readReceipt: async () => model(), renderCard: async () => png,
  });
  assert.equal(again.status, 'refresh-lost');
  assert.equal(again.replied, 0);
  assert.equal(next.calls.some(call => call.address === 'https://api.x.com/2/oauth2/token'), false);
  assert.equal(next.tweets().length, 0);
  assert.equal(JSON.stringify(again).includes(seed), false);
  assert.equal(JSON.stringify(again).includes(rotated), false);
});

test('the public demo cron calls the bot directly and is not an allowlisted HTTP route', () => {
  const worker = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const scheduled = worker.slice(worker.indexOf('async scheduled'));
  assert.match(scheduled, /runXReplyBot/);
  assert.equal(scheduled.includes('publicAlphaRequest'), false);
  assert.equal(scheduled.includes('stagingGate'), false);
  assert.match(worker, /publicAlphaRequest\(request, env\)/);
});

test('a failed post restores one credit, a second restore is a no-op, and the retry spends it once', async () => {
  assert.equal(X_REPLY_PRO_CREDITS, 5);
  const { store, db } = memoryStore();
  const now = Date.UTC(2026, 11, 6, 22);
  await link(store, '5101', { pro: true });
  await store.putState('x-reply-credit:' + '5101', 1);
  await store.putState('x-reply-credit-cap:' + '5101', 1);
  const mentions = [{ id: '90', author_id: '5101', text: '🔎 ' + mint }];
  const x = mockX({ mentions, failPost: 1 });
  const options = {
    env: baseEnv(), store, fetch: x.fetchImpl, now,
    search: async () => ({ kind: 'matches', candidates: [{ mint, symbol: 'BONK', liquidityUsd: 3 }] }),
    readReceipt: async () => model(), renderCard: async () => png,
  };
  assert.equal((await runXReplyBot(options)).replied, 0);
  assert.equal(await xReplyCredits(store, '5101'), 1);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key='x-bot:reply:90'").get().n, 0);
  assert.equal(await restoreXReplyCredit(store, '5101', now, '90'), false);
  assert.equal(await xReplyCredits(store, '5101'), 1);
  await store.putState('x-reply-credit:' + '5102', 5);
  await store.putState('x-reply-credit-cap:' + '5102', X_REPLY_PRO_CREDITS);
  await link(store, '5102', { pro: true });
  assert.equal(await restoreXReplyCredit(store, '5102', now, '91'), false);
  assert.equal(await xReplyCredits(store, '5102'), 5);
  assert.equal((await runXReplyBot(options)).replied, 1);
  assert.equal(await xReplyCredits(store, '5101'), 0);
  assert.equal(await restoreXReplyCredit(store, '5101', now, '90'), false);
  assert.equal(await xReplyCredits(store, '5101'), 0);
});

test('a redirected X reply token request fails and logs only the status and host', async () => {
  const { store, db } = memoryStore();
  const secret = 'refresh-token-must-not-log';
  const logs = [];
  const write = console.error;
  console.error = (...args) => { logs.push(args); };
  let calls = 0;
  try {
    const result = await runXReplyBot({
      env: baseEnv({ POT_X_BOT_REFRESH_TOKEN: secret }),
      store,
      fetch: async (url, init) => {
        calls += 1;
        assert.equal(init.redirect, 'manual');
        assert.equal(String(url), 'https://api.x.com/2/oauth2/token');
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/hook?refresh_token=' + secret + '&code=' + clientSecret },
        });
      },
    });
    assert.equal(result.status, 'auth');
    assert.equal(result.replied, 0);
  } finally {
    console.error = write;
    db.database.close();
  }
  assert.equal(calls, 1);
  assert.deepEqual(logs, [['x-reply:token', 302, 'evil.example']]);
  const text = JSON.stringify(logs);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes(clientSecret), false);
  assert.equal(text.includes('refresh_token'), false);
  assert.equal(text.includes('/hook'), false);
});
