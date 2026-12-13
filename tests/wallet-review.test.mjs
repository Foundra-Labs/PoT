import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { buildRevokeTransaction } from '../lib/proof/wallet-health.mjs';
import { browser } from './chrome-browser.mjs';

// Match the wallet-health endpoint. A fresh browser gets only unsigned revoke bytes.
const address = () => Keypair.generate().publicKey.toBase58();
const owner = address(), tokenAccount = address(), delegate = address();
const revoke = buildRevokeTransaction({ owner, tokenAccount, programId: TOKEN_PROGRAM_ID.toBase58(), recentBlockhash: address() });

// Bundle the real dialog, stylesheet, transaction builders and signing code.
// The fixture runs on about:blank. Its only network API is an in-memory stub.
const fixture = `
import { Keypair, Transaction } from '@solana/web3.js';
import { reviewSolanaPay, reviewWalletTransaction } from '@/components/wallet-review';
import { approveWalletTransaction } from '@/lib/proof/wallet-transaction.mjs';
import { buildPricingTransaction } from '@/lib/proof/pricing-payment.mjs';
import { encode58 } from '@/lib/proof/core.mjs';
import { usdcAccountFor } from '@/lib/proof/pricing.mjs';

const payer = Keypair.generate();
const address = () => Keypair.generate().publicKey;
const owner = address(), blockhash = address().toBase58();
const wallet = payer.publicKey.toBase58(), receiving = owner.toBase58(), reference = address().toBase58();
const usdcAccount = usdcAccountFor(receiving);
const removal = ${JSON.stringify({ wallet: owner, account: tokenAccount, delegate, transaction: revoke.transaction })};
window.keys = { wallet, receiving, usdcAccount };
const revokeWallet = {
  publicKey: removal.wallet,
  signAndSendTransaction() {
    window.events.push(navigator.userActivation.isActive ? 'sign' : 'missing gesture', 'send');
    return { signature: encode58(new Uint8Array(64).fill(8)) };
  },
};
const provider = {
  publicKey: payer.publicKey,
  signTransaction(tx) {
    window.events.push(navigator.userActivation.isActive ? 'sign' : 'missing gesture');
    tx.sign(payer);
    return tx;
  },
};
window.fetch = async (url, options) => {
  if (url !== '/api/wallet-transaction') throw Error('Unexpected URL');
  const { action, transaction } = JSON.parse(options.body);
  window.events.push(action);
  if (action === 'simulate') {
    await new Promise(resolve => { window.release = resolve; });
    if (window.fail) return Response.json({ error: 'Insufficient SOL for fees.' }, { status: 422 });
    return Response.json({ transaction, feeLamports: 5000, potentialRentLamports: window.asset === 'USDC' ? 2039280 : 0 });
  }
  const signed = Transaction.from(Uint8Array.from(atob(transaction), c => c.charCodeAt(0)));
  return Response.json({ signature: encode58(signed.signature) });
};
window.openHandoff = mode => {
  window.events = [];
  window.outcome = '';
  reviewSolanaPay('order', { payer: wallet, recipient: receiving, amount: '0.1 SOL' }, () => true,
    () => { window.events.push(mode); }, mode).then(() => { window.outcome = 'done'; });
};
window.openReview = (asset, fail = false) => {
  window.events = [];
  window.outcome = '';
  window.release = null;
  window.asset = asset;
  window.fail = fail;
  const revoke = asset === 'revoke';
  const transaction = revoke
    ? Transaction.from(Uint8Array.from(atob(removal.transaction), c => c.charCodeAt(0)))
    : buildPricingTransaction({ wallet, receiving, reference, asset, lamports: 85657512, usdcAccount, usdcAmount: '5000000' }, blockhash);
  const intent = revoke ? { kind: 'revoke', wallet: removal.wallet, account: removal.account, delegate: removal.delegate } : { kind: 'pricing', id: 'order' };
  const selected = revoke ? revokeWallet : provider;
  const stillCurrent = () => true;
  document.querySelector('#opener').focus();
  reviewWalletTransaction({ transaction, provider: selected, intent, stillCurrent,
    onApprove: async (simulated, submit) => {
      const sent = await approveWalletTransaction({ transaction, simulated, provider: selected, stillCurrent, submit });
      return sent.signature;
    },
  }).then(() => { window.outcome = 'sent'; }, error => { window.outcome = error.code === 4001 ? 'cancelled' : error.message; });
};
`;

async function bundle() {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('wrangler'))('esbuild');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { outputFiles } = await build({
    absWorkingDir: root, stdin: { contents: fixture, resolveDir: root },
    bundle: true, write: false, format: 'iife', outfile: 'review.js',
    jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' },
  });
  return { script: outputFiles.find(x => x.path.endsWith('.js')).text, css: outputFiles.find(x => x.path.endsWith('.css')).text };
}

