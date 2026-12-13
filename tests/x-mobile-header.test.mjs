import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { browser } from './chrome-browser.mjs';
import { confirmPage } from '../lib/proof/x-auth.mjs';

const root = new URL('../', import.meta.url);
const confirmHtml = await confirmPage('proofoftouch').text();
const menu = (signed) => signed
  ? `<details class="pot-account" open><summary aria-label="Account">Account</summary><div class="pot-account-panel"><p class="pot-account-tier"><span>Tier</span> <strong>Pro</strong></p><section aria-label="Connected accounts"><h2>Connected accounts</h2><div class="pot-account-row"><span>X</span><span class="pot-avatar">P</span><span>@proofoftouch</span><form method="post" action="/api/auth/x/logout"><button type="submit">Sign out</button></form></div><div class="pot-account-row"><span>Wallet</span><span>AbCd...wXyZ</span><button type="button">Disconnect</button></div></section><a class="pot-iconbtn" href="/" aria-label="Search"><span>Search</span></a><form method="post" action="/api/account/x-reply"><button type="submit" aria-pressed="true">Reply to my X posts with 🔎</button><p>On. 4 🔎 replies left</p></form></div></details>`
  : `<details class="pot-account" open><summary aria-label="Account">Account</summary><div class="pot-account-panel"><p class="pot-account-tier"><span>Tier</span> <strong>Starter</strong></p><section aria-label="Connected accounts"><h2>Connected accounts</h2><div class="pot-account-row"><span>X</span><a href="/api/auth/x">Sign in with X</a></div><div class="pot-account-row"><span>Wallet</span><button type="button" aria-label="Connect wallet">Connect wallet</button></div></section><a class="pot-iconbtn" href="/" aria-label="Search"><span>Search</span></a><form method="post" action="/api/account/x-reply"><button type="submit" disabled aria-pressed="false">Reply to my X posts with 🔎</button><p>Connect X to turn replies on.</p></form></div></details>`;
const shell = (account) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app/tokens.css"><link rel="stylesheet" href="/app/evidence.css">
<title>${account}</title></head><body><div class="pot-app"><header class="pot-topbar"><div class="pot-container">
<a class="pot-brand" href="/" aria-label="Proof of Touch home"><img src="/proof-mark.png" alt="" width="30" height="30"><span>Proof of Touch</span></a>
<nav class="pot-nav" aria-label="Primary">${menu(account === 'signed-in')}</nav>
</div></header></div></body></html>`;

function serve() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/signed-out' || url.pathname === '/signed-in') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(shell(url.pathname.slice(1)));
      return;
    }
    if (url.pathname === '/confirm') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(confirmHtml);
      return;
    }
    const file = url.pathname === '/app/tokens.css' ? 'app/tokens.css' : url.pathname === '/app/evidence.css' ? 'app/evidence.css' : url.pathname === '/proof-mark.png' ? 'public/proof-mark.png' : '';
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': file.endsWith('.png') ? 'image/png' : 'text/css' });
    res.end(readFileSync(new URL(file, root)));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the 390px header shows X sign-in when signed out and the account menu when signed in', async () => {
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
    const fit = async (path, width) => {
      const metrics = width === 390
        ? { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }
        : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
      await call('Emulation.setDeviceMetricsOverride', metrics);
      await call('Page.navigate', { url: origin + path });
      for (let i = 0; i < 40; i += 1) {
        await call('Emulation.setDeviceMetricsOverride', metrics);
        const ready = await call('Runtime.evaluate', { expression: 'document.title + ":" + document.styleSheets.length + ":" + window.innerWidth', returnByValue: true });
        const [title, sheets, inner] = String(ready.result?.value || '').split(':');
        if (title && Number(sheets) >= 2 && Number(inner) === width) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    const read = `(() => {
      const box = (el) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { w: rect.width, h: rect.height, x: rect.x, r: rect.right, name: (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim(), disabled: el.disabled === true };
      };
      const text = document.body.innerText;
      return JSON.stringify({
        inner: innerWidth, scroll: document.documentElement.scrollWidth, text,
        account: box(document.querySelector('.pot-account > summary')),
        tier: box(document.querySelector('.pot-account-tier')),
        sign: box(document.querySelector('a[href="/api/auth/x"]')),
        handle: box([...document.querySelectorAll('.pot-account-row span')].find(node => node.textContent.startsWith('@'))),
        out: box([...document.querySelectorAll('button')].find(node => node.textContent === 'Sign out')),
        wallet: box(document.querySelector('[aria-label="Connect wallet"]')),
        search: box(document.querySelector('[aria-label="Search"]')),
        toggle: box([...document.querySelectorAll('button')].find(node => node.textContent.includes('🔎'))),
      });
    })()`;
    for (const width of [390, 1280]) {
      await fit('/signed-out', width);
      const signedOut = JSON.parse((await call('Runtime.evaluate', { expression: read, returnByValue: true })).result.value);
      assert.equal(signedOut.inner, width, 'signed out ' + width);
      assert.ok(signedOut.scroll <= width + 1, 'signed-out overflow ' + width);
      assert.equal(signedOut.account.name, 'Account');
      assert.match(signedOut.tier.name, /Tier/);
      assert.match(signedOut.tier.name, /Starter/);
      assert.equal(signedOut.sign.name, 'Sign in with X');
      assert.equal(signedOut.wallet.name, 'Connect wallet');
      assert.equal(signedOut.search.name, 'Search');
      assert.equal(signedOut.toggle.disabled, true);
      for (const item of [signedOut.account, signedOut.tier, signedOut.sign, signedOut.wallet, signedOut.search, signedOut.toggle]) {
        assert.ok(item.w > 8 && item.h > 8 && item.r <= width + 1, width + ' ' + item.name);
      }
      await fit('/signed-in', width);
      const signedIn = JSON.parse((await call('Runtime.evaluate', { expression: read, returnByValue: true })).result.value);
      assert.equal(signedIn.inner, width);
      assert.ok(signedIn.scroll <= width + 1, 'signed-in overflow ' + width);
      assert.match(signedIn.tier.name, /Pro/);
      assert.equal(signedIn.handle.name, '@proofoftouch');
      assert.equal(signedIn.out.name, 'Sign out');
      assert.match(signedIn.text, /AbCd\.\.\.wXyZ/);
      assert.match(signedIn.text, /Disconnect/);
      assert.equal(signedIn.toggle.disabled, false);
      assert.match(signedIn.text, /On\. 4 🔎 replies left/);
    }
    await fit('/confirm', 390);
    const confirm = JSON.parse((await call('Runtime.evaluate', { expression: `(() => {
      const box = (el) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { w: rect.width, h: rect.height, x: rect.x, r: rect.right, name: (el.textContent || '').trim() };
      };
      const heading = document.querySelector('h1');
      const buttons = [...document.querySelectorAll('button')].map(box);
      return JSON.stringify({ inner: innerWidth, scroll: document.documentElement.scrollWidth, heading: box(heading), buttons });
    })()`, returnByValue: true })).result.value);
    assert.equal(confirm.inner, 390);
    assert.ok(confirm.scroll <= 390);
    assert.match(confirm.heading.name, /Sign in to Proof of Touch as @proofoftouch\?/);
    assert.ok(confirm.heading.w > 20 && confirm.heading.r <= 390);
    assert.equal(confirm.buttons.map(button => button.name).join(','), 'Continue,Cancel');
    for (const button of confirm.buttons) {
      assert.ok(button.w > 20 && button.h >= 44 && button.x >= 0 && button.r <= 390);
    }
  } finally {
    await chrome.stop();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
