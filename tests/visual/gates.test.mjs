import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import abr from '../../lib/proof/fixtures/abr-buyer-sample.json' with { type: 'json' };
import { browser } from '../chrome-browser.mjs';

const root = new URL('../../', import.meta.url);
const axeSource = readFileSync(new URL('../../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="/app/tokens.css"><link rel="stylesheet" href="/app/evidence.css">
<title>${title}</title></head><body><div class="pot-app">
<header class="pot-topbar"><div class="pot-container">
<a class="pot-brand" href="/"><img src="/proof-mark.png" alt="" width="30" height="30"><span>Proof of Touch</span></a>
<nav class="pot-nav" aria-label="Primary">
<a class="link" href="/">Token check</a><a class="link" href="/wallet">Wallet health</a>
<a class="link" href="/methodology">How it works</a>
<a class="pot-iconbtn" href="/" aria-label="Search"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/></svg></a>
<div class="pot-wallet"><details class="wallet-pill"><summary>AbCd…wXyZ</summary></details></div>
</nav></div></header>
<main class="pot-container"><div class="pot-page">${body}</div></main>
<footer class="pot-foot pot-container"><a class="pot-foot-method" href="/methodology">How it works</a>
<span class="pot-credit">Market data: CoinGecko API · Chain facts: Solana RPC</span></footer>
</div></body></html>`;

const pages = {
  home: page('Home', `<h1>Check a Solana token</h1>
<div class="pot-seg" role="group" aria-label="Check"><button type="button" aria-pressed="true">Token check</button><a href="/wallet">Wallet health</a></div>
<details><summary>Why this page says not checked</summary><p>A missing source stays hidden.</p></details>`),
  stats: page('Stats', `<section class="pot-card pot-id" style="overflow-wrap:anywhere"><div class="pot-stats" style="--n:4">
<div class="pot-stat"><span>Market cap</span><b class="num">$68.2B</b></div>
<div class="pot-stat"><span>Liquidity</span><b class="num">$9.6K</b></div>
<div class="pot-stat"><span>24h volume</span><b class="num">$78.9K</b></div>
<div class="pot-stat"><span>Holders</span><b class="num">9,635,874</b></div>
</div></section>`),
  token: page('Token', `<h1>Token</h1>
<section class="pot-card" aria-label="Launch window"><h2>Launch window</h2>
<div class="pot-bars" role="img" aria-label="Slot 0, 2. Slot 1, 0"><i data-early="true" style="height:40px"></i><i style="height:4px"></i></div></section>
<section class="pot-card"><h2>Holder map</h2>
<svg viewBox="0 0 120 120" aria-label="Holder circles"><a href="https://solscan.io/account/holder"><circle cx="40" cy="40" r="16"></circle><text x="40" y="40">P</text></a></svg>
<details><summary>Why?</summary><p>Program accounts include vaults.</p></details></section>`),
  wallet: page('Wallet', `<h1>Wallet health</h1>
<section class="pot-card"><h2>Risky tokens you hold</h2><p>No tokens to check</p>
<details><summary>Why?</summary><p>Both token programs returned no accounts.</p></details>
<button type="button">Check another wallet</button></section>`),
  unchecked: page('Unchecked', `<h1>Not checked</h1><p>Not checked: source unavailable</p>`),
  hero: page('Hero', `<article class="pot-card pot-card--raised pot-hero" data-tone="risk">
<span class="pot-eyebrow">Verdict · checked 19:49 UTC</span>
<span class="pot-pill pot-pill--lg" data-tone="risk">Some concerns</span>
<div class="pot-hero__stat"><span class="pot-hero__figure">29.03</span><span class="pot-hero__unit">%</span></div>
<div class="pot-track" role="img" aria-label="Largest LP wallet holds 29.03% of the pool shares"><i data-emphasis="true" style="flex:29.03"></i><i style="flex:70.97"></i></div>
<h2 class="pot-hero__title">LP shares held by one wallet</h2>
<p class="pot-hero__sentence">One wallet holds 29.03% of this pool’s LP shares.</p>
</article>`),
  safety: page('Safety', `<div class="pot-safety">
<div class="pot-cell pot-cell--wide is-wide" data-tone="idle"><div class="pot-ladder"><div class="pot-ladder__tile"><span>Burned or reserved</span><b>70.97%</b></div><div class="pot-ladder__tile"><span>Locked</span><b>0%</b></div><div class="pot-ladder__tile"><span>Wallets</span><b>29.03%</b></div></div></div>
<div class="pot-cell pot-cell--wide is-wide" data-tone="watch"><div class="pot-gauge" data-tone="watch"><svg viewBox="0 0 200 118"></svg></div></div>
<div class="pot-cell" data-tone="safe">Mint</div>
<div class="pot-cell" data-tone="safe">Freeze</div>
<div class="pot-cell" data-tone="idle">Creator</div>
<div class="pot-cell" data-tone="safe">Token-2022</div>
<div class="pot-cell" data-tone="watch">Early</div>
<div class="pot-cell" data-tone="idle">Holders</div>
</div><button type="button" class="pot-why">Why?</button>`),
  'briefing-signed-out': page('Signed out', `<form data-briefing="signed-out"><label for="wallet-address">Solana wallet address</label><input id="wallet-address"><button type="button">Connect wallet</button><button type="submit">Check wallet</button></form>`),
  'briefing-loading': page('Loading', `<div role="status" data-briefing="loading"><p>Reading tokens · Reading approvals · Reading owner changes</p><div class="pot-skeleton"></div></div><button type="button">Check wallet</button>`),
  'briefing-unread': page('Unread', `<section class="pot-card pot-unread" data-tone="idle" data-briefing="unread"><h2>We couldn't read this wallet right now</h2><p>prices, token names, mint accounts, airdrop check, token program: source unavailable</p><button type="button">Retry</button><button type="button">Try another wallet</button></section>`),
};

function serve() {
  const allowed = new Map([
    ['/app/tokens.css', 'app/tokens.css'],
    ['/app/evidence.css', 'app/evidence.css'],
    ['/proof-mark.png', 'public/proof-mark.png'],
  ]);
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (pages[url.pathname.slice(1)]) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pages[url.pathname.slice(1)]);
      return;
    }
    if (url.pathname === '/home-app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(homeBundle);
      return;
    }
    if (url.pathname === '/home-app' || url.pathname === '/' ||
        url.pathname === '/t/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/app/tokens.css"><link rel="stylesheet" href="/app/evidence.css"><title>Home app</title></head><body><div id="root"></div><script type="module" src="/home-app.js"></script></body></html>`);
      return;
    }
    if (url.pathname === '/api/mint-investigation') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ report: { chain: abr } }));
      return;
    }
    if (url.pathname === '/api/mint-quick-check') {
      const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        kind: 'checked', checkedAt: '2026-12-03T10:00:00.000Z', coverage: ['Mint account'],
        facts: [{ alert: false, title: 'No mint or freeze authority is set', detail: 'Both authorities are unset.', source: 'Solana RPC', href: 'https://solscan.io/token/' + mint + '#holders', slot: 1 }],
      }));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const file = allowed.get(url.pathname);
    if (!file) { res.writeHead(404); res.end(); return; }
    const body = readFileSync(new URL(file, root));
    res.writeHead(200, { 'content-type': url.pathname.endsWith('.png') ? 'image/png' : 'text/css' });
    res.end(body);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    const nudge = setTimeout(() => { try { server.closeAllConnections?.(); } catch { /* already closed */ } }, 1500);
    const fail = setTimeout(() => reject(new Error('HTTP server did not close')), 3000);
    server.close(error => {
      clearTimeout(nudge);
      clearTimeout(fail);
      if (error) reject(error);
      else resolve();
    });
  });
}

