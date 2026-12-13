import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test, { after, beforeEach } from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { STAGING_ORIGIN } from '../lib/proof/site-origins.mjs';
import { canonicalJson } from '../lib/proof/store.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';

const origin = 'https://proofoftouch.com';
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { sqliteAdapter } from '${new URL('../services/sqlite.mjs', import.meta.url).href}';
  export const db = sqliteAdapter();
  db.database.exec("CREATE TABLE system_state(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT); CREATE TABLE leases(name TEXT PRIMARY KEY,owner TEXT,expires INTEGER)");
  export const env = { DB: db, POT_RATE_SALT: 'rate-salt-value-16' };
`);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: fixtureUrl, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const file = /\.(?:mjs|ts|tsx|js|css)$/.test(rest) ? rest : rest + '.ts';
    return { url: new URL('../' + file, import.meta.url).href, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:mjs|ts|tsx|js|json|css)$/.test(specifier)
    && context.parentURL?.includes('/lib/proof/')) {
    return { url: new URL(specifier + '.ts', context.parentURL).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { db, env } = await import(fixtureUrl);
const challenge = await import('../app/api/auth/wallet/challenge/route.ts');
const verify = await import('../app/api/auth/wallet/verify/route.ts');
const logout = await import('../app/api/auth/logout/route.ts');
const pricing = await import('../app/api/pricing/route.ts');
const { session } = await import('../lib/proof/access.ts');
const logs = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  const original = console[level];
  console[level] = (...args) => {
    logs.push(args.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join(' '));
    original(...args);
  };
}
after(() => { hook.deregister(); db.database.close(); });
beforeEach(() => {
  db.database.exec('DELETE FROM system_state; DELETE FROM leases');
  delete env.POT_STAGING_GATE;
  delete env.POT_RECEIVING_WALLET;
  logs.length = 0;
});

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const address = encode58(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
  return { address, privateKey };
}
function signatureFor(privateKey, message) {
  return [...sign(null, Buffer.from(message), privateKey)];
}
function post(route, path, body, { originHeader = origin, cookie = '' } = {}) {
  const headers = { origin: originHeader, 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  return route.POST(new Request(origin + path, { method: 'POST', headers, body: JSON.stringify(body) }));
}
const demo = { POT_DEMO: '1', POT_X_CLIENT_ID: 'runtime-x-client', POT_X_CLIENT_SECRET: 'runtime-x-secret' };

test('a SIWS challenge is server-built, single-use, and ignores a client message', async () => {
  const wallet = keypair();
  const issued = await post(challenge, '/api/auth/wallet/challenge', {
    address: wallet.address, message: 'please sign this instead', purpose: 'signin',
  });
  assert.equal(issued.status, 200);
  const explored = await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address, action: 'explore' });
  assert.equal(explored.status, 400);
  const body = await issued.json();
  assert.match(body.nonce, /^[0-9a-f]{32}$/);
  assert.equal(body.message.includes('please sign this instead'), false);
  assert.match(body.message, /^proofoftouch\.com wants you to sign in with your Solana account:\n/);
  assert.match(body.message, new RegExp('^proofoftouch\\.com wants you to sign in with your Solana account:\\n' + wallet.address + '\\n\\nSign in to Proof of Touch\\.'));
  assert.match(body.message, /URI: https:\/\/proofoftouch\.com\nVersion: 1\nChain ID: mainnet\nNonce: [0-9a-f]{32}\n/);
  assert.equal(body.input.domain, 'proofoftouch.com');
  assert.equal(body.input.chainId, 'mainnet');
  assert.equal(body.input.nonce, body.nonce);
  const issuedAt = Date.parse(body.input.issuedAt);
  const expiration = Date.parse(body.input.expirationTime);
  assert.equal(expiration - issuedAt, 5 * 60 * 1000);
  assert.equal(logs.join('\n').includes(body.nonce), false);

  const other = keypair();
  const signature = signatureFor(wallet.privateKey, body.message);
  const badOrigin = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: body.nonce, signature, signedMessage: body.message,
  }, { originHeader: 'https://evil.example' });
  assert.equal(badOrigin.status, 403);
  assert.equal((await badOrigin.json()).error, 'origin');

  const short = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: body.nonce, signature: signature.slice(0, 63), signedMessage: body.message,
  });
  assert.equal(short.status, 400);
  assert.equal((await short.json()).error, 'signature');

  const tampered = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: body.nonce, signature, signedMessage: body.message + ' ',
  });
  assert.equal(tampered.status, 400);
  assert.equal((await tampered.json()).error, 'message');

  const fresh = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address })).json();
  const wrongKey = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: fresh.nonce, signature: signatureFor(other.privateKey, fresh.message), signedMessage: fresh.message,
  });
  assert.equal(wrongKey.status, 400);
  assert.equal((await wrongKey.json()).error, 'key');

  const again = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address })).json();
  const mismatch = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: again.nonce, signature: signatureFor(wallet.privateKey, again.message), signedMessage: again.message, purpose: 'link',
  });
  assert.equal(mismatch.status, 400);
  assert.equal((await mismatch.json()).error, 'purpose');

  const live = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address })).json();
  const row = db.database.prepare("SELECT key, value_json FROM system_state WHERE key=?").get('challenge:' + live.nonce);
  const stored = JSON.parse(row.value_json);
  stored.expires = Date.now() - 1000;
  db.database.prepare('UPDATE system_state SET value_json=? WHERE key=?').run(canonicalJson(stored), row.key);
  const expired = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: live.nonce, signature: signatureFor(wallet.privateKey, live.message), signedMessage: live.message,
  });
  assert.equal(expired.status, 400);
  assert.equal((await expired.json()).error, 'expired');

  const okBody = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address })).json();
  const ok = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: okBody.nonce, signature: signatureFor(wallet.privateKey, okBody.message), signedMessage: okBody.message,
  });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=86400']) assert.ok(cookie.includes(flag), flag);
  assert.equal(cookie.includes('Domain='), false);
  const token = cookie.split(';')[0].slice('pot_session='.length);
  assert.match(token, /^[0-9a-f]{64}$/);
  const signed = await session(new Request(origin + '/account', { headers: { cookie: 'pot_session=' + token } }));
  assert.equal(signed.kind, 'wallet');
  assert.equal(signed.address, wallet.address);
  assert.match(signed.accountId, /^[0-9a-f-]{36}$/i);
  const replay = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: okBody.nonce, signature: signatureFor(wallet.privateKey, okBody.message), signedMessage: okBody.message,
  }, { cookie: 'pot_session=' + token });
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).error, 'replay');
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%'").get().n, 1);

  const rotated = await (await post(challenge, '/api/auth/wallet/challenge', { address: wallet.address })).json();
  const next = await post(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: rotated.nonce, signature: signatureFor(wallet.privateKey, rotated.message), signedMessage: rotated.message,
  }, { cookie: 'pot_session=' + token });
  assert.equal(next.status, 409);
  assert.equal((await next.json()).error, 'link_required');
  assert.equal((await session(new Request(origin + '/account', { headers: { cookie: 'pot_session=' + token } }))).address, wallet.address);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%'").get().n, 1);
  const gone = await logout.POST(new Request(origin + '/api/auth/logout', {
    method: 'POST', headers: { origin, 'content-type': 'application/json', cookie: 'pot_session=' + token }, body: '{}',
  }));
  assert.equal(gone.status, 200);
  assert.match(gone.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(db.database.prepare("SELECT COUNT(*) n FROM system_state WHERE key LIKE 'session:%'").get().n, 0);
  const text = logs.join('\n');
  for (const secret of [okBody.nonce, rotated.nonce, okBody.message]) assert.equal(text.includes(secret), false, secret);
});

test('the public alpha allows only the sign-in wallet routes', () => {
  for (const path of ['/api/auth/wallet/challenge', '/api/auth/wallet/verify', '/api/auth/logout']) {
    const allowed = publicAlphaRequest(new Request(origin + path, { method: 'POST' }), demo);
    assert.equal(allowed instanceof Response, false, path);
    assert.equal(publicAlphaRequest(new Request(origin + path), demo).status, 404, path + ' GET');
    assert.equal(publicAlphaRequest(new Request(origin + path + '?x=1', { method: 'POST' }), demo).status, 404, path + ' query');
    assert.equal(publicAlphaRequest(new Request(origin + path + '/extra', { method: 'POST' }), demo).status, 404, path + ' prefix');
    assert.equal(workspaceGate(path, 'POST', new URLSearchParams()), null, path);
  }
  assert.equal(publicAlphaRequest(new Request(origin + '/api/wallet', { method: 'POST' }), demo).status, 404);
});

test('staging wallet sign-in opens staging checkout and keeps its session on staging', async () => {
  env.POT_STAGING_GATE = '1';
  const wallet = keypair();
  env.POT_RECEIVING_WALLET = keypair().address;
  const send = (route, path, body, cookie) => route.POST(new Request(STAGING_ORIGIN + path, {
    method: 'POST',
    headers: { origin: STAGING_ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  }));
  const request = await send(challenge, '/api/auth/wallet/challenge', { address: wallet.address });
  assert.equal(request.status, 200);
  const issued = await request.json();
  assert.equal(issued.input.domain, new URL(STAGING_ORIGIN).host);
  assert.equal(issued.input.uri, STAGING_ORIGIN);
  const verified = await send(verify, '/api/auth/wallet/verify', {
    address: wallet.address, nonce: issued.nonce, signature: signatureFor(wallet.privateKey, issued.message),
  });
  assert.equal(verified.status, 200);
  const cookie = verified.headers.get('set-cookie').split(';')[0];
  assert.equal((await session(new Request(STAGING_ORIGIN + '/account', { headers: { cookie } }))).address, wallet.address);
  assert.equal(await session(new Request(origin + '/account', { headers: { cookie } })), null);
  const order = await pricing.POST(new Request(STAGING_ORIGIN + '/api/pricing', {
    method: 'POST',
    headers: { origin: STAGING_ORIGIN, 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: 'plan=credits-20&rail=USDC',
  }));
  assert.equal(order.status, 303);
  const receiptUrl = new URL(order.headers.get('location'));
  assert.equal(receiptUrl.origin, STAGING_ORIGIN);
  assert.equal(receiptUrl.pathname, '/pricing');
  assert.match(receiptUrl.searchParams.get('order'), /^[0-9a-f-]{36}$/);
  const crossOrigin = await pricing.POST(new Request(STAGING_ORIGIN + '/api/pricing', {
    method: 'POST', headers: { origin, cookie },
  }));
  assert.equal(crossOrigin.status, 403);
  assert.equal((await send(logout, '/api/auth/logout', {}, cookie)).status, 200);
  assert.equal(await session(new Request(STAGING_ORIGIN + '/account', { headers: { cookie } })), null);
});

test('signed-out pricing says Sign in to pay, and the client never signs a transaction', async () => {
  const page = await pricing.POST(new Request(origin + '/api/pricing', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'plan=pro-30',
  }));
  assert.equal(page.status, 401);
  const html = await page.text();
  assert.match(html, /<h1>Sign in to pay<\/h1>/);
  assert.match(html, /<a href="\/account">Sign in to pay<\/a>/);
  assert.equal(html.includes('Connect wallet'), false);
  const desk = readFileSync(new URL('../components/pricing-desk.tsx', import.meta.url), 'utf8');
  assert.match(desk, /Sign in to pay/);
  assert.equal(desk.includes("/?view=account"), false);
  const client = readFileSync(new URL('../components/wallet-sign-in.tsx', import.meta.url), 'utf8');
  assert.match(client, /solana:signIn/);
  assert.match(client, /solana:signMessage/);
  assert.match(client, /signExact/);
  assert.match(client, /This wallet can't sign messages/);
  assert.equal(client.includes('signAndSendTransaction'), false);
  assert.equal(client.includes('signTransaction'), false);
  assert.equal(/seed phrase|private key/i.test(client), false);
  const privacy = readFileSync(new URL('../components/legal-pages.tsx', import.meta.url), 'utf8');
  assert.match(privacy, /Wallet sign-in stores the public address and a short-lived nonce/);
});
