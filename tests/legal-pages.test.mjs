import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { browser } from './chrome-browser.mjs';
import { pricingDocument } from '../lib/proof/pricing-page.mjs';
import { publicAlphaRequest } from '../lib/proof/public-alpha.mjs';
import { confirmPage } from '../lib/proof/x-auth.mjs';
import { workspaceGate } from '../lib/proof/workspace-gate.mjs';
import { USDC_MINT } from '../lib/proof/pricing.mjs';

const origin = 'https://proofoftouch.com';
const demo = { POT_DEMO: '1' };
const require = createRequire(import.meta.url);
const ts = require('typescript');

function page(name) {
  const source = readFileSync(new URL('../components/legal-pages.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, mod) => `from ${quote}${pathToFileURL(require.resolve(mod)).href}${quote}`)
    .replace("'@/lib/proof/pricing.mjs'", JSON.stringify(new URL('../lib/proof/pricing.mjs', import.meta.url).href))
    .replace("'@/lib/proof/x-reply-bot.mjs'", JSON.stringify(new URL('../lib/proof/x-reply-bot.mjs', import.meta.url).href));
  return import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')).then(mod => mod[name]);
}

test('terms and privacy are public, including through the alpha gate', async () => {
  for (const path of ['/terms', '/privacy']) {
    const request = new Request(origin + path);
    const gated = publicAlphaRequest(request, demo);
    assert.equal(gated instanceof Response, false, path);
    assert.equal(new URL(gated.url).pathname, path);
    assert.equal(workspaceGate(path, 'GET', new URLSearchParams()), null);
  }
  const shell = readFileSync(new URL('../components/public-proof-shell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /href="\/terms"/);
  assert.match(shell, /href="\/privacy"/);
  const html = pricingDocument({ bot: false, rails: ['SOL', 'USDC'], receiving: USDC_MINT, solPrice: 100, receipts: [] });
  assert.match(html, /All sales are final\.[^<]*<a href="\/terms">Terms<\/a>/);
  assert.match(html, /By paying you agree to the <a href="\/terms">Terms<\/a>/);
  const confirm = await confirmPage('proofoftouch').text();
  assert.match(confirm, /href="\/terms"/);
  assert.match(confirm, /href="\/privacy"/);
  const TermsBody = await page('TermsBody');
  const PrivacyBody = await page('PrivacyBody');
  const terms = renderToStaticMarkup(createElement(TermsBody));
  const privacy = renderToStaticMarkup(createElement(PrivacyBody));
  for (const body of [terms, privacy]) {
    assert.match(body, /Last updated Dec 6, 2026/);
    assert.match(body, /Foundra Labs LLC/);
    assert.match(body, /info@foundralabs.com/);
    assert.equal(/\b(DAO|treasury|token)\b/i.test(body), false);
  }
  assert.match(terms, /\$9/);
  assert.match(terms, /\$79/);
  assert.match(terms, /20 credits for \$5/);
  assert.match(terms, /60 credits for \$12/);
  assert.match(terms, /200 credits for \$30/);
  assert.match(terms, /not financial advice/);
  assert.match(terms, /Data by CoinGecko API/);
  assert.match(privacy, /salted SHA-256/);
  assert.match(privacy, /does not store the raw client address/);
  assert.match(privacy, /Data by GeckoTerminal/);
  assert.match(privacy, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.match(privacy, /reply email or X handle/);
  assert.match(privacy, /category/);
  assert.match(privacy, /severityHint/);
  assert.match(privacy, /purged periodically, generally within about a day/);
  assert.match(privacy, /pot_session/);
  assert.match(privacy, /pot_x_oauth/);
  assert.match(privacy, /pot_x_confirm/);
  assert.match(privacy, /__Host-pot-staging/);
  assert.match(privacy, /encrypted before it is stored/);
  assert.match(privacy, /is not saved/);
});

test('terms and privacy render in the dark page at 390px and on the desktop', async () => {
  const TermsBody = await page('TermsBody');
  const PrivacyBody = await page('PrivacyBody');
  const terms = renderToStaticMarkup(createElement(TermsBody));
  const privacy = renderToStaticMarkup(createElement(PrivacyBody));
  const foot = '<footer class="pot-foot pot-container"><nav class="pot-foot-links" aria-label="Legal"><a class="pot-link" href="/terms">Terms</a><a class="pot-link" href="/privacy">Privacy</a></nav></footer>';
  const document = body => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app/tokens.css"><link rel="stylesheet" href="/app/evidence.css"><title>Legal</title></head><body><div class="pot-app"><main class="pot-container">${body}</main>${foot}</div></body></html>`;
  const pages = { '/terms': document(terms), '/privacy': document(privacy) };
  const root = new URL('../', import.meta.url);
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (pages[url.pathname]) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pages[url.pathname]);
      return;
    }
    const file = url.pathname === '/app/tokens.css' ? 'app/tokens.css' : url.pathname === '/app/evidence.css' ? 'app/evidence.css' : '';
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/css' });
    res.end(readFileSync(new URL(file, root)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chrome = await browser();
  try {
    const address = server.address();
    const base = 'http://127.0.0.1:' + address.port;
    for (const path of ['/terms', '/privacy']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('content-type') || '', /text\/html/);
      assert.match(await response.text(), /Last updated Dec 6, 2026/);
    }
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    for (const path of ['/terms', '/privacy']) {
      for (const width of [390, 1280]) {
        await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
        await call('Page.navigate', { url: base + path });
        let last = '';
        for (let i = 0; i < 40; i += 1) {
          const ready = await call('Runtime.evaluate', {
            expression: `(() => [document.querySelector('h1') ? document.querySelector('h1').textContent : '', document.body.innerText.includes('Last updated Dec 6, 2026') ? '1' : '0', document.styleSheets.length, window.innerWidth].join('|'))()`,
            returnByValue: true,
          });
          last = String(ready.result?.value || '');
          const [title, dated, sheets, inner] = last.split('|');
          if (title && dated === '1' && Number(sheets) >= 2 && Number(inner) === width) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        const read = await call('Runtime.evaluate', {
          expression: `(() => {
            const link = document.querySelector('a[href="/terms"], a[href="/privacy"]');
            const box = link ? link.getBoundingClientRect() : null;
            return JSON.stringify({
              text: document.body.innerText, scroll: document.documentElement.scrollWidth, inner: window.innerWidth,
              link: box ? { h: box.height, r: box.right } : null,
            });
          })()`,
          returnByValue: true,
        });
        const view = JSON.parse(read.result.value);
        assert.equal(view.inner, width, path);
        assert.ok(view.scroll <= width + 1, path + ' scroll ' + view.scroll);
        assert.match(view.text, /Last updated Dec 6, 2026/);
        assert.ok(view.link && view.link.h >= 20 && view.link.r <= width + 1, path);
      }
    }
  } finally {
    await chrome.stop();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
