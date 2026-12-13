import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { browser } from './chrome-browser.mjs';
import { verdictReceiptMint } from '../lib/proof/mint-quick-check.mjs';
import { buildVerdictReceipt, checkSummary } from '../lib/proof/verdict-receipt.mjs';
import { safetyCells } from '../lib/proof/token-page.mjs';

const beat = '3yEaiiDXzAsvSkEpoksMH6UPMhoMym1bwDTfqyd4pump';
const href = 'https://solscan.io/account/' + beat;
const wallet = 'DNhLoako1koGKZLuuPD21m7nJHjJL4LsCqxLcZTtq8sKW';
const signature = '5'.repeat(87);

test('a client-side verdict links to the receipt the same way the first paint does', () => {
  assert.equal(verdictReceiptMint(beat, ''), beat);
  assert.equal(verdictReceiptMint('', beat), beat);
  assert.equal(verdictReceiptMint('not-a-mint', ''), '');
  const html = renderToStaticMarkup(createElement('p', { className: 'pot-credit' },
    createElement('a', { className: 'pot-link', href: '/receipt/' + verdictReceiptMint(beat, '') }, 'Verdict receipt')));
  assert.match(html, new RegExp('<a class="pot-link" href="/receipt/' + beat + '">Verdict receipt</a>'));
  const view = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  assert.match(view, /verdictReceiptMint\(checkedMint, initialMint, receiptCleared\)/);
  assert.match(view, /<a className="pot-link" href=\{'\/receipt\/' \+ receiptMint\}>Verdict receipt<\/a>/);
});

