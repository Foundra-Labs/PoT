import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import { designTone, toneCounts } from '../lib/proof/readout.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

test('a pill always renders an icon and a word', async () => {
  const source = readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`);
  const view = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  for (const [tone, label] of [['safe', 'Clean'], ['watch', 'Watch'], ['risk', 'Concern'], ['idle', 'Not checked'], ['idle', 'Info']]) {
    const html = renderToStaticMarkup(createElement(view.Pill, { tone, label }));
    assert.match(html, /<svg/);
    assert.match(html, new RegExp('>' + label + '<'));
    assert.match(html, new RegExp('data-tone="' + tone + '"'));
    assert.equal(html.includes('unknown'), false);
  }
  assert.throws(() => renderToStaticMarkup(createElement(view.Pill, { tone: 'safe', label: '' })));
  assert.throws(() => renderToStaticMarkup(createElement(view.Pill, { tone: 'safe', label: '  ' })));
  const bar = renderToStaticMarkup(createElement(view.RiskBar, { counts: { risk: 2, watch: 1, safe: 3, idle: 1 } }));
  assert.match(bar, /aria-label="2 Concern, 1 Watch, 3 Clean, 1 Not checked"/);
  assert.equal(designTone({ value: '80%', alert: false }).includes?.('risk') || designTone({ id: 'top10', value: '80%' }), 'idle');
  assert.equal(toneCounts([{ id: 'mint', value: 'Present', alert: true }, { id: 'mint', value: 'Revoked' }]).red, 1);
});