const homeBundle = await (async () => {
  const store = fileURLToPath(new URL('../../node_modules/.pnpm', import.meta.url));
  const packed = readdirSync(store).find(entry => entry.startsWith('esbuild@'));
  const require = createRequire(store + '/' + packed + '/node_modules/esbuild/package.json');
  const esbuild = require('esbuild');
  const outfile = '/tmp/pot-home-entry.js';
  await esbuild.build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: ['tests/visual/home-entry.tsx'],
    bundle: true,
    format: 'esm',
    outfile,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{
      name: 'app-aliases',
      setup(build) {
        const withExt = base => {
          for (const ext of ['.tsx', '.ts', '.mjs', '.js', '.json']) {
            if (existsSync(base + ext)) return base + ext;
            if (existsSync(base + '/index' + ext)) return base + '/index' + ext;
          }
          return base;
        };
        build.onResolve({ filter: /^@\// }, args => ({ path: withExt(fileURLToPath(new URL(args.path.slice(2), root))) }));
        build.onResolve({ filter: /^\./ }, args => {
          const base = fileURLToPath(new URL(args.path, 'file://' + args.resolveDir + '/'));
          const resolved = withExt(base);
          return resolved === base ? null : { path: resolved };
        });
        build.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'css-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
          contents: 'export default new Proxy({}, { get: (_, key) => String(key) })',
          loader: 'js',
        }));
      },
    }],
  });
  return readFileSync(outfile);
})();

