import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { browser } from './chrome-browser.mjs';
import { encode58 } from '../lib/proof/core.mjs';
import { buildPricingOrder, FREE_LINE } from '../lib/proof/pricing.mjs';
import { confirmedDetail, CREDIT_FEATURES, CREDIT_LEAD, CREDIT_NOTE, PASS_CONFIRMED, pricingDocument, PRO_FEATURES, PRO_LEAD, PRO_NOTE, QUOTE_HOLD } from '../lib/proof/pricing-page.mjs';
import { USDC_MINT } from '../lib/proof/pricing.mjs';

const STATES = [
  ['idle', 'You approve in your wallet'],
  ['quote', 'Review before paying'],
  ['awaiting', 'Payment submitted. Waiting for Solana to finalize.'],
  ['confirmed', 'Payment finalized'],
  ['expired', 'This quote expired'],
  ['error', 'We could not read the payment'],
];

test('pricing copy and checkout states match the approved page', () => {
  const html = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving: USDC_MINT, solPrice: 150.25, receipts: [] });
  assert.equal(html.split(FREE_LINE).length - 1, 1);
  assert.match(html, new RegExp(PRO_LEAD));
  assert.match(html, new RegExp(PRO_NOTE));
  assert.match(html, new RegExp(CREDIT_LEAD));
  assert.match(html, new RegExp(CREDIT_NOTE));
  for (const feature of PRO_FEATURES) assert.match(html, new RegExp(feature));
  for (const [title, note] of CREDIT_FEATURES) assert.match(html, new RegExp(title + '<small>' + note));
  assert.equal(html.includes('without the daily limit'), false);
  assert.equal(html.includes('pot-pricing-sticky'), false);
  assert.equal(html.includes('5Kt9'), false);
  assert.match(html, /https:\/\/www\.coingecko\.com\/en\/api/);
  assert.match(html, /Data by CoinGecko API/);
  assert.equal(html.includes('Open a chart with a credit'), false);
  assert.match(html, /Charts unlocked with any credit pack/);
  assert.match(html, new RegExp(QUOTE_HOLD));
  assert.match(html, /id="confirmed-copy">Your pass is active\./);
  for (const [state, title] of STATES) {
    assert.match(html, new RegExp(title));
    const view = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving: USDC_MINT, solPrice: 150.25, receipts: [], previewState: state });
    assert.match(view, new RegExp('data-s="' + state + '"'));
    assert.match(view, /class="scrim open"/);
  }
});

const root = new URL('../', import.meta.url);
const body = pricingDocument({
  bot: false, rails: ['SOL', 'USDC'], receiving: USDC_MINT, solPrice: 150.25, receipts: [],
});

