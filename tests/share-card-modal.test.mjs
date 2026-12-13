import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildVerdictReceipt } from '../lib/proof/verdict-receipt.mjs';
import { browser, chromeBin } from './chrome-browser.mjs';

const require = createRequire(import.meta.url);
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const snapshot = 'a'.repeat(64);
const name = 'FSD Magic Cat';
const permalink = 'https://proofoftouch.com/receipt/' + mint;
const dated = permalink + '?snapshot=' + snapshot;
const image = '/api/share-card?mint=' + mint;
const datedImage = image + '&v=' + snapshot;

function compile(source) {
  const ts = require('typescript');
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?|react-dom)\1/g, (_, quote, specifier) => `from ${quote}${pathToFileURL(require.resolve(specifier)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, file) => `from ${quote}${new URL('../lib/proof/' + file, import.meta.url).href}${quote}`);
}

function dataUrl(source) {
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

const modalSource = readFileSync(new URL('../components/share-card-modal.tsx', import.meta.url), 'utf8')
  .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });');
const modalUrl = dataUrl(compile(modalSource));
const modal = await import(modalUrl);

function attr(html, name, pattern) {
  const match = html.match(pattern);
  assert.ok(match, name + ' missing in ' + html.slice(0, 500));
  return match[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"');
}

test('the share card markup copies the permalink, limits the X post to the name, and hides system share', () => {
  const { ShareCardModal, canonicalCardPermalink, xIntentUrl, shareCardImagePath } = modal;
  assert.equal(canonicalCardPermalink(mint), permalink);
  assert.equal(canonicalCardPermalink(mint, snapshot), dated);
  assert.equal(shareCardImagePath(mint), image);
  assert.equal(shareCardImagePath(mint, snapshot), datedImage);
  const intent = new URL(xIntentUrl(permalink, name));
  assert.equal(intent.origin + intent.pathname, 'https://x.com/intent/tweet');
  assert.equal(intent.searchParams.get('url'), permalink);
  assert.equal(intent.searchParams.get('text'), name);
  assert.deepEqual([...intent.searchParams.keys()].sort(), ['text', 'url']);

  const html = renderToStaticMarkup(createElement(ShareCardModal, {
    mint, tokenName: name, label: 'Some concerns', onClose() {},
    credits: [
      { label: 'Data by CoinGecko API', href: 'https://www.coingecko.com/en/api' },
      { label: 'Data by GeckoTerminal', href: 'https://www.geckoterminal.com' },
    ],
  }));
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  const labelled = attr(html, 'label', /aria-labelledby="([^"]+)"/);
  assert.match(html, new RegExp('id="' + labelled.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*>' + name + ' share receipt<'));
  assert.match(html, /alt="FSD Magic Cat share receipt, Some concerns"/);
  assert.equal(attr(html, 'image', /<img[^>]*src="([^"]+)"/), image);
  const x = new URL(attr(html, 'x', /href="(https:\/\/x\.com\/intent\/tweet[^"]*)"/));
  assert.equal(x.searchParams.get('url'), permalink);
  assert.equal(x.searchParams.get('text'), name);
  assert.deepEqual([...x.searchParams.keys()].sort(), ['text', 'url']);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, />Share on X</);
  assert.equal(attr(html, 'download', /<a[^>]*download="([^"]+)"[^>]*>Download PNG</), 'fsd-magic-cat-card.png');
  assert.match(html, /href="\/api\/share-card\?mint=/);
  assert.match(html, />Copy link</);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, />Share</);
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/en\/api"[^>]*>Data by CoinGecko API</);
  assert.match(html, /href="https:\/\/www\.geckoterminal\.com"[^>]*>Data by GeckoTerminal</);
  assert.doesNotMatch(html, /DAO|treasury|moon|guaranteed/i);

  const geckoOnly = renderToStaticMarkup(createElement(ShareCardModal, {
    mint, snapshot, tokenName: 'Fixtureglass', label: 'Not checked', onClose() {},
    credits: [{ label: 'Data by GeckoTerminal', href: 'https://example.invalid' }],
  }));
  assert.match(geckoOnly, /href="https:\/\/www\.geckoterminal\.com"/);
  assert.doesNotMatch(geckoOnly, /Data by CoinGecko API|example\.invalid/);
  assert.equal(attr(geckoOnly, 'dated image', /<img[^>]*src="([^"]+)"/), datedImage);
  const datedIntent = new URL(attr(geckoOnly, 'dated x', /href="(https:\/\/x\.com\/intent\/tweet[^"]*)"/));
  assert.equal(datedIntent.searchParams.get('url'), dated);
  assert.equal(datedIntent.searchParams.get('text'), 'Fixtureglass');
});

test('without JavaScript the trigger is a link to the permalink and the dialog stays closed', () => {
  const html = renderToStaticMarkup(createElement(modal.ShareCardLink, {
    mint, snapshot, tokenName: name, label: 'Some concerns',
  }));
  assert.equal(attr(html, 'href', /href="([^"]+)"/), '/receipt/' + mint + '?snapshot=' + snapshot);
  assert.match(html, />Share receipt</);
  assert.doesNotMatch(html, /role="dialog"|<script/);
});

test('a direct permalink visit is unchanged', async () => {
  const page = readFileSync(new URL('../app/receipt/[mint]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /shareOrigin\(\(env as \{ POT_SITE_URL\?: string \}\)\.POT_SITE_URL \|\| ''\)/);
  assert.match(page, /const image = origin \+ '\/api\/share-card\?mint=' \+ model\.mint \+ \(snapshot \? '&v=' \+ snapshot : ''\)/);
  assert.match(page, /const page = origin \+ model\.sharePath \+ \(snapshot \? '\?snapshot=' \+ snapshot : ''\)/);
  assert.match(page, /<VerdictReceipt model=\{model\} snapshot=\{snapshot\} saveId=\{saveId\} \/>/);
  assert.doesNotMatch(page, /share-card-modal|role="dialog"/);

  const pot = dataUrl(compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8')));
  const mintView = dataUrl(compile(readFileSync(new URL('../components/receipt-mint.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${pot}${quote}`));
  const view = dataUrl(compile(readFileSync(new URL('../components/verdict-receipt.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${pot}${quote}`)
    .replace(/from (['"])\.\/receipt-mint\1/g, (_, quote) => `from ${quote}${mintView}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${modalUrl}${quote}`));
  const View = (await import(view)).default;
  const model = buildVerdictReceipt({
    mint,
    facts: [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/' + mint, source: 'Solana mint account', slot: 4 }],
    info: {
      kind: 'info', name: 'Fixtureglass', symbol: 'FGLS',
      endpoint: '/onchain/networks/solana/tokens/' + mint + '/info',
      holders: { count: 1280, lastUpdated: '2026-12-03T19:49:00.000Z' },
      attribution: 'Data by CoinGecko API',
    },
  });
  const html = renderToStaticMarkup(createElement(View, { model }));
  assert.match(html, /Fixtureglass/);
  assert.match(html, />Open the full check</);
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.match(html, /Data by CoinGecko API/);
  assert.match(html, new RegExp('href="/receipt/' + mint + '"'));
  assert.match(html, />Share receipt</);
  assert.doesNotMatch(html, /role="dialog"|aria-modal|x\.com\/intent/);
  const datedHtml = renderToStaticMarkup(createElement(View, { model, snapshot }));
  assert.match(datedHtml, new RegExp('href="/receipt/' + mint + '\\?snapshot=' + snapshot + '"'));
  assert.doesNotMatch(datedHtml, /role="dialog"/);
});

function loadEsbuild() {
  try { return require('esbuild'); } catch { /* pnpm may leave it unhoisted */ }
  const store = fileURLToPath(new URL('../node_modules/.pnpm/', import.meta.url));
  const packed = readdirSync(store).find(entry => entry.startsWith('esbuild@'));
  if (!packed) throw new Error('esbuild is not installed');
  return createRequire(join(store, packed, 'node_modules/esbuild/package.json'))('esbuild');
}

function pageHtml(share) {
  const props = JSON.stringify({
    mint, tokenName: name, label: 'Some concerns',
    credits: [
      { label: 'Data by CoinGecko API', href: 'https://www.coingecko.com/en/api' },
      { label: 'Data by GeckoTerminal', href: 'https://www.geckoterminal.com' },
    ],
  });
  const shareMock = share
    ? `Object.defineProperty(navigator, 'share', { configurable: true, writable: true, value(data) { window.__shared = { url: data && data.url, title: data && data.title, keys: Object.keys(data || {}) }; return Promise.resolve(); } });`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/modal.css"><title>Share card</title>
<style>html,body{margin:0;background:#090D0C;color:#EEF4EF}</style></head><body>
<div id="root"></div>
<script>
window.__shareProps = ${props};
window.__copied = '';
window.__shared = null;
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText(value) { window.__copied = String(value); return Promise.resolve(); } } });
${shareMock}
</script>
<script type="module" src="/app.js"></script>
</body></html>`;
}

test('the modal opens on the trigger, copies the permalink, and returns focus on Escape', async () => {
  const bin = chromeBin();
  assert.ok(bin, 'google-chrome is required');
  const esbuild = loadEsbuild();
  const outfile = join(tmpdir(), 'share-card-modal-entry.js');
  const entry = join(tmpdir(), 'share-card-modal-entry.tsx');
  writeFileSync(entry, `import { createRoot } from 'react-dom/client';
import { ShareCardLink } from '@/components/share-card-modal';
const props = window.__shareProps;
createRoot(document.getElementById('root')).render(<ShareCardLink {...props} />);
`);
  const root = new URL('../', import.meta.url);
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
        build.onResolve({ filter: /^\./ }, args => {
          const base = new URL(args.path, 'file://' + args.resolveDir + '/').pathname;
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
  const bundle = readFileSync(outfile);
  const modalCss = readFileSync(new URL('../components/share-card-modal.module.css', import.meta.url));
  const tokensCss = readFileSync(new URL('../app/tokens.css', import.meta.url));
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/check' || url.pathname === '/check-share') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml(url.pathname === '/check-share'));
      return;
    }
    if (url.pathname === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(bundle);
      return;
    }
    if (url.pathname === '/modal.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end(modalCss);
      return;
    }
    if (url.pathname === '/tokens.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end(tokensCss);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<p>permalink page</p>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let chrome;
  const stop = async () => {
    try {
      if (chrome) await chrome.stop();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  };
  try {
    chrome = await browser();
    const send = chrome.send;
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    const evaluate = async expression => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const until = async expression => {
      let last;
      for (let i = 0; i < 50; i += 1) {
        last = await evaluate(expression);
        if (last) return last;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error('timed out ' + expression + ' ' + last);
    };

    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
    await call('Page.navigate', { url: origin + '/check' });
    await until(`document.querySelector('[data-share-card]') && document.styleSheets.length >= 2 ? 'ready' : ''`);
    assert.equal(await evaluate(`document.querySelector('[role="dialog"]') ? 'open' : ''`), '');
    await evaluate(`document.querySelector('[data-share-card]').click()`);
    await until(`document.querySelector('[role="dialog"]') ? 'open' : ''`);
    assert.equal(await evaluate('location.pathname'), '/check');
    const opened = JSON.parse(await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const image = dialog.querySelector('img');
      const intent = new URL(dialog.querySelector('a[href*="x.com/intent/tweet"]').href);
      const download = [...dialog.querySelectorAll('a')].find(link => link.textContent === 'Download PNG');
      const labelled = document.getElementById(dialog.getAttribute('aria-labelledby'));
      return JSON.stringify({
        modal: dialog.getAttribute('aria-modal'),
        heading: labelled && labelled.textContent,
        alt: image.getAttribute('alt'),
        src: image.getAttribute('src'),
        url: intent.searchParams.get('url'),
        text: intent.searchParams.get('text'),
        keys: [...intent.searchParams.keys()],
        target: dialog.querySelector('a[href*="intent/tweet"]').getAttribute('target'),
        rel: dialog.querySelector('a[href*="intent/tweet"]').getAttribute('rel'),
        downloadHref: download.getAttribute('href'),
        share: [...dialog.querySelectorAll('button')].some(button => button.textContent === 'Share'),
        focused: document.activeElement === dialog,
      });
    })()`));
    assert.equal(opened.modal, 'true');
    assert.equal(opened.heading, name + ' share receipt');
    assert.equal(opened.alt, name + ' share receipt, Some concerns');
    assert.equal(opened.src, image);
    assert.equal(opened.url, permalink);
    assert.equal(opened.text, name);
    assert.deepEqual(opened.keys.sort(), ['text', 'url']);
    assert.equal(opened.target, '_blank');
    assert.match(opened.rel, /\bnoopener\b/);
    assert.equal(opened.downloadHref, image);
    assert.equal(opened.share, false);
    assert.equal(opened.focused, true);

    const checks = [];
    for (const width of [390, 360, 412]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: true });
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      const box = JSON.parse(await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const past = [...document.body.querySelectorAll('*')].filter(el => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && (rect.right > window.innerWidth + 1 || rect.left < -1);
        }).map(el => ({ tag: el.tagName, className: String(el.className).slice(0, 40), right: Math.round(el.getBoundingClientRect().right), left: Math.round(el.getBoundingClientRect().left) }));
        const targets = [...document.querySelectorAll('a, button')].map(el => {
          const rect = el.getBoundingClientRect();
          return { text: (el.textContent || '').trim().slice(0, 32), w: rect.width, h: rect.height };
        }).filter(item => item.text);
        const smallest = targets.reduce((min, item) => Math.min(min, item.w, item.h), Infinity);
        return JSON.stringify({
          width: ${width}, inner: window.innerWidth, scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth, past, smallest, targets,
        });
      })()`));
      checks.push(box);
      assert.equal(box.scroll <= box.inner + 1, true, width + ' document overflows ' + JSON.stringify(box));
      assert.equal(box.past.length, 0, width + ' paints past the edge ' + JSON.stringify(box.past));
      assert.equal(box.smallest >= 44, true, width + ' tap target ' + JSON.stringify(box.targets));
    }
    console.log('SHARE_MODAL_CHECK ' + JSON.stringify(checks.map(box => ({
      width: box.width, inner: box.inner, scroll: box.scroll, client: box.client, past: box.past.length, smallest: Math.round(box.smallest * 10) / 10,
    }))));

    await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent === 'Copy link').click()`);
    const copied = await until(`(() => {
      const status = document.querySelector('[role="status"]');
      return status && status.textContent === 'Copied' && window.__copied ? JSON.stringify({ text: status.textContent, live: status.getAttribute('aria-live'), value: window.__copied }) : '';
    })()`);
    const copy = JSON.parse(copied);
    assert.equal(copy.text, 'Copied');
    assert.equal(copy.live, 'polite');
    assert.equal(copy.value, permalink);

    const trapped = JSON.parse(await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const items = [...dialog.querySelectorAll('a[href], button:not([disabled])')];
      items[items.length - 1].focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      const wrapped = document.activeElement === items[0];
      items[0].focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
      return JSON.stringify({ wrapped, back: document.activeElement === items[items.length - 1], count: items.length });
    })()`));
    assert.equal(trapped.wrapped, true);
    assert.equal(trapped.back, true);
    assert.equal(trapped.count >= 4, true);

    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await until(`document.querySelector('[role="dialog"]') ? '' : 'closed'`);
    assert.equal(await evaluate(`document.activeElement === document.querySelector('[data-share-card]') ? 'trigger' : document.activeElement && document.activeElement.outerHTML`), 'trigger');
    assert.equal(await evaluate('location.pathname'), '/check');

    await evaluate(`document.querySelector('[data-share-card]').click()`);
    await until(`document.querySelector('[role="dialog"]') ? 'open' : ''`);
    await evaluate(`document.querySelector('[role="dialog"]').parentElement.click()`);
    await until(`document.querySelector('[role="dialog"]') ? '' : 'closed'`);
    assert.equal(await evaluate(`document.activeElement === document.querySelector('[data-share-card]') ? 'trigger' : ''`), 'trigger');

    await call('Page.navigate', { url: origin + '/check-share' });
    await until(`document.querySelector('[data-share-card]') ? 'ready' : ''`);
    await evaluate(`document.querySelector('[data-share-card]').click()`);
    await until(`[...document.querySelectorAll('[role="dialog"] button')].some(button => button.textContent === 'Share') ? 'share' : ''`);
    await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent === 'Share').click()`);
    const shared = JSON.parse(await until(`window.__shared ? JSON.stringify(window.__shared) : ''`));
    assert.deepEqual(shared.keys.sort(), ['title', 'url']);
    assert.equal(shared.url, permalink);
    assert.equal(shared.title, name);
  } finally {
    await stop();
  }
});
