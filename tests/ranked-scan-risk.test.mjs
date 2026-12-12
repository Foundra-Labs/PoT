import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesRankedRisk, rankedRiskHref, rankedSetupKey, verifiedAvoidReasons } from '../lib/proof/ranked-scan-risk.mjs';
const row={network:'solana',mint:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',pool:'So11111111111111111111111111111111111111112',createdAt:1_799_999_800};
const id='3c80690c-6c00-4dc2-941b-71e5e3c46818', now=1_800_000_000;
const current={name:'PumpData',status:'available',freshness:'current',checkedAt:now-2,sourceAsOf:now-10};
const finding={title:'Launch group holdings',detail:'Deployer and first buyers held 55% of supply at the last indexed trade.',level:'avoid',source:'PumpData'};
const report={target:{network:row.network,mint:row.mint,pool:row.pool},checkedAt:now-2,checks:[finding],sources:[current]};
test('risk query carries the exact paid report network, mint, pool, and creation time',()=>{
  const url=new URL(rankedRiskHref(row,id),'https://example.test');
  assert.equal(url.pathname,'/api/setup-risk');
  assert.deepEqual(Object.fromEntries(url.searchParams),{network:row.network,mint:row.mint,pool:row.pool,scan:id,createdAt:String(row.createdAt)});
  assert.equal(rankedRiskHref(row,null),null);
  assert.equal(rankedRiskHref({...row,pool:''},id),null);
});
test('only a fresh exact-pool source-backed Avoid finding hides a ranked setup',()=>{
  assert.equal(matchesRankedRisk(report,row),true);
  assert.deepEqual(verifiedAvoidReasons(report,row,now),[finding]);
  for(const patch of [
    {target:{...report.target,pool:'wrong'}},{target:{...report.target,mint:'wrong'}},{checkedAt:now+1},{checkedAt:now-181},
    {sources:[]},{sources:[{...current,sourceAsOf:null}]},{sources:[{...current,sourceAsOf:now-181}]},
    {sources:[{...current,freshness:'historical'}]},{sources:[{...current,status:'rate-limited'}]},
    {checks:[{...finding,title:'Early-buyer concentration'}]},{checks:[{...finding,title:'Curve bought out at launch'}]},
    {checks:[{...finding,title:'Same-block selling'}]},{checks:[{...finding,level:'watch'}]},{checks:[{...finding,source:'unmatched'}]},
  ]) assert.deepEqual(verifiedAvoidReasons({...report,...patch},row,now),[],JSON.stringify(patch));
});
test('manual hiding identifies the entire exact pool and keeps Solana case-sensitive',()=>{
  assert.notEqual(rankedSetupKey(row),rankedSetupKey({...row,pool:row.pool.toLowerCase()}));
  const evm={network:'bsc',mint:'0xabcd',pool:'0x123a'};
  assert.equal(rankedSetupKey(evm),rankedSetupKey({...evm,mint:'0xABCD',pool:'0x123A'}));
  assert.notEqual(rankedSetupKey(row),rankedSetupKey({...row,pool:'other-pool'}));
});
