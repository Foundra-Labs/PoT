import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browser, chromeBin } from './chrome-browser.mjs';
import { encode58 } from '../lib/proof/core.mjs';
import { issueWalletChallenge } from '../lib/proof/siws.mjs';
import { PHANTOM_DOWNLOAD } from '../lib/proof/wallet-open.mjs';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);

test('public pages that open the wallet picker mount a listener in the public shell', () => {
  const shell = readFileSync(new URL('../components/public-proof-shell.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  const wallet = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  const picker = readFileSync(new URL('../components/wallet-picker.tsx', import.meta.url), 'utf8');
  assert.equal((home.match(/onClick=\{\(\) => openWalletPicker\(\)\}/g) || []).length, 1);
  assert.equal((wallet.match(/onClick=\{\(\) => openWalletPicker\(\)\}/g) || []).length, 2);
  assert.match(shell, /<WalletSignIn \/>/);
  assert.match(shell, /<PublicWalletPickerHost \/>/);
  assert.equal(shell.includes('ToolbarWallet'), false);
  assert.equal(shell.includes('>Sign in<'), false);
  assert.match(picker, /export function PublicWalletPickerHost/);
  assert.match(picker, /addEventListener\(OPEN_WALLET_PICKER/);
  assert.match(picker, /mode="public-key"/);
  assert.match(picker, /labelId="wallet-picker-public"/);
  assert.equal(picker.includes('desired.current'), false);
  assert.match(picker, /Install Phantom/);
  assert.match(picker, /PHANTOM_DOWNLOAD/);
  assert.match(picker, /pathname !== '\/account'/);
});

function loadEsbuild() {
  try { return require('esbuild'); } catch { /* pnpm may leave it unhoisted */ }
  const store = fileURLToPath(new URL('../node_modules/.pnpm/', import.meta.url));
  const packed = readdirSync(store).find(entry => entry.startsWith('esbuild@'));
  if (!packed) throw new Error('esbuild is not installed');
  return createRequire(join(store, packed, 'node_modules/esbuild/package.json'))('esbuild');
}

test('public wallet dialog', async t => {
  assert.ok(chromeBin(), 'google-chrome is required');
  const esbuild = loadEsbuild();
  const fixture = `import { createRoot } from 'react-dom/client';
import { SolanaSignIn, SolanaSignMessage } from '@solana/wallet-standard-features';
import { openWalletPicker, PublicWalletPickerHost } from '@/components/wallet-picker';
import { WalletSignIn } from '@/components/wallet-sign-in';

if (window.__challenge) {
  const { address } = window.__challenge.input;
  window.__address = address;
  window.__connected = 0;
  window.__signed = 0;
  window.__calls = [];
  window.fetch = async (path, options) => {
    if (path === '/api/account/me') return Response.json({ signedIn: false }, { status: 401 });
    window.__calls.push({ path, body: JSON.parse(options.body) });
    if (path === '/api/auth/wallet/challenge') return Response.json(window.__challenge);
    if (path === '/api/auth/wallet/verify') return Response.json({ error: 'expired' }, { status: 400 });
    throw Error('Unexpected request');
  };
  const account = { address, publicKey: new Uint8Array(32).fill(9), chains: ['solana:mainnet'], features: [SolanaSignMessage] };
  const listeners = new Set();
  const signature = new Uint8Array(64).fill(1);
  const wallet = {
    name: 'Phantom',
    chains: ['solana:mainnet'],
    accounts: [account],
    features: {
      'standard:connect': { connect: async () => {
        window.__connected += 1;
        if (window.__defer) await new Promise(resolve => { window.__finish = resolve; });
        return { accounts: [account] };
      } },
      'standard:events': { on(_event, listen) { listeners.add(listen); return () => listeners.delete(listen); } },
      [SolanaSignMessage]: { signMessage: async ({ message }) => {
        window.__signed += 1;
        window.__message = new TextDecoder().decode(message);
        if (window.__deferSignature) await new Promise(resolve => { window.__finishSign = resolve; });
        return [{ signature, signedMessage: message }];
      } },
    },
  };
  window.__switch = address => {
    wallet.accounts = [{ ...account, address, publicKey: new Uint8Array(32).fill(8) }];
    for (const listen of [...listeners]) listen({ accounts: wallet.accounts });
  };
  if (location.search === '?siws') {
    account.features.push(SolanaSignIn);
    wallet.features[SolanaSignIn] = { signIn: async input => {
      window.__signInInput = input;
      if (window.__reject) throw Object.assign(Error('User rejected'), { code: 4001 });
      return [{ signature, account, signedMessage: new TextEncoder().encode(window.__challenge.message) }];
    } };
  }
  window.addEventListener('wallet-standard:app-ready', event => { event.detail.register(wallet); });
}

createRoot(document.getElementById('root')).render(<>
  <PublicWalletPickerHost />
  <WalletSignIn />
  <button type="button" onClick={() => openWalletPicker()}>Connect wallet</button>
  <button type="button" onClick={() => openWalletPicker()}>Connect wallet</button>
  <button type="button" onClick={() => openWalletPicker()}>Connect wallet</button>
  <button id="reconnect" type="button" onClick={() => openWalletPicker({ expectedAddress: window.__address || 'unavailable' })}>Reconnect</button>
  <button id="pricing-signin" type="button" onClick={() => openWalletPicker({ intent: 'signin' })}>Sign in to pay</button>
  <button type="button" data-wallet-sign="phantom">Continue with Phantom</button>
  <button type="button" data-wallet-link data-wallet-purpose="link">Link another wallet</button>
</>);
`;
  const { outputFiles } = await esbuild.build({
    absWorkingDir: fileURLToPath(root),
    nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
    stdin: { contents: fixture, loader: 'tsx', resolveDir: fileURLToPath(root) },
    bundle: true,
    format: 'esm',
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'app-aliases',
      setup(build) {
        const withExt = base => {
          for (const ext of ['.tsx', '.ts', '.mjs', '.js', '.json']) {
            try { readFileSync(base + ext); return base + ext; } catch { /* next */ }
            try { readFileSync(base + '/index' + ext); return base + '/index' + ext; } catch { /* next */ }
          }
          return base;
        };
        build.onResolve({ filter: /^@\// }, args => ({ path: withExt(new URL(args.path.slice(2), root).pathname) }));
        build.onResolve({ filter: /^\.\.?\// }, args => {
          const base = new URL(args.path, 'file://' + args.resolveDir + '/').pathname;
          const resolved = withExt(base);
          return resolved === base ? null : { path: resolved };
        });
        build.onResolve({ filter: /\.css$/ }, () => ({ path: 'css-stub', namespace: 'css-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
          contents: 'export default new Proxy({}, { get: (_, key) => String(key) })',
          loader: 'js',
        }));
      },
    }],
  });
  const bundle = outputFiles[0].contents;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(bundle);
      return;
    }
    const challenge = url.pathname === '/no-wallet' ? null : await issueWalletChallenge({ putState() {} }, {
      address: encode58(new Uint8Array(32).fill(9)), origin,
      ...(url.search === '?link-wallet' ? { purpose: 'link', accountId: '12345678-1234-1234-1234-123456789012' } : {}),
    });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Wallet picker</title></head><body>
<div id="root"></div>
<script>window.__challenge = ${JSON.stringify(challenge)};</script>
<script type="module" src="/app.js"></script>
</body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const chrome = await browser();
  try {
    const send = chrome.send;
    async function openPage(path) {
      const { targetId } = await send('Target.createTarget', { url: origin + path });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const call = (method, params) => send(method, params, sessionId);
      await call('Page.enable');
      await call('Runtime.enable');
      for (let i = 0; i < 40; i += 1) {
        const ready = await call('Runtime.evaluate', { expression: '[...document.querySelectorAll("button")].filter(node => node.textContent.trim() === "Connect wallet").length === 3', returnByValue: true });
        if (ready.result?.value) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return call;
    }
    async function read(call, expression) {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) assert.fail(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    }
    async function frames(call, count = 2) {
      await read(call, `new Promise(resolve => { let left = ${count}; const step = () => { if (--left <= 0) resolve(true); else requestAnimationFrame(step); }; requestAnimationFrame(step); })`);
    }
    async function waitFor(call, condition) {
      for (let i = 0; i < 100; i += 1) {
        if (await read(call, condition)) return;
        await frames(call, 1);
      }
      const text = await read(call, 'document.querySelector("dialog[open]")?.innerText');
      assert.fail('Timed out waiting for ' + condition + '. ' + (text || 'Dialog closed.'));
    }
    async function escape(call) {
      for (const type of ['keyDown', 'keyUp']) {
        await call('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      }
      await waitFor(call, '!document.querySelector("dialog[open]")');
      await frames(call);
      assert.equal(await read(call, '!document.querySelector("dialog[open]")'), true, 'Escape reopened the wallet picker');
    }
    const connect = '[...document.querySelectorAll("button")].filter(node => node.textContent.trim() === "Connect wallet")';
    const phantom = '[...document.querySelectorAll("dialog[open] button:enabled")].find(node => node.textContent.trim() === "Phantom")';
    async function choosePhantom(call, trigger) {
      await read(call, trigger + '.click()');
      await waitFor(call, 'Boolean(' + phantom + ')');
      assert.equal(await read(call, 'document.querySelectorAll("dialog[open]").length'), 1);
      assert.equal(await read(call, 'document.querySelector("dialog[open]").contains(document.activeElement)'), true);
      await read(call, phantom + '.click()');
    }

    await t.test('missing wallets offer installation and keyboard or button dismissal', async () => {
      const bare = await openPage('/no-wallet');
      const labels = await read(bare, '[...document.querySelectorAll("button")].map(node => node.textContent.trim())');
      assert.deepEqual(labels.filter(label => label === 'Connect wallet'), ['Connect wallet', 'Connect wallet', 'Connect wallet']);
      assert.equal(labels.includes('Sign in'), false);
      for (const index of [0, 1, 2]) {
        await read(bare, connect + '[' + index + '].click()');
        await waitFor(bare, 'document.querySelector("dialog[open]")?.innerText.includes("Install Phantom")');
        const text = await read(bare, 'document.querySelector("dialog[open]").innerText');
        assert.match(text, /No Solana wallet was found/);
        assert.match(text, /Install Phantom/);
        const href = await read(bare, 'document.querySelector("dialog[open] a")?.href || ""');
        assert.equal(href, PHANTOM_DOWNLOAD);
        if (index === 0) {
          await escape(bare);
        } else {
          await read(bare, `document.querySelector('dialog[open] [aria-label="Close wallet picker"]').click()`);
          await waitFor(bare, '!document.querySelector("dialog[open]")');
        }
      }
    });

    await t.test('read-only connect ignores late approval, follows account changes and disconnects', async () => {
      const live = await openPage('/with-wallet');
      await read(live, 'window.__defer = true');
      await read(live, connect + '[0].focus()');
      await choosePhantom(live, connect + '[0]');
      await waitFor(live, 'typeof window.__finish === "function"');
      await escape(live);
      assert.equal(await read(live, 'document.activeElement === ' + connect + '[0]'), true, 'focus returns to opener');
      await read(live, 'window.__finish()');
      await frames(live);
      assert.equal(await read(live, 'sessionStorage.getItem("pot-wallet-public-v1")'), null, 'late approval must not reconnect a dismissed wallet');
      assert.equal(await read(live, '!document.querySelector("dialog[open]")'), true);
      await read(live, 'window.__defer = false');
      await choosePhantom(live, connect + '[1]');
      await waitFor(live, '!document.querySelector("dialog[open]")');
      assert.equal(await read(live, 'window.__connected'), 2);
      assert.equal(await read(live, 'window.__signed'), 0);
      assert.deepEqual(await read(live, 'window.__calls'), []);
      const saved = JSON.parse(await read(live, 'sessionStorage.getItem("pot-wallet-public-v1")'));
      assert.equal(saved.address, await read(live, 'window.__address'));
      assert.equal(saved.name, 'Phantom');
      await frames(live);
      const switched = encode58(new Uint8Array(32).fill(8));
      await read(live, `window.__switch("${switched}")`);
      assert.equal(JSON.parse(await read(live, 'sessionStorage.getItem("pot-wallet-public-v1")')).address, switched);
      await read(live, connect + '[2].click()');
      const disconnect = '[...document.querySelectorAll("dialog[open] button:enabled")].find(node => node.textContent.trim() === "Disconnect")';
      await waitFor(live, 'Boolean(' + disconnect + ')');
      await read(live, disconnect + '.click()');
      await waitFor(live, '!document.querySelector("dialog[open]")');
      assert.equal(await read(live, 'sessionStorage.getItem("pot-wallet-public-v1")'), null);
      assert.equal(await read(live, 'window.__signed'), 0);
    });

    await t.test('reconnecting a payer requires a compatible Wallet Standard account', async () => {
      const bare = await openPage('/no-wallet');
      await read(bare, 'document.getElementById("reconnect").click()');
      await waitFor(bare, 'document.querySelector("dialog[open]")?.innerText.includes("Update your wallet")');
      await escape(bare);
      const pricing = await openPage('/pricing');
      await choosePhantom(pricing, 'document.getElementById("reconnect")');
      await waitFor(pricing, 'document.querySelector("dialog[open]")?.innerText.includes("cannot approve the payment")');
      assert.equal(await read(pricing, 'sessionStorage.getItem("pot-wallet-public-v1")'), null);
      await escape(pricing);
      await read(pricing, 'window.__address = "other"');
      await choosePhantom(pricing, 'document.getElementById("reconnect")');
      await waitFor(pricing, 'document.querySelector("dialog[open]")?.innerText.includes("does not match")');
      assert.deepEqual(await read(pricing, 'window.__calls'), []);
      assert.equal(await read(pricing, 'window.__signed'), 0);
      await escape(pricing);
    });

    await t.test('account sign-in stops if the selected account changes before approval', async () => {
      const account = await openPage('/account');
      await read(account, 'window.__deferSignature = true');
      await choosePhantom(account, 'document.querySelector("[data-wallet-sign]")');
      await waitFor(account, 'typeof window.__finishSign === "function"');
      const switched = encode58(new Uint8Array(32).fill(8));
      await read(account, `window.__switch("${switched}"); window.__finishSign()`);
      await waitFor(account, '/wallet changed/i.test(document.querySelector("dialog[open]")?.innerText)');
      assert.deepEqual(await read(account, 'window.__calls.map(call => call.path)'), ['/api/auth/wallet/challenge']);
      await escape(account);
    });

    await t.test('a wallet-only account reviews the link in this session without an X handoff', async () => {
      const page = await openPage('/account?link-wallet');
      await choosePhantom(page, 'document.querySelector("[data-wallet-link]")');
      const confirm = '[...document.querySelectorAll("dialog[open] button")].find(node => node.textContent.includes("Sign to link this wallet"))';
      await waitFor(page, 'Boolean(' + confirm + ')');
      assert.equal(await read(page, 'window.__signed'), 0);
      const issued = await read(page, 'window.__challenge');
      const intent = { address: issued.input.address, purpose: 'link' };
      const challenge = { path: '/api/auth/wallet/challenge', body: intent };
      assert.deepEqual(await read(page, 'window.__calls'), [challenge]);
      await read(page, confirm + '.click()');
      await waitFor(page, 'window.__calls.length >= 2');
      assert.deepEqual(await read(page, 'window.__calls'), [challenge, {
        path: '/api/auth/wallet/verify',
        body: { ...intent, nonce: issued.nonce, signedMessage: issued.message, signature: Array(64).fill(1) },
      }]);
      assert.equal(await read(page, 'window.__message'), issued.message);
      await escape(page);
    });

    for (const siws of [true, false]) {
      await t.test(siws ? 'pricing sign-in respects SIWS rejection and retry' : 'pricing signs the exact message when SIWS is unavailable', async () => {
        const pricing = await openPage(siws ? '/pricing?siws' : '/pricing');
        const trigger = 'document.querySelector("#pricing-signin")';
        const issued = await read(pricing, 'window.__challenge');
        const challenge = { path: '/api/auth/wallet/challenge', body: { address: issued.input.address, purpose: 'signin' } };
        if (siws) {
          await read(pricing, 'window.__reject = true');
          await choosePhantom(pricing, trigger);
          await waitFor(pricing, '/cancel|reject|declin/i.test(document.querySelector("dialog[open]")?.innerText)');
          assert.deepEqual(await read(pricing, 'window.__calls'), [challenge]);
          assert.equal(await read(pricing, 'window.__signed'), 0, 'rejection must not prompt for a fallback signature');
          await escape(pricing);
          await read(pricing, 'window.__reject = false; window.__calls = []');
        }
        await choosePhantom(pricing, trigger);
        await waitFor(pricing, 'window.__calls.length >= 2');
        assert.deepEqual(await read(pricing, 'window.__calls'), [challenge, {
          path: '/api/auth/wallet/verify',
          body: {
            ...challenge.body, nonce: issued.nonce, signedMessage: issued.message, signature: Array(64).fill(1),
          },
        }]);
        if (siws) assert.deepEqual(await read(pricing, 'window.__signInInput'), issued.input);
        else assert.equal(await read(pricing, 'window.__message'), issued.message);
        assert.equal(await read(pricing, 'window.__signed'), siws ? 0 : 1);
        await waitFor(pricing, '/expired/i.test(document.querySelector("dialog[open]")?.innerText)');
        await escape(pricing);
      });
    }
  } finally {
    await chrome.stop();
    await new Promise(resolve => server.close(resolve));
  }
});
