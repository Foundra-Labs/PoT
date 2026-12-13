import test from 'node:test';
import assert from 'node:assert/strict';
import {sealSecret,openSecret,heliusEndpoint} from '../lib/proof/private-vault.mjs';
const key='a'.repeat(64),other='b'.repeat(64),api='test-key-1234567890-abcdef';
test('private RPC setting encrypts, authenticates and randomizes stored values',async()=>{const endpoint=heliusEndpoint(api);const a=await sealSecret(endpoint,key),b=await sealSecret(endpoint,key);assert.notEqual(a.ciphertext,b.ciphertext);assert.equal(JSON.stringify(a).includes(api),false);assert.equal(await openSecret(a,key),endpoint);await assert.rejects(()=>openSecret(a,other));await assert.rejects(()=>openSecret({...a,ciphertext:'AAAA'},key));});
test('RPC setup accepts only a Helius mainnet URL or a key, preventing arbitrary server requests',()=>{assert.equal(new URL(heliusEndpoint(api)).hostname,'mainnet.helius-rpc.com');assert.equal(heliusEndpoint(heliusEndpoint(api)),heliusEndpoint(api));for(const input of ['https://evil.example/?api-key='+api,'https://mainnet.helius-rpc.com.evil.example/?api-key='+api,'https://devnet.helius-rpc.com/?api-key='+api,'https://user:password@mainnet.helius-rpc.com/?api-key='+api,'tiny'])assert.throws(()=>heliusEndpoint(input));});

test('credentials cannot be moved across provider encryption scopes', async () => {
  const x = await sealSecret(api,key,'research-x');
  assert.equal(await openSecret(x,key,'research-x'),api);
  await assert.rejects(()=>openSecret(x,key,'research-grok'));
  await assert.rejects(()=>openSecret(x,key));
});
