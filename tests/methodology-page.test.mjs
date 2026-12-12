import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

const require = createRequire(import.meta.url), ts = require('typescript');
const source = (await readFile(new URL('../app/methodology/page.tsx', import.meta.url), 'utf8'))
  .replace("import AnalyticsScreen from '../../components/analytics-screen';", "const AnalyticsScreen=()=>null;")
  .replace("import PublicProofShell from '@/components/public-proof-shell';", "const PublicProofShell=({children})=>children;")
  .replace("import styles from './methodology.module.css';", "const styles=new Proxy({}, {get:(_,key)=>key});");
const js = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/from "react\/jsx-runtime"/g, `from "${pathToFileURL(require.resolve('react/jsx-runtime')).href}"`);
const { default: Page } = await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const html = renderToStaticMarkup(createElement(Page));

test('methodology renders a navigable read-only reference with canonical evidence links', () => {
  assert.match(html, /<h1>Sources &amp; methodology<\/h1>/);
  for (const section of ['sources','ranking','receipts','credits']) {
    assert.match(html,new RegExp(`href="#${section}"`));
    assert.match(html,new RegExp(`<section id="${section}"`));
  }
  const providers = new Set([...html.matchAll(/href="(https:\/\/[^"]+)"/g)].map(([,url])=>new URL(url).hostname));
  assert.deepEqual(providers,new Set(['www.coingecko.com','docs.coingecko.com','docs.dexscreener.com','pumpdata.fun','api.rugcheck.xyz','solana.com','docs.jito.wtf']));
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/en\/api"[^>]*>CoinGecko API/);
  assert.ok(html.includes('It does not decide the on-chain verdict.'));
  assert.doesNotMatch(html, /<form|<input|javascript:|https?:\/\/[^"]*\?(?:mint|wallet|token)=/);
});

test('methodology distinguishes inference and limits from exact, sourced observations', () => {
  for (const copy of ['Solana mint address', 'unavailable measurement is not zero', 'not proof of wash trading',
    'finalized Solana transaction at the same slot', 'does not rule out a bundle', 'person or location behind a deployer wallet',
    'Your first 3 health checks each day are on us. The Scanner is part of Pro.']) {
    assert.ok(html.includes(copy),copy);
  }
});

test('footer links the provider without opening user data or granting window access', async () => {
  const shell = await readFile(new URL('../components/public-proof-shell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /href="https:\/\/www\.coingecko\.com\/en\/api" target="_blank" rel="noopener noreferrer">Data by CoinGecko API<\/a>/);
});
