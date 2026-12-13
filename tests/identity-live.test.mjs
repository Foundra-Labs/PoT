import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { encode58 } from '../lib/proof/core.mjs';

const runtime = 'data:text/javascript,' + encodeURIComponent(
  'export function getStore(){return {getState: async()=>null, putState: async()=>{}}}',
);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './runtime') return { url: runtime, shortCircuit: true };
  return next(specifier === './identity-reference' ? specifier + '.ts' : specifier, context);
} });
const { directory, kolDirectoryRefreshMs, lookupNames } = await import('../lib/proof/identity-live.ts');
hooks.deregister();

test('a cancelled directory read cannot poison another request or its completed cache', async t => {
  const rows = Array.from({ length: 12 }, (_, index) => {
    const bytes = new Uint8Array(32);
    bytes[31] = index + 2;
    return { wallet_address: encode58(bytes), name: 'Test trader ' + index, twitter: '@test_trader_' + index };
  });
  const frame = JSON.stringify([1, JSON.stringify({ initLeaderboard: rows })]);
  const html = '<script>self.__next_f.push(' + frame + ')</script>';
  let rejectFirst;
  let started;
  const firstFetch = new Promise(resolve => { started = resolve; });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return new Promise((resolve, reject) => { rejectFirst = reject; started(); });
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  });
  const first = directory();
  await firstFetch;
  const second = directory();
  let timer;
  try {
    const result = await Promise.race([second, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Directory read reused another request’s pending I/O.')), 1000);
    })]);
    assert.equal(result.status, 'available');
    assert.ok(result.records.some(row => row.name === 'Test trader 11'));
    assert.equal(calls, 2);
    rejectFirst(new DOMException('The request was cancelled.', 'AbortError'));
    assert.equal((await first).status, 'available');
    assert.equal((await lookupNames('@test_trader_11')).exact.length, 1);
  } finally {
    clearTimeout(timer);
    rejectFirst?.(new DOMException('Test complete.', 'AbortError'));
    await first;
  }
});

test('an explicit lookup expands to an exact public Pump profile and caches only completed values', async t => {
  const address = 'DuARUpsEzdVbVpSnbGipLJvWxaXUCPLDJDjNov6Rc6s6';
  const user = { username:'NewTrader',address,canonical_svm_wallet:address,x_username:'newtrader',is_pump_user:true };
  const frame=JSON.stringify([1,'1a9:'+JSON.stringify(['$','$Profile',null,{serverIdentifier:'NewTrader',serverUser:user}])+'\n']);
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{calls++;assert.equal(String(url),'https://pump.fun/profile/newtrader');return new Response('<script>self.__next_f.push('+frame+')</script>');});
  const result=await lookupNames('@NewTrader',{publicProfiles:true});
  assert.equal(result.publicProfileStatus,'available'); assert.equal(result.exact[0].address,address);
  assert.equal(result.exact[0].identityVerified,false);
  assert.equal((await lookupNames('@NewTrader',{publicProfiles:true})).exact[0].source,'Pump.fun');
  assert.equal(calls,1);
});

test('the KOL directory refreshes after 30 minutes so the home board can show', () => {
  assert.equal(kolDirectoryRefreshMs, 30 * 60 * 1000);
});

test('Harry has a linked source handle; Cobie remains a manually selected username candidate', async () => {
  const harry=await lookupNames('@harrypauldavies');
  assert.equal(harry.exact[0].address,'DuARUpsEzdVbVpSnbGipLJvWxaXUCPLDJDjNov6Rc6s6');
  const cobie=await lookupNames('cobie');
  assert.equal(cobie.exact[0].requiresConfirmation,true);
  assert.equal(cobie.exact[0].socialUrl,null);
  assert.equal((await lookupNames('@cobie')).exact.length,0);
});