test('the transaction dialog requires a successful simulation and a user tap on desktop and mobile', async t => {
  const { script, css } = await bundle();
  const chrome = await browser();
  t.after(() => chrome.stop());
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => chrome.send(method, params, sessionId);
  const read = async expression => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) assert.fail(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await read(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail('Timed out waiting for ' + expression + ' — ' + await read('window.outcome + " " + document.body.innerText'));
  };
  const click = async (selector, mobile) => {
    const { x, y } = await read(`(() => {
      const button = document.querySelector('${selector}');
      button.scrollIntoView({ block: 'center' });
      const box = button.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    if (mobile) {
      await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    }
  };
  const content = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>body {background:#111814}button {font:inherit}' + css + '</style><body><button id="opener">Review</button></body>';
  await read('document.open();document.write(' + JSON.stringify(content) + ');document.close()');
  await read(script);
  const keys = await read('window.keys');
  const dialog = 'document.querySelector("dialog[open]")';
  const confirm = 'dialog footer button:last-child';
  const ready = 'document.querySelector("dialog footer button:enabled:last-child")?.innerText === "Continue to wallet"';
  for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await call('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    for (const asset of ['revoke', 'SOL', 'USDC']) {
      await read('openReview("' + asset + '")');
      await wait('typeof window.release === "function"');
      assert.equal(await read(dialog + '.contains(document.activeElement)'), true);
      assert.equal(await read('document.querySelector("' + confirm + '").disabled'), true);
      await read('release()');
      await wait(ready);
      const text = await read(dialog + '.innerText');
      assert.match(text, asset === 'revoke' ? /a new spending approval/ : /asks for spending permission/);
      assert.match(text, /warning/);
      const details = asset === 'SOL' ? ['0.085657512 SOL', keys.wallet, keys.receiving] :
        asset === 'USDC' ? ['5 USDC', keys.wallet, keys.receiving, keys.usdcAccount, '0.00203928 SOL'] :
          ['Remove token approval?', owner, tokenAccount, delegate];
      for (const value of ['0.000005 SOL', ...details]) assert.ok(text.includes(value), value + ' missing from ' + text);
      assert.equal(await read(`(d => d.scrollWidth <= d.clientWidth && d.offsetWidth <= innerWidth && d.offsetHeight <= innerHeight)(${dialog})`), true);
      assert.deepEqual(await read('events'), ['simulate']);
      if (process.env.WALLET_REVIEW_SHOTS) {
        const shot = await call('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(process.env.WALLET_REVIEW_SHOTS, 'wallet-review-' + width + '-' + asset + '.png'), Buffer.from(shot.data, 'base64'));
      }
      await click(confirm, mobile);
      await wait('window.outcome');
      assert.equal(await read('outcome'), 'sent');
      assert.deepEqual(await read('events'), ['simulate', 'sign', asset === 'revoke' ? 'send' : 'submit']);
      assert.equal(await read(dialog), null);
    }
  }

  await read('openReview("SOL")');
  await wait('typeof window.release === "function"');
  for (const type of ['keyDown', 'keyUp']) {
    await call('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
  await wait('outcome === "cancelled"');
  await read('release()');
  assert.deepEqual(await read('events'), ['simulate']);
  assert.equal(await read('document.activeElement.id'), 'opener');
  await read('openReview("USDC")');
  await wait('typeof window.release === "function"');
  await read('release()');
  await wait(ready);
  await click('dialog footer button:first-child', true);
  await wait('outcome === "cancelled"');
  assert.deepEqual(await read('events'), ['simulate']);

  await read('openReview("SOL", true)');
  await wait('typeof window.release === "function"');
  await read('release()');
  await wait(dialog + '?.innerText.includes("Insufficient SOL for fees.")');
  assert.equal(await read(dialog + '.querySelectorAll("footer button").length'), 1);
  assert.equal(await read(dialog + '.querySelector("footer button").innerText'), 'Close');
  await click('dialog footer button:first-child', true);
  await wait('outcome === "Insufficient SOL for fees."');
  assert.deepEqual(await read('events'), ['simulate']);

  // A Solana Pay handoff has no transaction bytes until the wallet builds it.
  for (const mode of ['open', 'copy']) {
    await read('openHandoff("' + mode + '")');
    await wait(dialog + '?.innerText.includes("Shown in wallet")');
    const text = await read(dialog + '.innerText');
    assert.ok(text.includes(mode === 'copy' ? 'Copy Solana Pay request' : 'Open Solana Pay'));
    assert.ok(text.includes(keys.receiving) && text.includes('0.1 SOL'));
    assert.doesNotMatch(text, /simulation passed/i);
    assert.deepEqual(await read('events'), []);
    await click(confirm, true);
    await wait('outcome === "done"');
    assert.deepEqual(await read('events'), [mode]);
  }
});
