import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), ts = require('typescript');
const workspace = await readFile(new URL('../components/wallet-workspace.tsx', import.meta.url), 'utf8');
const source = `import { adminAccessProblem } from '${new URL('../lib/proof/account-security.mjs', import.meta.url).href}';
import { advanceWalletSessionRevision, bindSignedWalletProvider, notifyWalletSession, providerAddress, serializeWalletMutation } from '${new URL('../lib/proof/wallet-session-client.mjs', import.meta.url).href}';\n`
  + workspace.slice(workspace.indexOf('export async function walletApi'), workspace.indexOf('function save('));
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { readWorkspaceAccount, walletApi } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const first = '3qywYFmCbouvC2EDKbe7FSDxgjYFPcJ1V2nYtSvKAmCV', second = 'So11111111111111111111111111111111111111112';
const next = () => new Promise(resolve => setImmediate(resolve));
function actionOf(url, options) {
  const path = String(url);
  if (path.includes('/api/auth/wallet/verify')) return 'verify';
  if (path.includes('/api/auth/logout')) return 'logout';
  if (path.includes('/api/auth/wallet/challenge')) return 'challenge';
  return JSON.parse(options.body).action;
}
function browser(t) {
  const descriptors = new Map(['window', 'fetch'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const events = [], sync = [], target = new EventTarget(), storage = new Map();
  target.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => {
    storage.set(key, value); if (key === 'pot-wallet-session-sync-v1') sync.push(JSON.parse(value));
  } };
  for (const name of ['pot-wallet-provider-bound', 'pot-wallet-session-changed']) target.addEventListener(name, event => events.push([name, event.detail]));
  Object.defineProperty(globalThis, 'window', { value: target, writable: true, configurable: true });
  t.after(() => { for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
  return { events, sync };
}

test('wallet changed before verification never sends a sign-in request', async t => {
  const { events } = browser(t); let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ address: first }); };
  await assert.rejects(walletApi('verify', { nonce: 'test' }, { provider: { publicKey: second }, address: first }), /wallet changed while signing/);
  assert.equal(calls, 0); assert.deepEqual(events, []);
});

test('a provider switch during verification immediately revokes the new cookie before publishing any admin session', async t => {
  const { events, sync } = browser(t), provider = { publicKey: first }, actions = [];
  globalThis.fetch = async (url, options) => {
    const action = actionOf(url, options); actions.push(action);
    if (action === 'verify') { provider.publicKey = second; return Response.json({ address: first }); }
    return Response.json({ ok: true });
  };
  await assert.rejects(walletApi('verify', { nonce: 'test' }, { provider, address: first }), /wallet changed while signing/);
  assert.deepEqual(actions, ['verify', 'logout']);
  assert.deepEqual(events.map(([name, detail]) => [name, detail.action]), [['pot-wallet-session-changed', 'invalidating'], ['pot-wallet-session-changed', 'logout']]);
  assert.equal(sync.at(-1).action, 'logout'); assert.equal(JSON.stringify(sync).includes(first), false);
});

test('failed compensating logout blocks private views with a retry notice instead of announcing the newly issued session', async t => {
  const { events, sync } = browser(t), provider = { publicKey: first };
  globalThis.fetch = async (url, options) => {
    if (actionOf(url, options) === 'verify') { provider.publicKey = second; return Response.json({ address: first }); }
    return Response.json({ error: 'Unavailable' }, { status: 503 });
  };
  await assert.rejects(walletApi('verify', {}, { provider, address: first }), /sign-out could not be confirmed/);
  assert.deepEqual(events.map(([name, detail]) => [name, detail.action]), [['pot-wallet-session-changed', 'invalidating'], ['pot-wallet-session-changed', 'logout-error']]);
  assert.deepEqual(sync.map(row => row.action), ['invalidating', 'logout-error']);
  assert.equal(sync[0].revision, sync[1].revision, 'failed revocation remains tied to the newly created session');
});

test('successful sign-in binds the exact signer before notifying account views and linked wallets do not replace it', async t => {
  const { events, sync } = browser(t), provider = { publicKey: first };
  globalThis.fetch = async () => Response.json({ address: first });
  await walletApi('verify', {}, { provider, address: first });
  assert.equal(events[0][0], 'pot-wallet-provider-bound'); assert.equal(events[0][1].provider, provider);
  assert.equal(events[0][1].address, first); assert.equal(events[1][1].action, 'verify');
  assert.equal(sync[0].action, 'verify'); assert.equal(JSON.stringify(sync).includes(first), false);
  assert.equal(typeof sync[0].revision, 'string');
  globalThis.fetch = async () => Response.json({ linked: true, address: second });
  await walletApi('verify', {}, { provider: { publicKey: second }, address: second });
  assert.equal(events.length, 2); assert.equal(sync.length, 1);
});

test('an in-flight sign-out completes before a later sign-in can set a new session cookie', async t => {
  const { events } = browser(t), calls = []; let finishLogout;
  globalThis.fetch = async (url, options) => {
    const action = actionOf(url, options); calls.push(action);
    if (action === 'logout') return new Promise(resolve => finishLogout = () => resolve(Response.json({ ok: true })));
    return Response.json({ address: first });
  };
  const logout = walletApi('logout'), verify = walletApi('verify', {}, { provider: { publicKey: first }, address: first });
  await next(); assert.deepEqual(calls, ['logout']);
  finishLogout(); await Promise.all([logout, verify]);
  assert.deepEqual(calls, ['logout', 'verify']);
  assert.deepEqual(events.filter(([name]) => name === 'pot-wallet-session-changed').map(([, detail]) => detail.action), ['logout', 'verify']);
});

test('account and portfolio accept the guest response while surfacing staging and network errors', async t => {
  browser(t);
  globalThis.fetch = async url => {
    assert.equal(url, '/api/account/me');
    return Response.json({ signedIn: false }, { status: 401 });
  };
  assert.deepEqual(await readWorkspaceAccount(), { signedIn: false });
  globalThis.fetch = async () => Response.json({ error: 'staging_session_expired' }, { status: 401 });
  await assert.rejects(readWorkspaceAccount(), /Staging sign-in expired/);
  globalThis.fetch = async () => Response.json({ signedIn: false }, { status: 503 });
  await assert.rejects(readWorkspaceAccount(), /Account unavailable/);
});
