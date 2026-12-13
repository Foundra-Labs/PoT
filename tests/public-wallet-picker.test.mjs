import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browser, chromeBin } from './chrome-browser.mjs';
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

test('clicking Connect wallet opens the picker, connects read-only, or shows a Phantom install link', async () => {
  assert.ok(chromeBin(), 'google-chrome is required');
  const esbuild = loadEsbuild();
  const entry = join(tmpdir(), 'public-wallet-picker-entry.tsx');
  const outfile = join(tmpdir(), 'public-wallet-picker-entry.js');
  writeFileSync(entry, `import { createRoot } from 'react-dom/client';
import { SolanaSignMessage } from '@solana/wallet-standard-features';
import { encode58 } from '@/lib/proof/core.mjs';
import { openWalletPicker, PublicWalletPickerHost } from '@/components/wallet-picker';

if (window.__withWallet) {
  const address = encode58(new Uint8Array(32).fill(9));
  window.__address = address;
  window.__connected = 0;
  window.__signed = 0;
  const account = { address, publicKey: new Uint8Array(32).fill(9), chains: ['solana:mainnet'], features: [SolanaSignMessage] };
  const wallet = {
    name: 'Phantom',
    chains: ['solana:mainnet'],
    accounts: [account],
    features: {
      'standard:connect': { connect: async () => { window.__connected += 1; return { accounts: [account] }; } },
      'standard:events': { on() { return () => {}; } },
      [SolanaSignMessage]: { signMessage: async () => { window.__signed += 1; return [{ signature: new Uint8Array(64).fill(1) }]; } },
    },
  };
  window.addEventListener('wallet-standard:app-ready', event => { event.detail.register(wallet); });
}

createRoot(document.getElementById('root')).render(<>
  <PublicWalletPickerHost />
  <button type="button" onClick={() => openWalletPicker()}>Connect wallet</button>
  <button type="button" onClick={() => openWalletPicker()}>Connect wallet</button>
  <button type="button" onClick={() => openWalletPicker()}>Connect wallet</button>
</>);
`);
  await esbuild.build({
    absWorkingDir: fileURLToPath(root),
    nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    outfile,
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
  const bundle = readFileSync(outfile);
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(bundle);
      return;
    }
    const withWallet = url.pathname === '/with-wallet';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Wallet picker</title></head><body>
<div id="root"></div>
<script>window.__withWallet = ${withWallet ? 'true' : 'false'};</script>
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
      return result.result?.value;
    }
    async function frames(call, count = 2) {
      await read(call, `new Promise(resolve => { let left = ${count}; const step = () => { if (--left <= 0) resolve(true); else requestAnimationFrame(step); }; requestAnimationFrame(step); })`);
    }
    async function waitClosed(call) {
      for (let i = 0; i < 40; i += 1) {
        if (await read(call, '!document.querySelector("dialog")?.open')) {
          await frames(call);
          return await read(call, '!document.querySelector("dialog")?.open');
        }
        await frames(call, 1);
      }
      return false;
    }
    const bare = await openPage('/no-wallet');
    const labels = await read(bare, '[...document.querySelectorAll("button")].map(node => node.textContent.trim())');
    assert.deepEqual(labels.filter(label => label === 'Connect wallet'), ['Connect wallet', 'Connect wallet', 'Connect wallet']);
    assert.equal(labels.includes('Sign in'), false);
    for (const index of [0, 1, 2]) {
      await read(bare, `[...document.querySelectorAll("button")].filter(node => node.textContent.trim() === "Connect wallet")[${index}].click()`);
      let open = false;
      let dialogText = '';
      for (let i = 0; i < 80; i += 1) {
        open = await read(bare, 'Boolean(document.querySelector("dialog")?.open)');
        if (open) break;
        dialogText = await read(bare, 'document.querySelector("dialog")?.innerText || ""');
        await frames(bare, 1);
      }
      assert.equal(open, true, 'button ' + index + ': ' + (dialogText || 'picker dialog stayed closed'));
      const text = await read(bare, 'document.querySelector("dialog").innerText');
      assert.match(text, /No Solana wallet was found/);
      assert.match(text, /Install Phantom/);
      const href = await read(bare, 'document.querySelector("dialog a")?.href || ""');
      assert.equal(href, PHANTOM_DOWNLOAD);
      if (index === 0) {
        await bare('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await bare('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        assert.equal(await waitClosed(bare), true, 'Escape did not close the wallet picker');
        await frames(bare);
        assert.equal(await read(bare, '!document.querySelector("dialog")?.open'), true, 'Escape reopened the wallet picker');
        continue;
      }
      await read(bare, 'document.querySelector("[aria-label=\\"Close wallet picker\\"]").click()');
      assert.equal(await waitClosed(bare), true, 'button ' + index + ' did not close the wallet picker');
    }

    const live = await openPage('/with-wallet');
    await read(live, '[...document.querySelectorAll("button")].find(node => node.textContent.trim() === "Connect wallet").click()');
    let phantom = false;
    let dialogText = '';
    for (let i = 0; i < 80; i += 1) {
      phantom = await read(live, '[...document.querySelectorAll("dialog button")].some(node => node.textContent.trim() === "Phantom")');
      if (phantom) break;
      dialogText = await read(live, 'document.querySelector("dialog")?.innerText || ""');
      await frames(live, 1);
    }
    assert.equal(phantom, true, dialogText || 'Phantom was not offered');
    await read(live, '[...document.querySelectorAll("dialog button")].find(node => node.textContent.trim() === "Phantom").click()');
    let connected = 0;
    for (let i = 0; i < 30; i += 1) {
      connected = await read(live, 'window.__connected || 0');
      if (connected === 1) break;
      await frames(live, 1);
    }
    assert.equal(connected, 1);
    assert.equal(await read(live, 'window.__signed || 0'), 0);
    assert.equal(await read(live, 'Boolean(document.querySelector("dialog")?.open)'), false);
    const saved = JSON.parse(await read(live, 'sessionStorage.getItem("pot-wallet-public-v1")'));
    assert.equal(saved.address, await read(live, 'window.__address'));
    assert.equal(saved.name, 'Phantom');
  } finally {
    await chrome.stop();
    await new Promise(resolve => server.close(resolve));
  }
});