test('checkout reload checks a known signature or an interrupted wallet without sending again', async () => {
  const first = buildPricingOrder({
    accountId: crypto.randomUUID(), plan: 'pro-30', rail: 'SOL', priceUsd: 100,
    receiving: USDC_MINT, payer: encode58(new Uint8Array(32).fill(3)),
  });
  const interrupted = { ...first, id: crypto.randomUUID() };
  const signature = encode58(new Uint8Array(64).fill(4));
  const calls = [];
  let signedIn = true;
  let finalized = false;
  const receipt = { signature, amount: first.lamports, passEnds: new Date(Date.now() + 86_400_000).toISOString() };
  // Real checkout, review and wallet-standard adapter. The only wallet and
  // network activity is the fixture on this local origin.
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('wrangler'))('esbuild');
  const fixture = `
    import { createRoot } from 'react-dom/client';
    import { getWallets } from '@wallet-standard/app';
    import { PricingDesk } from '@/components/pricing-desk';
    const account = { address: ${JSON.stringify(first.wallet)}, chains: ['solana:mainnet'],
      features: ['solana:signMessage', 'solana:signAndSendTransaction'] };
    getWallets().register({ name: 'Fixture wallet', accounts: [account], chains: account.chains, features: {
      'standard:connect': { connect: async () => ({ accounts: [account] }) },
      'standard:events': { on: () => () => {} },
      'solana:signMessage': { signMessage() { throw Error('Unexpected message'); } },
      'solana:signAndSendTransaction': {
        supportedTransactionVersions: ['legacy'],
        signAndSendTransaction() {
          if (window.decline) return Promise.reject({code:4001});
          localStorage.setItem('fixture-sends', String(Number(localStorage.getItem('fixture-sends')) + 1));
          return new Promise(resolve => { window.finishWallet = () => resolve([{ signature: new Uint8Array(64).fill(4) }]); });
        },
      },
    } });
    createRoot(document.getElementById('app')).render(<PricingDesk />);
  `;
  const { outputFiles } = await build({
    stdin: { contents: fixture, loader: 'tsx', resolveDir: fileURLToPath(root) },
    jsx: 'automatic', bundle: true, minify: true, write: false, outfile: 'desk.js',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const script = outputFiles.find(x => x.path.endsWith('.js')).text;
  const css = outputFiles.find(x => x.path.endsWith('.css')).text;
  let simulationFails = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/desk.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(script);
      return;
    }
    if (url.pathname === '/pricing') {
      const order = url.searchParams.get('order') === interrupted.id ? interrupted : first;
      const html = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving: USDC_MINT, solPrice: 100, order });
      res.writeHead(200, { 'content-type': 'text/html' })
        .end('<!doctype html><title>Checkout rehearsal</title><style>' + css + '</style><div id="app"></div>' + html + '<script type="module" src="/desk.js"></script>');
      return;
    }
    if (url.pathname === '/api/wallet-transaction') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const action = JSON.parse(body);
      assert.equal(action.kind, 'pricing');
      assert.equal(action.action, 'simulate');
      res.writeHead(simulationFails ? 422 : 200, { 'content-type': 'application/json' })
        .end(JSON.stringify(simulationFails ? { error: 'Simulation failed.' } : { transaction: action.transaction, feeLamports: 5000 }));
      return;
    }
    if (url.pathname === '/api/pricing') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const action = JSON.parse(body);
      calls.push(action);
      const payload = action.action === 'blockhash' ? { blockhash: encode58(new Uint8Array(32).fill(8)) }
        : finalized ? { status: 'finalized', receipt } : { status: 'confirming' };
      res.writeHead(signedIn ? 200 : 401, { 'content-type': 'application/json' })
        .end(JSON.stringify(signedIn ? payload : { signIn: true }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const chrome = await browser();
  try {
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    const evaluate = async expression => {
      const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true });
      assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
      return result?.value;
    };
    const waitFor = async expression => {
      for (let i = 0; i < 80; i += 1) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('Timed out waiting for ' + expression);
    };
    const state = name => 'document.getElementById("sheet")?.dataset.s === ' + JSON.stringify(name);
    const click = 'document.getElementById("main-btn").click()';

    await call('Page.navigate', { url: origin + '/pricing?order=' + first.id });
    await waitFor(state('quote'));
    const ready = 'document.querySelector("dialog[open] footer button:last-child:enabled")?.textContent === "Continue to wallet"';
    const approve = 'document.querySelector("dialog[open] footer button:last-child").click()';
    const marker = 'localStorage.getItem("pot-pricing-attempt:' + first.id + '")';
    simulationFails = true;
    await evaluate(click);
    await waitFor('document.querySelector("dialog[open]")?.innerText.includes("Simulation failed.")');
    assert.equal(await evaluate(marker), null);
    await evaluate('document.querySelector("dialog footer button").click()');
    await waitFor('!document.getElementById("main-btn").disabled');
    simulationFails = false;
    await evaluate(click);
    await waitFor(ready);
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor('!document.querySelector("dialog[open]") && !document.getElementById("main-btn").disabled');
    assert.equal(await evaluate('document.getElementById("scrim").classList.contains("open")'), true);
    assert.equal(await evaluate(marker), null);
    await evaluate(click);
    await waitFor(ready);
    await evaluate('window.decline = true;' + approve);
    await waitFor('document.getElementById("quote-title").textContent === "Payment cancelled"');
    assert.equal(await evaluate(marker), null);
    await evaluate('window.decline = false;' + click + ';' + click);
    await waitFor(ready);
    assert.equal(await evaluate(marker), null);
    await evaluate(approve);
    await waitFor('typeof window.finishWallet === "function"');
    assert.equal(await evaluate('document.getElementById("quote-title").textContent'), 'Review in your wallet');
    assert.equal(await evaluate(marker), 'pending');
    assert.equal(await evaluate('localStorage.getItem("fixture-sends")'), '1');
    await evaluate('window.finishWallet()');
    await waitFor('document.getElementById("await-title").textContent.startsWith("Payment submitted")');
    signedIn = false;
    await call('Page.reload');
    await waitFor('document.getElementById("await-sign")?.hidden === false');
    assert.equal(calls.at(-1).signature, signature);
    assert.equal(await evaluate('localStorage.getItem("fixture-sends")'), '1');

    signedIn = true;
    finalized = true;
    await evaluate(click);
    await waitFor(state('confirmed'));
    assert.equal(await evaluate('localStorage.getItem("fixture-sends")'), '1');

    finalized = false;
    await call('Page.navigate', { url: origin + '/pricing?order=' + interrupted.id });
    await waitFor(state('quote'));
    await evaluate(click);
    await waitFor(ready);
    await evaluate(approve);
    await waitFor('localStorage.getItem("fixture-sends") === "2"');
    const previousDocument = await evaluate('performance.timeOrigin');
    await call('Page.reload');
    await waitFor('performance.timeOrigin !== ' + previousDocument + ' && ' + state('awaiting'));
    await evaluate(click);
    assert.equal(calls.at(-1).id, interrupted.id);
    assert.equal(calls.at(-1).signature, undefined);
    assert.equal(await evaluate('localStorage.getItem("fixture-sends")'), '2');
    assert.equal(calls.filter(call => call.action === 'blockhash').length, 5);
  } finally {
    await chrome.stop();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
const foot = '<footer class="pot-foot pot-container"><div class="pot-brand"><b>Proof of Touch</b></div><a class="pot-foot-method" href="/methodology">How it works</a><nav class="pot-foot-links" aria-label="Legal"><a class="pot-link" href="/terms">Terms</a><a class="pot-link" href="/privacy">Privacy</a></nav><a class="pot-link" href="/support">Support</a><span class="pot-credit">Market data: CoinGecko API · Chain facts: Solana RPC</span><span class="pot-cell__note">Not investment advice. A reading shows what was checked, and what was not.</span></footer>';
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app/tokens.css"><link rel="stylesheet" href="/app/evidence.css"><link rel="stylesheet" href="/app/proof.css"><link rel="stylesheet" href="/app/pricing/pricing.css"><title>Pricing</title></head><body><div class="pot-app"><main class="pot-container"><div class="pot-page"><div class="pv">${body}</div></div></main>${foot}</div></body></html>`;

function serve() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/pricing') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page);
      return;
    }
    const file = url.pathname === '/app/tokens.css' ? 'app/tokens.css' : url.pathname === '/app/evidence.css' ? 'app/evidence.css' : url.pathname === '/app/proof.css' ? 'app/proof.css' : url.pathname === '/app/pricing/pricing.css' ? 'app/pricing/pricing.css' : '';
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/css' });
    res.end(readFileSync(new URL(file, root)));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the confirmed line names a pass, or credits with the balance only when one is returned', () => {
  assert.equal(confirmedDetail('pro-30', null), PASS_CONFIRMED);
  assert.equal(confirmedDetail('pro-365', 40), PASS_CONFIRMED);
  assert.equal(confirmedDetail('credits-20', 25), '20 credits added. Balance: 25.');
  assert.equal(confirmedDetail('credits-60', 0), '60 credits added. Balance: 0.');
  assert.equal(confirmedDetail('credits-200', null), '200 credits added.');
  assert.equal(confirmedDetail('credits-200', undefined), '200 credits added.');
  const desk = readFileSync(new URL('../components/pricing-desk.tsx', import.meta.url), 'utf8');
  assert.match(desk, /getAttribute\('data-usd'\)/);
  assert.equal(desk.includes('? 9 : 79'), false);
  assert.match(desk, /text\('q-hold-l', QUOTE_HOLD\)/);
  assert.match(desk, /confirmedDetail\(order\.plan, balance\)/);
});

