import test from 'node:test';import assert from 'node:assert/strict';import {readRpc,mainnetReadEndpoints} from '../lib/proof/rpc-transport.mjs';
const endpoint='https://provider.invalid/?api-key=never-print-this-key';
const json=data=>({ok:true,status:200,json:async()=>data});
test('archival nulls retry within a fixed budget and recover',async()=>{let calls=0;const delays=[];const result=await readRpc('getTransaction',['sig'],{endpoints:[endpoint],fetcher:async()=>++calls<3?json({result:null}):json({result:{slot:123}}),sleep:async ms=>delays.push(ms)});assert.deepEqual(result,{slot:123});assert.equal(calls,3);assert.deepEqual(delays,[400,800]);});
test('429 uses bounded retries while permanent errors do not retry',async()=>{let calls=0;await assert.rejects(()=>readRpc('getBalance',[],{endpoints:[endpoint],fetcher:async()=>{calls++;return{ok:false,status:429};},sleep:async()=>{}}),e=>e.code==='HTTP_429'&&!e.message.includes('never-print-this-key'));assert.equal(calls,3);calls=0;await assert.rejects(()=>readRpc('getBalance',[],{endpoints:[endpoint],fetcher:async()=>{calls++;return json({error:{code:-32602,message:endpoint}});},sleep:async()=>{}}),e=>e.code==='RPC_-32602'&&!e.message.includes(endpoint));assert.equal(calls,1);});
test('provider secrets and raw exception messages never escape diagnostics',async()=>{await assert.rejects(()=>readRpc('getTransaction',[],{endpoints:[endpoint],fetcher:async()=>{throw new Error(endpoint);},sleep:async()=>{}}),e=>e.code==='NETWORK_OR_TIMEOUT'&&!e.message.includes('api-key'));});
test('write-shaped RPC calls are never retried',async()=>{let calls=0;await assert.rejects(()=>readRpc('sendTransaction',[],{endpoints:[endpoint,'https://second.invalid/'],fetcher:async()=>{calls++;return{ok:false,status:503};},sleep:async()=>{}}));assert.equal(calls,1);});
test('transaction reads opt into v1 while preserving legacy and v0 availability',async()=>{const original={encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:0};let sent;const result=await readRpc('getTransaction',['sig',original],{endpoints:[endpoint],fetcher:async(_url,init)=>{assert.equal(init.redirect,'manual');sent=JSON.parse(init.body);return sent.params[1].maxSupportedTransactionVersion===1?json({result:{version:1,slot:456}}):json({error:{code:-32015}});},sleep:async()=>{}});assert.equal(result.version,1);assert.equal(sent.params[1].encoding,'jsonParsed');assert.equal(sent.params[1].commitment,'finalized');assert.equal(original.maxSupportedTransactionVersion,0);});
test('transaction body reads share version 1 and signature lists do not gain that field',async()=>{
  for(const method of ['getTransaction','getParsedTransaction','getBlock','getTransactionsForAddress']){
    let sent;await readRpc(method,['target',{commitment:'finalized',maxSupportedTransactionVersion:0}],{endpoints:[endpoint],fetcher:async(_url,init)=>{sent=JSON.parse(init.body);return json({result:{ok:true}});},sleep:async()=>{}});
    assert.equal(sent.method,method);assert.equal(sent.params[1].maxSupportedTransactionVersion,1);assert.equal(sent.params[1].commitment,'finalized');
  }
  let signatures;await readRpc('getSignaturesForAddress',['address',{limit:12,commitment:'finalized'}],{endpoints:[endpoint],fetcher:async(_url,init)=>{signatures=JSON.parse(init.body);return json({result:[]});},sleep:async()=>{}});
  assert.equal(Object.hasOwn(signatures.params[1],'maxSupportedTransactionVersion'),false);
});

test('standard mainnet history falls back without forwarding a configured credential', async () => {
  const visited = [];
  const endpoints = mainnetReadEndpoints('getSignaturesForAddress', endpoint);
  const rows = await readRpc('getSignaturesForAddress', ['address', { limit: 40 }], {
    endpoints,
    fetcher: async (url, init) => {
      visited.push(url);
      if (url === endpoint) return { ok: false, status: 401 };
      assert.ok(!JSON.stringify(init).includes('never-print-this-key'));
      return json({ result: [{ signature: 'abc' }] });
    },
  });
  assert.deepEqual(visited, [endpoint, 'https://api.mainnet-beta.solana.com']);
  assert.equal(rows[0].signature, 'abc');
  assert.deepEqual(mainnetReadEndpoints('sendTransaction', endpoint), [endpoint]);
  assert.deepEqual(mainnetReadEndpoints('getTransactionsForAddress', endpoint), [endpoint]);
});

test('a caller abort stops an active read and prevents fallback requests', async () => {
  const controller=new AbortController();let calls=0;
  const request=readRpc('getTransaction',['sig'],{endpoints:[endpoint,'https://fallback.invalid/'],signal:controller.signal,
    fetcher:async(_url,init)=>{
      calls++;assert.notEqual(init.signal,controller.signal);
      return new Promise((_resolve,reject)=>{
        init.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});
        controller.abort();
      });
    }});
  await assert.rejects(request,error=>error.code==='ABORTED'&&!error.message.includes('never-print-this-key'));
  assert.equal(calls,1);
});

test('a pre-aborted read performs no provider requests', async () => {
  const controller=new AbortController();controller.abort();let calls=0;
  await assert.rejects(readRpc('getBalance',[],{endpoints:[endpoint],signal:controller.signal,fetcher:async()=>{calls++;return json({result:1});}}),error=>error.code==='ABORTED');
  assert.equal(calls,0);
});

test('a shared abort budget prevents subsequent retries after a transient response', async () => {
  const controller=new AbortController();let calls=0;
  await assert.rejects(readRpc('getBalance',[],{endpoints:[endpoint],signal:controller.signal,
    fetcher:async()=>{calls++;return{ok:false,status:429};},sleep:async()=>controller.abort()}),error=>error.code==='ABORTED');
  assert.equal(calls,1);
});
