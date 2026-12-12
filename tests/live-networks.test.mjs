import test from 'node:test';
import assert from 'node:assert/strict';
import {isLiveScanNetwork,retiredLiveLookup} from '../lib/proof/live-networks.mjs';
import {liveAlertPreferences,validAlertSettings} from '../lib/proof/setup-alert-policy.mjs';

test('new coverage is Solana-only; old report data and history requests are not intercepted',()=>{
  assert.equal(isLiveScanNetwork('solana'),true);
  for(const name of ['bsc','robinhood']){
    assert.equal(isLiveScanNetwork(name),false);
    const query=new URLSearchParams({network:name});
    for(const endpoint of ['token-scanner','token-overview','token-brief','token-market','chart','setup-risk','trade']){
      assert.equal(retiredLiveLookup('/api/'+endpoint,query),true);
    }
    assert.equal(retiredLiveLookup('/api/chain-scans',query),false);
  }
  assert.equal(retiredLiveLookup('/api/token-scanner',new URLSearchParams({network:'solana'})),false);
});

test('old alert history is preserved and retired-only alerts do not silently switch networks',()=>{
  const history=[{chain:'bsc',at:1}];
  const old={enabled:true,push:true,threshold:95,chains:['bsc','robinhood'],history,
    pending:[{chain:'bsc'},{chain:'robinhood'}]};
  const active=liveAlertPreferences(old);
  assert.deepEqual(active.history,history);
  assert.deepEqual(active.chains,[]);
  assert.deepEqual(active.pending,[]);
  assert.equal(active.enabled,false); assert.equal(active.push,false);
  assert.equal(validAlertSettings(old),false);
  assert.equal(validAlertSettings({...old,chains:['solana']}),true);
  assert.deepEqual(liveAlertPreferences({...old,chains:['bsc','solana']}).chains,['solana']);
});