test('pricing fits at 390px and on the desktop', async () => {
  const server = await serve();
  const address = server.address();
  const origin = 'http://127.0.0.1:' + address.port;
  const chrome = await browser();
  try {
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    const fit = async (width) => {
      const metrics = width === 390
        ? { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }
        : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
      await call('Emulation.setDeviceMetricsOverride', metrics);
      await call('Page.navigate', { url: origin + '/pricing' });
      let last = '';
      for (let i = 0; i < 80; i += 1) {
        const ready = await call('Runtime.evaluate', {
          expression: `(() => {
            const plan = document.querySelector('.plan--pro');
            return [document.title, document.styleSheets.length, window.innerWidth, plan ? '1' : '0'].join(':');
          })()`,
          returnByValue: true,
        });
        last = String(ready.result?.value || '');
        const [title, sheets, inner, hasPlan] = last.split(':');
        if (title === 'Pricing' && Number(sheets) >= 4 && Number(inner) === width && hasPlan === '1') return;
        if (title === 'Pricing' && Number(inner) !== width) await call('Emulation.setDeviceMetricsOverride', metrics);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('pricing page was not ready at ' + width + ': ' + last);
    };
    const read = `(() => {
      const cards = [...document.querySelectorAll('.plan')].sort((a, b) => {
        const A = a.getBoundingClientRect();
        const B = b.getBoundingClientRect();
        return A.top - B.top || A.left - B.left;
      });
      const sheet = document.querySelector('#sheet');
      return JSON.stringify({
        inner: innerWidth, scroll: document.documentElement.scrollWidth, text: document.body.innerText,
        sticky: !!document.querySelector('.pot-pricing-sticky'),
        first: cards[0]?.querySelector('h2')?.textContent || '',
        cols: getComputedStyle(document.querySelector('.plans')).gridTemplateColumns.split(' ').length,
        table: getComputedStyle(document.querySelector('.table')).display,
        acc: getComputedStyle(document.querySelector('.mobile-compare')).display,
        scrim: getComputedStyle(document.querySelector('#scrim')).display,
        idle: sheet ? getComputedStyle(sheet.querySelector('.for-idle')).display : '',
        quote: sheet ? getComputedStyle(sheet.querySelector('#quote')).display : '',
        advice: (document.body.innerText.match(/Not investment advice/g) || []).length,
        footers: document.querySelectorAll('footer').length,
        fine: [...document.querySelectorAll('.fine')].map(node => node.closest('.plan')?.querySelector('h2')?.textContent || ''),
      });
    })()`;
    await fit(390);
    const phone = JSON.parse((await call('Runtime.evaluate', { expression: read, returnByValue: true })).result.value);
    assert.equal(phone.inner, 390);
    assert.ok(phone.scroll <= 391, 'scroll ' + phone.scroll);
    assert.equal(phone.sticky, false);
    assert.equal(phone.first, 'Pro');
    assert.equal(phone.cols, 1);
    assert.equal(phone.table, 'none');
    assert.notEqual(phone.acc, 'none');
    assert.equal(phone.scrim, 'none');
    assert.ok(phone.text.includes(FREE_LINE));
    assert.ok(phone.text.includes('All sales are final.'));
    assert.equal(phone.advice, 1);
    assert.equal(phone.footers, 1);
    assert.deepEqual(phone.fine, ['Pro', 'Credits']);
    await fit(1280);
    const desk = JSON.parse((await call('Runtime.evaluate', { expression: read, returnByValue: true })).result.value);
    assert.equal(desk.inner, 1280);
    assert.ok(desk.scroll <= 1281);
    assert.equal(desk.table, 'table');
    assert.equal(desk.acc, 'none');
    assert.equal(desk.cols, 3);
    assert.equal(desk.advice, 1);
    assert.equal(desk.footers, 1);
    const idleCopy = 'Get a quote, approve it in your Solana wallet, and we grant it once the transaction is final. We never see a wallet secret.';
    const clip = `(() => {
      const span = document.getElementById('idle-copy');
      const status = span.closest('.status');
      const range = document.createRange();
      range.selectNodeContents(span);
      const textBox = range.getBoundingClientRect();
      const statusBox = status.getBoundingClientRect();
      const sheetBox = document.getElementById('sheet').getBoundingClientRect();
      return JSON.stringify({
        text: span.textContent,
        pastStatus: Math.ceil(textBox.right - statusBox.right),
        pastSheet: Math.ceil(textBox.right - sheetBox.right),
        below: Math.ceil(textBox.bottom - statusBox.bottom),
      });
    })()`;
    for (const width of [1024, 1280, 1440, 390]) {
      const metrics = width === 390
        ? { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }
        : { width, height: 900, deviceScaleFactor: 1, mobile: false };
      await call('Emulation.setDeviceMetricsOverride', metrics);
      await call('Runtime.evaluate', { expression: `document.querySelector('#sheet').dataset.s='idle'; document.querySelector('#scrim').classList.add('open');` });
      const openIdle = JSON.parse((await call('Runtime.evaluate', { expression: clip, returnByValue: true })).result.value);
      assert.equal(openIdle.text, idleCopy, 'idle copy at ' + width);
      assert.ok(openIdle.pastStatus <= 1, 'idle copy clips the status at ' + width + ' by ' + openIdle.pastStatus);
      assert.ok(openIdle.pastSheet <= 1, 'idle copy clips the sheet at ' + width + ' by ' + openIdle.pastSheet);
      assert.ok(openIdle.below <= 1, 'idle copy clips below the status at ' + width);
    }
    await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await call('Runtime.evaluate', { expression: `document.querySelector('#sheet').dataset.s='quote'; document.querySelector('#scrim').classList.add('open');` });
    const open = JSON.parse((await call('Runtime.evaluate', { expression: read, returnByValue: true })).result.value);
    assert.equal(open.scrim, 'flex');
    assert.notEqual(open.quote, 'none');
  } finally {
    await chrome.stop();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
