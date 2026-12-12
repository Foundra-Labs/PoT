import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode58, encode58, inspectTransaction, PUMP_PROGRAM } from '../lib/proof/core.mjs';
import { matchesScanInvoice } from '../lib/proof/scan-payment.mjs';
import { paymentAccountKeys, resolvedAccountKeys } from '../lib/proof/transaction-accounts.mjs';
import { readActivity } from '../lib/proof/terminal.mjs';

const order = { wallet: 'wallet', treasury: 'treasury', reference: 'reference', lamports: 15_000_000 };
const memo = { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'POT-ORDER:reference' };
const transfer = { programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: 'wallet', destination: 'treasury', lamports: 15_000_000 } } };
const balances = { preBalances: [100_000_000, 0, 0], postBalances: [84_995_000, 15_000_000, 0] };
function payment({ version = 'legacy', accountKeys, loadedAddresses, addressTableLookups, meta = balances } = {}) {
  return { version, meta: { err: null, ...meta, ...(loadedAddresses ? { loadedAddresses } : {}) }, transaction: { signatures: ['sig'], message: {
    accountKeys: accountKeys || [
      { pubkey: 'wallet', signer: true, writable: true, source: 'transaction' },
      { pubkey: 'treasury', signer: false, writable: true, source: 'transaction' },
      { pubkey: 'reference', signer: false, writable: false, source: 'transaction' },
    ],
    ...(addressTableLookups ? { addressTableLookups } : {}),
    instructions: [memo, transfer],
  } } };
}
const lookup = [{ accountKey: 'table', writableIndexes: [0], readonlyIndexes: [0] }];
const loaded = { writable: ['treasury'], readonly: ['reference'] };
const staticPayer = [{ pubkey: 'wallet', signer: true, writable: true, source: 'transaction' }];

test('legacy and versioned payment receipts credit only an exact aligned match', () => {
  assert.equal(matchesScanInvoice(payment(), 'sig', order), true);
  assert.equal(matchesScanInvoice(payment({ version: 0, accountKeys: staticPayer, loadedAddresses: loaded, addressTableLookups: lookup }), 'sig', order), true);
  const embedded = [
    staticPayer[0],
    { pubkey: 'treasury', signer: false, writable: true, source: 'lookupTable' },
    { pubkey: 'reference', signer: false, writable: false, source: 'lookupTable' },
  ];
  assert.equal(matchesScanInvoice(payment({ version: 1, accountKeys: embedded, loadedAddresses: loaded, addressTableLookups: lookup }), 'sig', order), true);
  assert.equal(paymentAccountKeys(payment({ version: 1, accountKeys: embedded, loadedAddresses: loaded })).length, 3);
  const swapped = { writable: ['reference'], readonly: ['treasury'] };
  assert.equal(matchesScanInvoice(payment({ version: 0, accountKeys: staticPayer, loadedAddresses: swapped, addressTableLookups: lookup,
    meta: { preBalances: [100_000_000, 0, 0], postBalances: [84_995_000, 0, 15_000_000] } }), 'sig', order), false);
  const disagreed = structuredClone(loaded); disagreed.writable = ['other-treasury'];
  assert.equal(matchesScanInvoice(payment({ version: 0, accountKeys: embedded, loadedAddresses: disagreed, addressTableLookups: lookup }), 'sig', order), false);
  assert.equal(matchesScanInvoice(payment({ version: 2 }), 'sig', order), false);
  assert.equal(matchesScanInvoice(payment({ loadedAddresses: { writable: 'treasury', readonly: [] } }), 'sig', order), false);
  const short = payment({ version: 0, accountKeys: staticPayer, loadedAddresses: loaded, addressTableLookups: lookup });
  short.meta.postBalances = [84_995_000];
  assert.equal(matchesScanInvoice(short, 'sig', order), false);
  const wrongPayer = payment({ version: 0, accountKeys: [{ pubkey: 'other', signer: true, source: 'transaction' }], loadedAddresses: loaded, addressTableLookups: lookup });
  wrongPayer.transaction.message.instructions[1].parsed.info.source = 'other';
  assert.equal(matchesScanInvoice(wrongPayer, 'sig', order), false);
});

