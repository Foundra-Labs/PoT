import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { verdictCardElement } from '../lib/proof/verdict-og.mjs';
import { renderWalletPreviewCard, renderWalletShareCard, walletShareLines } from '../lib/proof/wallet-health.mjs';
import { validWalletHealthQuery, walletPageHref } from '../lib/proof/wallet-health-query.mjs';

const require = createRequire(import.meta.url);
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const wallet = 'So11111111111111111111111111111111111111112';
const checkedAt = '2026-12-13T03:19:00.000Z';
const logo = 'data:image/png;base64,iVBORw0KGgo=';

function compile(source) {
  const ts = require('typescript');
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?|react-dom)\1/g, (_, quote, specifier) => `from ${quote}${pathToFileURL(require.resolve(specifier)).href}${quote}`);
}

const modal = await import('data:text/javascript;base64,' + Buffer.from(compile(
  readFileSync(new URL('../components/share-card-modal.tsx', import.meta.url), 'utf8')
    .replace(/import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) });'),
)).toString('base64'));

function markup(element) {
  return renderToStaticMarkup(element);
}

test('token and wallet share receipt permalinks copy the canonical page', () => {
  const { canonicalCardPermalink, shareImagePath, ShareCardModal, ShareCardLink } = modal;
  assert.equal(canonicalCardPermalink(mint), 'https://proofoftouch.com/receipt/' + mint);
  const walletPath = walletPageHref(wallet);
  assert.equal(walletPath, '/wallet?address=' + wallet);
  assert.equal(canonicalCardPermalink(wallet, undefined, walletPath), 'https://proofoftouch.com' + walletPath);
  const card = '/api/wallet-health?id=' + 'ab'.repeat(16);
  assert.equal(shareImagePath(wallet, undefined, card), card);
  assert.equal(shareImagePath(mint), '/api/share-card?mint=' + mint);

  const token = markup(createElement(ShareCardModal, {
    mint, tokenName: 'Fixture', label: 'Watch', onClose() {},
    credits: [{ label: 'Data by CoinGecko API', href: 'https://www.coingecko.com/en/api' }],
  }));
  assert.match(token, /Copy link/);
  assert.match(token, /Download PNG/);
  assert.match(token, /role="status"/);
  assert.match(token, /Data by CoinGecko API/);
  assert.match(token, new RegExp('href="https://x.com/intent/tweet\\?url=' + encodeURIComponent('https://proofoftouch.com/receipt/' + mint)));
  assert.doesNotMatch(token, /Copy image/);

  const walletHtml = markup(createElement(ShareCardLink, {
    mint: wallet, tokenName: 'Wallet health', label: 'Watch', permalinkPath: walletPath, imagePath: card,
  }));
  assert.match(walletHtml, />Share receipt</);
  assert.match(walletHtml, new RegExp('href="' + walletPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"'));
  const visible = (walletHtml + token).replace(/https?:\/\/[^"'\s]+/g, '');
  assert.doesNotMatch(visible, /\bfree\b|unknown|N\/A|—|staging|localhost|foundra\.workers/i);
});

test('the token receipt card shows the verdict, a receipt, the unread gap, the time, and the site', () => {
  const html = markup(verdictCardElement({
    mint,
    mintShort: mint.slice(0, 4) + '…' + mint.slice(-4),
    name: 'Fixture',
    label: 'Watch',
    tone: 'watch',
    sentence: 'One check still needs a read.',
    checkedAt: '03:19 UTC',
    observedAt: checkedAt,
    reasons: [{ title: 'Mint authority is clear', label: 'Clean', tone: 'safe' }],
    counts: { red: 0, amber: 1, green: 2, grey: 1 },
    credits: [{ label: 'Data by CoinGecko API' }],
  }, logo));
  assert.match(html, /Watch/);
  assert.match(html, /Mint authority is clear/);
  assert.match(html, /Not checked/);
  assert.match(html, /03:19 UTC/);
  assert.match(html, /proofoftouch\.com/);
  assert.match(html, /Data by CoinGecko API/);
  assert.doesNotMatch(html, /\bfree\b|unknown|N\/A|—/);
});

test('the wallet png lines name the verdict counts, the unread gap, the UTC time, and the site', () => {
  const lines = walletShareLines({ green: 2, amber: 1, red: 0, grey: 3, checkedAt, address: wallet });
  const text = lines.join(' ');
  assert.match(text, /0 AT RISK/);
  assert.match(text, /1 CAUTION/);
  assert.match(text, /2 CLEAR/);
  assert.match(text, /3 NOT CHECKED/);
  assert.match(text, /2026-12-13 03:19 UTC/);
  assert.match(text, /PROOF OF TOUCH\.COM/);
  assert.equal(text.includes(wallet), false);
  assert.equal(text.includes(wallet.slice(0, 4).toUpperCase()), false);
  const png = renderWalletShareCard({ green: 2, amber: 1, red: 0, grey: 3, checkedAt, address: wallet });
  assert.equal(png[0], 137);
  assert.ok(png.byteLength > 32);
  assert.equal(Buffer.from(png).includes(Buffer.from(wallet)), false);
  assert.doesNotMatch(text, /\bfree\b|unknown|N\/A|—/);
});

test('token and wallet pages emit X and Telegram preview tags from the public origin', () => {
  const receipt = readFileSync(new URL('../app/receipt/[mint]/page.tsx', import.meta.url), 'utf8');
  const alpha = readFileSync(new URL('../app/public-alpha/page.tsx', import.meta.url), 'utf8');
  const walletPage = readFileSync(new URL('../app/wallet/page.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../components/token-first-look.tsx', import.meta.url), 'utf8');
  const walletView = readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8');
  for (const source of [receipt, alpha, walletPage]) {
    assert.match(source, /openGraph:/);
    assert.match(source, /description/);
    assert.match(source, /url:/);
    assert.match(source, /images:/);
    assert.match(source, /twitter:\s*\{[^}]*card:\s*'summary_large_image'/);
    assert.match(source, /title/);
    assert.match(source, /images:/);
    assert.match(source, /shareOrigin/);
    assert.doesNotMatch(source, /workers\.dev|localhost|x-forwarded-host|in Fairbanks/);
  }
  assert.match(alpha, /description: base\.description/);
  assert.match(alpha, /\/receipt\/' \+ mint/);
  assert.match(walletPage, /\/wallet\?address=/);
  assert.match(walletPage, /walletPageAddress/);
  assert.match(walletPage, /preview=1/);
  assert.equal(validWalletHealthQuery(new URLSearchParams('address=' + wallet + '&preview=1')), true);
  assert.equal(validWalletHealthQuery(new URLSearchParams('address=' + wallet + '&preview=1&share=1')), false);
  const empty = renderWalletPreviewCard(null);
  assert.equal(empty[0], 137);
  assert.equal(Buffer.from(empty).includes(Buffer.from(wallet)), false);
  const stored = renderWalletPreviewCard({ counts: { red: 0, amber: 1, green: 2, grey: 3 }, checkedAt, delegates: [] });
  assert.equal(stored[0], 137);
  assert.equal(Buffer.from(stored).includes(Buffer.from(wallet)), false);
  assert.match(home, />Share receipt</);
  assert.match(walletView, />Share receipt</);
  assert.match(walletView, /walletPageHref\(address\)/);
  assert.match(walletView, /walletPageAddress\(/);
  assert.match(readFileSync(new URL('../components/share-card-modal.tsx', import.meta.url), 'utf8'), /ClipboardItem/);
  assert.match(readFileSync(new URL('../components/share-card-modal.tsx', import.meta.url), 'utf8'), /Copied/);
});
