import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const starter = 'Your first 3 health checks each day are on us. The Scanner is part of Pro.';
const proLine = 'Pro covers your health checks.';

function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/from (['"])(react(?:\/jsx-runtime)?)\1/g, (_, quote, name) => `from ${quote}${pathToFileURL(require.resolve(name)).href}${quote}`)
    .replace(/from (['"])@\/lib\/proof\/([^'"]+)\1/g, (_, quote, name) => `from ${quote}${new URL('../lib/proof/' + name, import.meta.url).href}${quote}`)
    .replace(/from (['"])@solana\/web3\.js\1/g, (_, quote) => `from ${quote}${pathToFileURL(require.resolve('@solana/web3.js')).href}${quote}`);
}

async function walletView() {
  const pot = compile(readFileSync(new URL('../components/ui/pot.tsx', import.meta.url), 'utf8'));
  const potUrl = 'data:text/javascript;base64,' + Buffer.from(pot).toString('base64');
  const picker = 'export function openWalletPicker() {}';
  const pickerUrl = 'data:text/javascript;base64,' + Buffer.from(picker).toString('base64');
  const wallet = compile(readFileSync(new URL('../components/wallet-health.tsx', import.meta.url), 'utf8'))
    .replace(/from (['"])\.\/ui\/pot\1/g, (_, quote) => `from ${quote}${potUrl}${quote}`)
    .replace(/from (['"])\.\/wallet-picker\1/g, (_, quote) => `from ${quote}${pickerUrl}${quote}`)
    .replace(/from (['"])\.\/share-card-modal\1/g, (_, quote) => `from ${quote}${new URL('./share-card-link-stub.mjs', import.meta.url).href}${quote}`)
    .replace(/import look from ['"][^'"]+\.module\.css['"];\s*import styles from ['"][^'"]+\.module\.css['"];/, 'const styles = new Proxy({}, { get: (_, key) => String(key) }); const look = styles;');
  return import('data:text/javascript;base64,' + Buffer.from(wallet).toString('base64'));
}

test('an active Pro pass replaces the Starter 3-check line on the wallet page', async () => {
  const { default: Wallet } = await walletView();
  const proWallet = renderToStaticMarkup(createElement(Wallet, { pro: true }));
  const openWallet = renderToStaticMarkup(createElement(Wallet, {}));
  assert.match(proWallet, new RegExp(proLine));
  assert.equal(proWallet.includes(starter), false);
  assert.equal(proWallet.includes('pot-pips'), false);
  assert.match(openWallet, new RegExp(starter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const page = readFileSync(new URL('../app/wallet/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /pro=\{viewer\?\.pro === true\}/);
});