test('fixture pages keep their width, focus, and serious axe results clear', async () => {
  const server = await serve();
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  let chrome;
  try {
    chrome = await browser();
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    for (const [name, width] of [['home', 390], ['home', 1280], ['token', 390], ['token', 1280], ['wallet', 390], ['wallet', 1280], ['unchecked', 390], ['hero', 390], ['hero', 1280], ['safety', 390], ['safety', 1280], ['briefing-signed-out', 390], ['briefing-signed-out', 1280], ['briefing-loading', 390], ['briefing-unread', 1280], ['stats', 360], ['stats', 390]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      await call('Page.navigate', { url: origin + '/' + name });
      const titles = { home: 'Home', token: 'Token', wallet: 'Wallet', unchecked: 'Unchecked', hero: 'Hero', safety: 'Safety', 'briefing-signed-out': 'Signed out', 'briefing-loading': 'Loading', 'briefing-unread': 'Unread', stats: 'Stats' };
      for (let i = 0; i < 30; i += 1) {
        const ready = await call('Runtime.evaluate', { expression: 'document.title + ":" + document.styleSheets.length', returnByValue: true });
        const [title, sheets] = String(ready.result.value).split(':');
        if (title === titles[name] && Number(sheets) > 0) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const measure = `(() => { const nav = document.querySelector('.pot-nav a[href="/methodology"]'); const foot = document.querySelector('.pot-foot-method'); return JSON.stringify({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth, method: nav ? getComputedStyle(nav).display : '', foot: foot ? getComputedStyle(foot).display : '', title: document.title, sheets: [...document.styleSheets].map(sheet => { try { return String(sheet.href) + ' ' + sheet.cssRules.length; } catch (error) { return String(sheet.href) + ' ' + error.message; } }) }); })()`;
      let box = null;
      for (let i = 0; i < 40; i += 1) {
        const layout = await call('Runtime.evaluate', { expression: measure, returnByValue: true });
        if (typeof layout.result?.value !== 'string') {
          await new Promise(resolve => setTimeout(resolve, 50));
          continue;
        }
        box = JSON.parse(layout.result.value);
        if (box.title === titles[name] && box.sheets.some(sheet => / \d+$/.test(sheet))) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.ok(box && box.title === titles[name], name + ' ' + width + ' did not render ' + JSON.stringify(box));
      assert.equal(box.scroll <= box.inner, true, name + ' ' + width + ' ' + JSON.stringify(box));
      if (name === 'hero' && width === 1280) {
        const track = await call('Runtime.evaluate', { expression: `(() => { const bar = document.querySelector('.pot-track'); const launch = document.querySelector('.pot-barstrip'); return JSON.stringify({ height: bar ? bar.getBoundingClientRect().height : 0, launch: Boolean(launch) }); })()`, returnByValue: true });
        const heroBar = JSON.parse(track.result.value);
        assert.equal(heroBar.height, 10);
        assert.equal(heroBar.launch, false);
      }
      if (name === 'briefing-unread') {
        const unread = await call('Runtime.evaluate', { expression: `(() => JSON.stringify({ hero: Boolean(document.querySelector('.pot-hero')), cards: document.querySelectorAll('.pot-unread').length, buttons: document.querySelectorAll('button').length }))()`, returnByValue: true });
        const card = JSON.parse(unread.result.value);
        assert.equal(card.hero, false);
        assert.equal(card.cards, 1);
        assert.equal(card.buttons, 2);
      }
      if (name === 'safety' && width === 1280) {
        const grid = await call('Runtime.evaluate', { expression: `(() => { const gauge = document.querySelector('.pot-gauge'); const safety = document.querySelector('.pot-safety'); const cols = getComputedStyle(safety).gridTemplateColumns.split(' ').filter(Boolean); return JSON.stringify({ gauge: gauge.getBoundingClientRect().width, cols: cols.length }); })()`, returnByValue: true });
        const safety = JSON.parse(grid.result.value);
        assert.ok(safety.gauge > 0 && safety.gauge <= 220, 'gauge ' + safety.gauge);
        assert.equal(safety.cols, 6);
      }
      if (name === 'hero') {
        const hero = await call('Runtime.evaluate', { expression: `(() => { const figure = document.querySelector('.pot-hero__figure'); const unit = document.querySelector('.pot-hero__unit'); return JSON.stringify({ figure: figure && figure.textContent, unit: unit && unit.textContent }); })()`, returnByValue: true });
        const shown = JSON.parse(hero.result.value);
        assert.equal(shown.figure, '29.03');
        assert.equal(shown.unit, '%');
      }
      if (name === 'briefing-unread') {
        const unread = await call('Runtime.evaluate', { expression: `document.querySelectorAll('button').length + ':' + document.body.innerText.includes("couldn't read")`, returnByValue: true });
        assert.match(String(unread.result.value), /^2:true$/);
      }
      if (name === 'briefing-signed-out') {
        const signed = await call('Runtime.evaluate', { expression: `document.body.innerText.includes('Connect wallet')`, returnByValue: true });
        assert.equal(signed.result.value, true);
      }
      if (name === 'briefing-loading') {
        const loading = await call('Runtime.evaluate', { expression: `document.body.innerText.includes('Reading tokens')`, returnByValue: true });
        assert.equal(loading.result.value, true);
      }
      if (name === 'home' && width === 390) {
        assert.equal(box.method, 'none', JSON.stringify(box));
        assert.notEqual(box.foot, 'none');
      }
      if (name === 'home' && width === 1280) {
        assert.notEqual(box.method, 'none', JSON.stringify(box));
        assert.equal(box.foot, 'none');
      }
      if (name === 'stats') {
        const strip = await call('Runtime.evaluate', { expression: `(() => {
          const grid = document.querySelector('.pot-stats');
          const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean);
          const lines = node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const tops = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
            return { text: node.textContent, lines: tops.size, overflow: node.scrollWidth - node.clientWidth };
          };
          return JSON.stringify({
            cols: cols.length,
            labels: [...grid.querySelectorAll('.pot-stat span')].map(lines),
            values: [...grid.querySelectorAll('.pot-stat b')].map(lines),
            scroll: document.documentElement.scrollWidth,
            inner: innerWidth,
          });
        })()`, returnByValue: true });
        const stats = JSON.parse(strip.result.value);
        assert.equal(stats.cols, 2, width + ' columns ' + JSON.stringify(stats));
        assert.equal(stats.scroll - stats.inner, 0, width + ' scrolls ' + JSON.stringify(stats));
        for (const row of [...stats.labels, ...stats.values]) {
          assert.equal(row.lines, 1, width + ' wraps ' + row.text);
          assert.ok(row.overflow <= 1, width + ' overflows ' + row.text + ' by ' + row.overflow);
        }
      }
      const focus = await call('Runtime.evaluate', { expression: `(() => { const el = document.querySelector('button, summary, a.pot-iconbtn'); el.focus(); const style = getComputedStyle(el); return style.boxShadow !== 'none' || style.outlineStyle !== 'none'; })()`, returnByValue: true });
      assert.equal(focus.result.value, true, name + ' focus is invisible');
      await call('Runtime.evaluate', { expression: axeSource });
      const audit = await call('Runtime.evaluate', {
        expression: `axe.run(document,{resultTypes:['violations']}).then(result => JSON.stringify(result.violations.filter(row => row.impact === 'serious' || row.impact === 'critical').map(row => row.id)))`,
        awaitPromise: true, returnByValue: true,
      });
      assert.deepEqual(JSON.parse(audit.result.value), [], name + ' ' + width);
      const shot = await call('Page.captureScreenshot', { format: 'png' });
      const png = Buffer.from(shot.data, 'base64');
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), width);
    }
    await call('Page.navigate', { url: origin + '/home' });
    for (let i = 0; i < 30; i += 1) {
      // The title is available before the two render-blocking stylesheets finish.
      const ready = await call('Runtime.evaluate', { expression: 'document.title === "Home" && document.readyState === "complete" && document.styleSheets.length >= 2', returnByValue: true });
      if (ready.result.value === true) break;
      assert.ok(i < 29, 'Home styles did not load before measuring the navigation');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await call('Emulation.setDeviceMetricsOverride', { width: 420, height: 844, deviceScaleFactor: 1, mobile: false });
    const overlap = await call('Runtime.evaluate', { expression: `(() => { const rect = el => { const style = getComputedStyle(el); if (style.display === 'none') return null; const box = el.getBoundingClientRect(); return { x: box.x, r: box.right, y: box.y, b: box.bottom }; }; const brand = rect(document.querySelector('.pot-brand')); const method = rect(document.querySelector('.pot-nav a[href="/methodology"]')); const wallet = rect(document.querySelector('.wallet-pill summary')); const hit = (a, b) => a && b && a.x < b.r - 1 && a.r > b.x + 1 && a.y < b.b - 1 && a.b > b.y + 1; return JSON.stringify({ inner: innerWidth, method, overlap: hit(brand, method) || hit(brand, wallet) || hit(method, wallet) }); })()`, returnByValue: true });
    const tight = JSON.parse(overlap.result.value);
    assert.equal(tight.inner, 420);
    assert.equal(tight.method, null);
    assert.equal(Boolean(tight.overlap), false);
  } finally {
    if (chrome) await chrome.stop();
    await closeServer(server);
  }
});

test('the real home keeps a full-width result at 1024 and 1280', async () => {
  const server = await serve();
  const origin = 'http://127.0.0.1:' + server.address().port;
  let chrome;
  try {
    chrome = await browser();
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    for (const width of [1024, 1280]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await call('Page.navigate', { url: origin + '/home-app' });
      let before = null;
      for (let i = 0; i < 40; i += 1) {
        const read = await call('Runtime.evaluate', { expression: `(() => { const card = document.querySelector('.pot-example'); const split = document.querySelector('.pot-home-split'); const article = document.querySelector('[aria-label="Mint check result"]'); return JSON.stringify({ card: card ? card.getBoundingClientRect().width : 0, split: Boolean(split), article: Boolean(article), scroll: document.documentElement.scrollWidth, inner: innerWidth }); })()`, returnByValue: true });
        if (typeof read.result?.value !== 'string') {
          await new Promise(resolve => setTimeout(resolve, 100));
          continue;
        }
        before = JSON.parse(read.result.value);
        if (before.card > 80 && before.split) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(before.article, false, width + ' before ' + JSON.stringify(before));
      assert.equal(before.scroll <= before.inner, true, width + ' before scrolls');
      assert.ok(before.card > 80, width + ' example card ' + JSON.stringify(before));
      await call('Page.navigate', { url: origin + '/home-app?after=1' });
      let after = null;
      for (let i = 0; i < 40; i += 1) {
        const read = await call('Runtime.evaluate', { expression: `(() => { const article = document.querySelector('[aria-label="Mint check result"]'); const inside = Boolean(article && article.closest('.pot-home-split')); return JSON.stringify({ width: article ? article.getBoundingClientRect().width : 0, inside, scroll: document.documentElement.scrollWidth, inner: innerWidth }); })()`, returnByValue: true });
        if (typeof read.result?.value !== 'string') {
          await new Promise(resolve => setTimeout(resolve, 100));
          continue;
        }
        after = JSON.parse(read.result.value);
        if (after.width > 100) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(after.inside, false, width + ' result is in the example column');
      assert.ok(after.width > width * 0.7, width + ' result width ' + JSON.stringify(after));
      assert.equal(after.scroll <= after.inner, true, width + ' after scrolls');
    }
  } finally {
    if (chrome) await chrome.stop();
    await closeServer(server);
  }
});

test('New search clears root and direct-mint URLs without replaying or adding history', async () => {
  const server = await serve();
  const origin = 'http://127.0.0.1:' + server.address().port;
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const query = '?api=1&campaign=two%20words&campaign=again';
  const hash = '#keep%20this';
  let chrome;
  try {
    chrome = await browser();
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
    async function until(expression, message) {
      for (let i = 0; i < 60; i++) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail(message);
    }
    const mintRequests = "performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname === '/api/mint-quick-check').length";
    const input = "document.getElementById('quick-mint-address')";
    const result = "document.querySelector('[aria-label=\"Mint check result\"]')";
    await call('Runtime.enable');
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    for (const path of ['/' + query + '&mint=' + mint + hash, '/t/' + mint + query + hash]) {
      await call('Page.navigate', { url: origin + '/home' });
      await until("document.title === 'Home'", 'Back sentinel did not load');
      await call('Page.navigate', { url: origin + path });
      await until(`${result} && ${mintRequests} === 1`, 'mint result did not load from the fixture');
      await evaluate("history.replaceState({ ...history.state, potFixture: 'preserve me' }, '')");
      const historySize = await evaluate('history.length');
      const pageStart = await evaluate('performance.timeOrigin');
      assert.equal(await evaluate("(() => { const found = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'New search'); if (!found) return false; found.click(); return true; })()"), true);
      await until(`document.activeElement === ${input} && !${result}`, 'New search did not restore input focus');
      assert.equal(await evaluate('location.pathname + location.search + location.hash'), '/' + query + hash);
      assert.equal(await evaluate('history.length'), historySize);
      assert.equal(await evaluate('history.state.potFixture'), 'preserve me');
      assert.equal(await evaluate('performance.timeOrigin'), pageStart, 'reset should not reload');
      assert.equal(await evaluate(mintRequests), 1, 'reset should not start another mint check');
      await call('Page.reload');
      await until(`${input} && performance.timeOrigin !== ${pageStart}`, 'clean page did not reload');
      assert.equal(await evaluate(`Boolean(${result})`), false);
      assert.equal(await evaluate(mintRequests), 0, 'clean reload should not request the previous mint');
      await evaluate('history.back()');
      await until("location.pathname === '/home'", 'Back returned to stale mint instead of prior page');
    }
  } finally {
    if (chrome) await chrome.stop();
    await closeServer(server);
  }
});