const buyer = 'buyer';
const mint = 'loaded-mint';
const pads = ['pad-a', 'pad-b', 'pad-c', 'pad-d'];
const buyData = encode58(Uint8Array.from([102, 6, 61, 18, 1, 218, 235, 234]));
function buy({ version, loadedMint = false }) {
  const staticKeys = [
    { pubkey: buyer, signer: true, writable: true, source: 'transaction' },
    { pubkey: 'other', signer: false, writable: true, source: 'transaction' },
  ];
  const tail = [{ pubkey: mint, signer: false, writable: true, source: 'transaction' }, ...pads.map(pubkey => ({ pubkey, signer: false, writable: false, source: 'transaction' }))];
  const accountKeys = loadedMint ? staticKeys : [...staticKeys, ...tail];
  const pre = [5e9, 1, 1, 1, 1, 1, 1];
  const post = [5e9 - 1e9 - 5000, 1, 1, 1, 1, 1, 1];
  return { version, blockTime: 1700000000, slot: 10, transaction: { signatures: ['buy-sig'], message: {
    accountKeys, instructions: [{ programId: PUMP_PROGRAM, accounts: [0, 1, 2, 3, 4, 5, 0], data: buyData }],
    ...(loadedMint ? { addressTableLookups: lookup } : {}),
  } }, meta: { err: null, fee: 5000, preBalances: pre, postBalances: post,
    ...(loadedMint ? { loadedAddresses: { writable: [mint], readonly: pads } } : {}),
    preTokenBalances: [{ accountIndex: 2, owner: buyer, mint, uiTokenAmount: { amount: '0', decimals: 0 } }],
    postTokenBalances: [{ accountIndex: 2, owner: buyer, mint, uiTokenAmount: { amount: '100', decimals: 0 } }],
  } };
}
function observed(version, loadedMint) {
  const tx = buy({ version, loadedMint });
  const decoded = inspectTransaction(tx, 'buy-sig', mint);
  assert.equal(decoded?.trades?.[0]?.mint, mint);
  assert.equal(decoded?.trades?.[0]?.wallet, buyer);
  assert.notEqual(decoded.trades[0].mint, 'other');
  const { events } = readActivity([{ signature: 'buy-sig', tx }], { wallet: buyer, mint });
  assert.equal(events[0]?.side, 'buy');
  assert.equal(events[0]?.mint, mint);
  assert.equal(events[0]?.status, 'observed');
}

function createData() {
  const out = [214, 144, 76, 236, 95, 139, 49, 180];
  for (const text of ['Example', 'EX', 'https://example.com/metadata.json']) {
    const bytes = new TextEncoder().encode(text);
    out.push(bytes.length, 0, 0, 0, ...bytes);
  }
  out.push(...decode58('11111111111111111111111111111111'), 0, 0, 0, 0);
  return encode58(out);
}
test('legacy, v0 lookup-table and v1 launch buys resolve loaded accounts and are not reassigned', () => {
  observed('legacy', false);
  observed(0, true);
  observed(1, true);
  const legacyLaunch = buy({ version: 'legacy', loadedMint: false });
  legacyLaunch.transaction.message.instructions = [{ programId: PUMP_PROGRAM, accounts: [mint], data: createData() }];
  assert.equal(inspectTransaction(legacyLaunch, 'buy-sig', mint).launch.mint, mint);
  const versionedLaunch = buy({ version: 0, loadedMint: true });
  versionedLaunch.transaction.message.instructions = [{ programId: PUMP_PROGRAM, accounts: [2], data: createData() }];
  const launched = inspectTransaction(versionedLaunch, 'buy-sig', mint);
  assert.equal(launched.launch.mint, mint);
  assert.equal(launched.payer, buyer);
  assert.notEqual(launched.launch.mint, launched.payer);
  const keys = resolvedAccountKeys(buy({ version: 0, loadedMint: true }));
  assert.equal(keys[2].pubkey, mint);
  assert.equal(keys[2].source, 'lookupTable');
  assert.equal(keys[6].pubkey, 'pad-d');
  const conflict = buy({ version: 0, loadedMint: false });
  conflict.transaction.message.accountKeys[2] = { ...conflict.transaction.message.accountKeys[2], source: 'lookupTable' };
  assert.equal(resolvedAccountKeys(conflict), null);
  assert.equal(inspectTransaction(conflict, 'buy-sig', mint), null);
  assert.deepEqual(readActivity([{ signature: 'buy-sig', tx: conflict }], { wallet: buyer, mint }).events, []);
  const missing = buy({ version: 0, loadedMint: true });
  delete missing.meta.loadedAddresses;
  missing.transaction.message.accountKeys = missing.transaction.message.accountKeys.slice(0, 2);
  assert.equal(resolvedAccountKeys(missing), null);
});

test('every transaction-body read requests version 1', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = [];
  const walk = directory => {
    for (const name of readdirSync(directory)) {
      if (name.startsWith('.') || ['node_modules', 'dist', 'tests'].includes(name)) continue;
      const path = join(directory, name);
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else if (info.isFile() && /\.(?:mjs|js|ts|tsx)$/.test(name)) files.push(path);
    }
  };
  walk(root);
  const call = /['"](getTransaction|getParsedTransaction|getTransactionsForAddress|getBlock)['"]\s*,\s*\[([\s\S]*?)\]/g;
  const misses = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (/maxSupportedTransactionVersion:\s*0\b/.test(text)) misses.push(file + ' still requests version 0');
    for (const match of text.matchAll(call)) {
      const config = match[2].split(',').slice(1).join(',');
      const names = [config.trim().match(/^([A-Za-z_$][\w$]*)\s*$/)?.[1], ...[...config.matchAll(/\.\.\.([A-Za-z_$][\w$]*)/g)].map(item => item[1])].filter(Boolean);
      const supported = /maxSupportedTransactionVersion:\s*1\b/.test(config) || names.some(name =>
        new RegExp('(?:const|let|var)\\s+' + name + '\\s*=\\s*\\{[\\s\\S]*?maxSupportedTransactionVersion:\\s*1\\b').test(text));
      if (!supported) misses.push(file + ' ' + match[1]);
    }
  }
  assert.deepEqual(misses, []);
});
