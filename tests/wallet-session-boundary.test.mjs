import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { setWalletPaymentApproving } from '../lib/proof/wallet-session-client.mjs';

const require = createRequire(import.meta.url), ts = require('typescript');
const hooksUrl = 'data:text/javascript;base64,' + Buffer.from(`
import { Fragment } from '${pathToFileURL(require.resolve('react')).href}';
export { Fragment };
export const useState = (...args) => globalThis.__boundaryHooks.useState(...args);
export const useRef = (...args) => globalThis.__boundaryHooks.useRef(...args);
export const useEffect = (...args) => globalThis.__boundaryHooks.useEffect(...args);
`).toString('base64');
const source = await readFile(new URL('../components/wallet-session-boundary.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/import \{[^}]+\} from 'react';/, `import { Fragment, useEffect, useRef, useState } from '${hooksUrl}';`)
  .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
  .replace("'@/lib/proof/wallet-session-client.mjs'", JSON.stringify(new URL('../lib/proof/wallet-session-client.mjs', import.meta.url).href))
  .replace("'@/lib/proof/wallet-connect.mjs'", JSON.stringify(new URL('../lib/proof/wallet-connect.mjs', import.meta.url).href));
const { default: WalletSessionBoundary } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

const address = '3qywYFmCbouvC2EDKbe7FSDxgjYFPcJ1V2nYtSvKAmCV';
const next = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { for (let i = 0; i < 6; i++) await next(); };
function memory() {
  const values = new Map();
  return { getItem: key => values.has(key) ? values.get(key) : null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}
function harness() {
  let cursor = 0; const slots = [], effects = [];
  globalThis.__boundaryHooks = {
    useState(value) { const index = cursor++; if (!(index in slots)) slots[index] = typeof value === 'function' ? value() : value; return [slots[index], nextValue => slots[index] = typeof nextValue === 'function' ? nextValue(slots[index]) : nextValue]; },
    useRef(value) { const index = cursor++; if (!(index in slots)) slots[index] = { current: value }; return slots[index]; },
    useEffect(callback) { const index = cursor++; if (!(index in slots)) { slots[index] = true; effects.push(callback); } },
  };
  const render = () => { cursor = 0; return WalletSessionBoundary({ children: 'private account' }); };
  render();
  return { render, mount: () => effects[0]() };
}

function standardWallet(accountAddress) {
  let accounts = [{ address: accountAddress, chains: ['solana:mainnet'], features: ['solana:signMessage', 'solana:signAndSendTransaction'] }];
  const listeners = new Set();
  return {
    name: 'Phantom', chains: ['solana:mainnet'],
    get accounts() { return accounts; },
    features: {
      'standard:connect': { connect: async () => ({ accounts }) },
      'standard:events': { on(_event, listener) { listeners.add(listener); return () => listeners.delete(listener); } },
      'solana:signMessage': { signMessage: async () => [{ signature: new Uint8Array(64) }] },
      'solana:signAndSendTransaction': { supportedTransactionVersions: ['legacy'], signAndSendTransaction: async () => [{ signature: new Uint8Array(64) }] },
    },
    listenerCount: () => listeners.size,
    emit(nextAccounts) { accounts = nextAccounts; for (const listener of [...listeners]) listener({ accounts }); },
  };
}
function install(t, fetch) {
  const names = ['window', 'document', 'sessionStorage', 'fetch', '__boundaryHooks'];
  const original = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const store = memory();
  const wallet = standardWallet(address);
  const window = new EventTarget();
  window.localStorage = store;
  window.addEventListener('wallet-standard:app-ready', event => event.detail.register(wallet));
  const document = new EventTarget();
  document.visibilityState = 'visible';
  document.hidden = false;
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: store, configurable: true, writable: true });
  globalThis.fetch = fetch;
  t.after(() => {
    setWalletPaymentApproving(false);
    for (const name of names) {
      const descriptor = original.get(name);
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  return { wallet, document };
}

test('the session boundary does not restore, revoke, clear, or remount during payment approval', async t => {
  const calls = [];
  const { wallet, document } = install(t, async url => { calls.push(String(url)); return Response.json({ signedIn: true, address, ok: true }); });
  const ui = harness(), cleanup = ui.mount();
  await flush();
  assert.equal(wallet.listenerCount(), 2);
  assert.equal(calls.length, 1);
  setWalletPaymentApproving(true);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  wallet.emit([]);
  wallet.emit([{ address: 'So11111111111111111111111111111111111111112', chains: ['solana:mainnet'], features: ['solana:signMessage'] }]);
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(wallet.listenerCount(), 2);
  assert.equal(String(ui.render().key), '0');
  assert.match(renderToStaticMarkup(ui.render()), /private account/);
  assert.doesNotMatch(renderToStaticMarkup(ui.render()), /Wallet session ended/);
  setWalletPaymentApproving(false);
  wallet.emit([]);
  assert.match(renderToStaticMarkup(ui.render()), /Wallet session ended/);
  cleanup?.();
});

test('a session read that finishes during payment approval cannot clear the page', async t => {
  let release;
  let calls = 0;
  const { wallet, document } = install(t, async () => {
    calls++;
    if (calls === 1) return Response.json({ signedIn: true, address });
    return new Promise(resolve => { release = () => resolve(Response.json({ signedIn: false })); });
  });
  const ui = harness(), cleanup = ui.mount();
  await flush();
  assert.equal(wallet.listenerCount(), 2);
  document.dispatchEvent(new Event('visibilitychange'));
  await next();
  assert.equal(calls, 2);
  setWalletPaymentApproving(true);
  release();
  await flush();
  assert.equal(String(ui.render().key), '0');
  assert.equal(wallet.listenerCount(), 2);
  assert.match(renderToStaticMarkup(ui.render()), /private account/);
  assert.doesNotMatch(renderToStaticMarkup(ui.render()), /Wallet session ended/);
  setWalletPaymentApproving(false);
  cleanup?.();
});

test('the nested signed-in identity restores the provider and a guest 401 clears it', async t => {
  let status = 200;
  const { wallet, document } = install(t, async url => {
    assert.equal(url, '/api/account/me');
    if (status !== 200) return Response.json({ signedIn: false }, { status });
    return Response.json({ signedIn: true, identities: { wallets: [
      { address: 'So11111111111111111111111111111111111111112', primary: true, signedIn: false },
      { address, signedIn: true },
    ] } });
  });
  const ui = harness(), cleanup = ui.mount();
  await flush();
  assert.equal(wallet.listenerCount(), 2);
  status = 503;
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(wallet.listenerCount(), 2, 'an unavailable account read is not a logout');
  status = 401;
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(wallet.listenerCount(), 0);
  assert.equal(String(ui.render().key), '1');
  cleanup?.();
});
