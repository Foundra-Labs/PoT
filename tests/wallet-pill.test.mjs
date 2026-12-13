import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const address = 'AbCd' + '1'.repeat(36) + 'wXyZ';

test('a connected wallet is a one-line pill with a menu and no disclosure arrow', async () => {
  const css = readFileSync(new URL('../app/evidence.css', import.meta.url), 'utf8');
  assert.match(css, /\.pot-wallet \.wallet-pill>summary\{[^}]*height:36px/);
  assert.match(css, /::-webkit-details-marker/);
  assert.match(css, /::marker\{display:none;content:none\}/);
  const stub = 'export const Wallet = () => null; export const ChevronDown = () => null;';
  const compiled = ts.transpileModule(readFileSync(new URL('../components/wallet-pill.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])lucide-react\1/, `from "data:text/javascript;base64,${Buffer.from(stub).toString('base64')}"`);
  const view = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  const html = renderToStaticMarkup(createElement(view.ConnectedWalletPill, {
    address,
    icon: 'data:image/png;base64,aaaa',
  }));
  assert.match(html, /class="wallet-pill"/);
  assert.match(html, /class="research-account pot-wallet-summary wallet-slot"/);
  assert.match(html, /AbCd\.\.\.wXyZ/);
  assert.match(html, /data:image\/png;base64,aaaa/);
  assert.match(html, />Wallet health</);
  assert.match(html, />Copy address</);
  assert.match(html, />Disconnect</);
  assert.equal(html.includes('▶') || html.includes('►'), false);
  assert.equal((html.match(/<summary/g) || []).length, 1);
  const shell = readFileSync(new URL('../components/public-proof-shell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /<a href="https:\/\/www\.coingecko\.com\/en\/api" target="_blank" rel="noopener noreferrer">Data by CoinGecko API<\/a> · Chain facts: Solana RPC/);
  assert.equal(shell.includes('Coingecko'), false);
  assert.match(shell, /accountMenuHtml/);
  assert.equal(shell.includes('ToolbarWallet'), false);
  assert.equal(shell.includes('PUBLIC ALPHA'), false);
});
