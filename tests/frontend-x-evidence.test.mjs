import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { encode58 } from '../lib/proof/core.mjs';
import { buildXEvidence } from '../lib/proof/x-evidence.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const compile = (filename, source) => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)).toString('base64');
const claimModule = compile('cited-claim.tsx', (await readFile(new URL('../components/cited-claim.tsx', import.meta.url), 'utf8'))
  .replace("from '@/lib/proof/cited-claim.mjs'", 'from ' + JSON.stringify(new URL('../lib/proof/cited-claim.mjs', import.meta.url).href)));
const source = (await readFile(new URL('../components/x-evidence-table.tsx', import.meta.url), 'utf8'))
  .replaceAll("from '@/lib/proof/x-evidence'", 'from ' + JSON.stringify(new URL('../lib/proof/x-evidence.ts', import.meta.url).href))
  .replace("from '@/lib/proof/cited-claim.mjs'", 'from ' + JSON.stringify(new URL('../lib/proof/cited-claim.mjs', import.meta.url).href))
  .replace("from './cited-claim'", 'from ' + JSON.stringify(claimModule))
  .replace("import styles from './x-evidence-table.module.css';", 'const styles = new Proxy({}, {get:(_, key) => String(key)});');
const { default: XEvidenceTable } = await import(compile('x-evidence-table.tsx', source));

const mint = 'hGenTvzmwK6VxwCsNXabhmrdiByCpENiyyxFyNYpump';
const other = 'R9Gr9oUoJYPSoudnAgWDQX1HY3Cbv3LQujToNE6pump';
const signature = encode58(new Uint8Array(64).fill(9));
const createdAt = '2026-11-30T20:00:00.000Z';
const post = (id, fields) => ({ id, url: 'https://x.com/analyst/status/' + id, createdAt, handle: 'analyst', tradeClaim: null, ...fields });
const search = posts => ({ posts, status: 'available', capped: false, exactCoverage: 'complete', tickerCoverage: 'complete',
  from: '2026-11-23T20:00:00.000Z', to: createdAt, tickerFrom: '2026-11-23T20:00:00.000Z', tickerTo: createdAt });

test('the evidence table separates cashtag rows, flags collisions, and leaves unrelated signatures unverified', () => {
  const table = buildXEvidence({ mint, cashtag: '$ABR', collisions: [other], search: search([
    post('1900000000000000001', { excerpt: 'launch ' + mint, match: 'address' }),
    post('1900000000000000004', { excerpt: mint + ' https://solscan.io/tx/' + signature, match: 'address', cashtagMatch: true, createdAt: '2026-11-30T19:00:00.000Z' }),
    post('1900000000000000003', { excerpt: '$ABR dividend', match: 'cashtag', cashtagMatch: true }),
  ]) });
  const html = renderToStaticMarkup(createElement(XEvidenceTable, {
    table,
    summary: { status: 'available', summary: 'Bounded sample cites the exact post.', citations: [table.exactRows[0].url], model: 'grok-test', at: createdAt },
  }));
  assert.match(html, /Exact mint matches/);
  assert.match(html, /Cashtag only/);
  assert.match(html, /cashtag collision — may refer to a different token/);
  assert.match(html, /unverified · no on-chain link/);
  assert.match(html, new RegExp('solscan.io/tx/' + signature));
  assert.match(html, /Posts retrieved: 3/);
  assert.match(html, /2026-11-23 20:00:00 UTC/);
  assert.ok(html.includes(other));
  assert.ok(html.includes('https://x.com/analyst/status/1900000000000000001'));
  assert.match(html, /@analyst/);
  assert.match(html, /Cited post/);
  const rows = html.split('<tr>').slice(2);
  assert.match(rows[0], /unverified · no on-chain link/);
  assert.doesNotMatch(rows[0], /solscan\.io\/tx\//);
  assert.match(rows[1], /solscan\.io\/tx\//);
  const failed = renderToStaticMarkup(createElement(XEvidenceTable, { table, summary: { status: 'unavailable', error: 'Grok summary unavailable.' } }));
  assert.match(failed, /Open post/);
  assert.match(failed, /Grok summary unavailable/);
  assert.match(failed, /The table is unchanged/);
  const asserted = renderToStaticMarkup(createElement(XEvidenceTable, {
    table, summary: { status: 'available', summary: 'The wallet bought the token. ' + table.exactRows[0].url, citations: [table.exactRows[0].url], model: 'grok-test', at: createdAt },
  }));
  assert.doesNotMatch(asserted, /bought/);
  assert.match(asserted, /Unverified/);
  assert.match(asserted, /data-claim-status="observed"/);
});

test('unconfigured and empty searches render without invented posts', () => {
  const offline = buildXEvidence({ mint, cashtag: '$ABR', collisions: undefined, search: { posts: [], status: 'unconfigured', capped: false, tickerCoverage: 'skipped' } });
  const html = renderToStaticMarkup(createElement(XEvidenceTable, { table: offline, summary: { status: 'unconfigured' } }));
  assert.match(html, /X API is not connected/);
  assert.match(html, /Grok is not connected/);
  assert.doesNotMatch(html, /Open post|solscan\.io/);
  const empty = buildXEvidence({ mint, cashtag: '$ABR', collisions: [], search: { posts: [], status: 'available', capped: false, exactCoverage: 'complete', tickerCoverage: 'complete',
    from: '2026-11-23T20:00:00.000Z', to: createdAt, tickerFrom: '2026-11-23T20:00:00.000Z', tickerTo: createdAt } });
  const none = renderToStaticMarkup(createElement(XEvidenceTable, { table: empty }));
  assert.match(none, /No posts in this bounded sample/);
  assert.match(none, /Posts retrieved: 0/);
});