test('New search clears the first-paint receipt link until the next check', () => {
  assert.equal(verdictReceiptMint('', beat, false), beat);
  assert.equal(verdictReceiptMint('', beat, true), '');
  const next = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  assert.equal(verdictReceiptMint(next, beat, true), next);
  const html = renderToStaticMarkup(createElement('p', { className: 'pot-credit' },
    verdictReceiptMint('', beat, true) ? createElement('a', { href: '/receipt/' + beat }, 'Verdict receipt') : null));
  assert.equal(html.includes('/receipt/' + beat), false);
  const again = renderToStaticMarkup(createElement('a', { className: 'pot-link', href: '/receipt/' + verdictReceiptMint(next, beat, true) }, 'Verdict receipt'));
  assert.match(again, new RegExp('href="/receipt/' + next + '"'));
  const view = readFileSync(new URL('../components/mint-quick-check.tsx', import.meta.url), 'utf8');
  assert.match(view, /function reset\(\) \{[\s\S]*setReceiptCleared\(true\)/);
});

test('the receipt includes the early-block buyer concern the verdict shows', () => {
  const createdAt = new Date().toISOString();
  const buys = Array.from({ length: 15 }, (_, index) => ({ wallet: wallet, signature, slot: 100 + index }));
  const receipt = { createdAt, launch: { signature, slot: 100 }, earlyBundle: { creator: wallet, slots: 3, buys } };
  const facts = [
    { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 4 },
    { id: 'holder-top', title: 'Top 10 token accounts hold 22.16% of mint supply', alert: true, href, source: 'Solana token holders', slot: 4 },
  ];
  const lp = { status: 'withdrawable', href, reason: 'LP is held by wallet ' + wallet + '.', slot: 4 };
  const info = {
    kind: 'info', symbol: 'BEAT', endpoint: '/onchain/networks/solana/tokens/' + beat + '/info',
    holders: { count: 4507, lastUpdated: createdAt, top10: null }, attribution: 'Data by CoinGecko API',
  };
  const model = buildVerdictReceipt({ mint: beat, facts, lp, info, receipt, checkedAt: createdAt });
  const title = '15 wallets other than the creation fee payer bought in the creation slot or the next 3 slots';
  const early = model.checks.find(row => row.title === title);
  assert.ok(early, model.checks.map(row => row.title).join(' | '));
  assert.equal(early.label, 'Concern');
  assert.equal(model.checks.filter(row => row.label === 'Concern').length, 2);
  assert.equal(model.breadth, checkSummary(model.checks));
  assert.match(model.breadth, /2 concerns/);
  const page = safetyCells({
    facts, checked: true, lp, recent: true, holderCount: 4507,
    launch: { recent: true, createdAt, title, href: 'https://solscan.io/tx/' + signature, alert: true },
  });
  const pageEarly = page.find(cell => cell.id === 'early');
  assert.equal(pageEarly.value, title);
  assert.equal(pageEarly.alert, true);
});

test('a 390px receipt wraps addresses and evidence instead of clipping them', async () => {
  const createdAt = new Date().toISOString();
  const buys = Array.from({ length: 15 }, (_, index) => ({ wallet, signature, slot: 100 + index }));
  const model = buildVerdictReceipt({
    mint: beat,
    checkedAt: createdAt,
    facts: [
      { title: 'No mint or freeze authority is set', alert: false, href, source: 'Solana mint account', slot: 480559541 },
      { id: 'holder-top', title: 'Top 10 token accounts hold 22.16% of mint supply', alert: true, href: 'https://solscan.io/token/' + beat + '#holders', source: 'Solana token holders', slot: 480559356 },
    ],
    lp: { status: 'withdrawable', href, reason: 'LP is held by wallet ' + wallet + '.', slot: 480559541 },
    info: {
      kind: 'info', symbol: 'BEAT', endpoint: '/onchain/networks/solana/tokens/' + beat + '/info',
      holders: { count: 4507, lastUpdated: createdAt }, attribution: 'Data by CoinGecko API',
    },
    receipt: { createdAt, launch: { signature, slot: 100 }, earlyBundle: { creator: wallet, slots: 3, buys } },
  });
  const reasons = model.checks.map(row => '<li class="pot-reason"><span class="pot-reason__ico"></span><div><p>' + row.title + '</p><small><span class="pot-pill">' + row.label + '</span>'
    + (row.href ? '<a class="pot-link" href="' + row.href + '">Receipt</a>' : '')
    + '<span>' + [row.source, row.asOf ? 'as of ' + row.asOf : ''].filter(Boolean).join(' · ') + '</span></small></div></li>').join('');
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Receipt</title><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/evidence.css"></head><body><div class="pot-app"><main class="pot-container"><div class="pot-page"><article class="pot-card pot-card--raised pot-hero" data-tone="risk"><p class="pot-hero__sentence">'
    + model.breadth + '</p><p class="pot-hero__sentence">LP is held by wallet ' + wallet + '.</p><ul class="pot-reasons">' + reasons + '</ul><p class="pot-credit">Data by CoinGecko API · https://solscan.io/account/' + wallet + '</p></article></div></main></div></body></html>';
  const root = new URL('../', import.meta.url);
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
    const file = url.pathname === '/tokens.css' ? 'app/tokens.css' : url.pathname === '/evidence.css' ? 'app/evidence.css' : '';
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/css' });
    res.end(readFileSync(new URL(file, root)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const chrome = await browser();
  try {
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => chrome.send(method, params, sessionId);
    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: origin + '/' });
    let ready = false;
    for (let i = 0; i < 50; i += 1) {
      const result = await call('Runtime.evaluate', {
        expression: `(() => {
          const sheets = [...document.styleSheets];
          const loaded = document.readyState === 'complete' && sheets.length >= 2 && sheets.every(sheet => { try { return sheet.cssRules.length > 0; } catch { return false; } });
          const reason = document.querySelector('.pot-reason p');
          const credit = document.querySelector('.pot-credit');
          const app = document.querySelector('.pot-app');
          const wrap = reason && getComputedStyle(reason).overflowWrap === 'anywhere';
          const creditWrap = credit && getComputedStyle(credit).overflowWrap === 'anywhere' && getComputedStyle(credit).display === 'block';
          const clip = app && getComputedStyle(app).overflowX === 'clip';
          const box = getComputedStyle(document.body).boxSizing === 'border-box';
          return loaded && wrap && creditWrap && clip && box;
        })()`,
        returnByValue: true,
      });
      if (result.result?.value === true) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    const measured = await call('Runtime.evaluate', {
      expression: `(() => {
        const width = document.documentElement.clientWidth;
        const nodes = [...document.body.querySelectorAll('*')];
        const offenders = nodes.filter(el => el.getBoundingClientRect().right > width + 1).slice(0, 6).map(el => (el.className || el.tagName) + ' ' + Math.round(el.getBoundingClientRect().right));
        const overflow = nodes.filter(el => el.scrollWidth > el.clientWidth + 1).slice(0, 6).map(el => (el.className || el.tagName) + ' ' + el.scrollWidth);
        return { width, inner: window.innerWidth, scroll: document.documentElement.scrollWidth, offenders, overflow };
      })()`,
      returnByValue: true,
    });
    const box = measured.result.value;
    assert.equal(box.inner, 390, JSON.stringify(box));
    assert.equal(box.scroll <= 390, true, JSON.stringify(box));
    assert.deepEqual(box.offenders, []);
    assert.deepEqual(box.overflow, []);
  } finally {
    await chrome.stop();
    server.close();
  }
});
