import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleBondFeed } from '../lib/proof/newly-bonded-visibility.mjs';

const feed={tokens:Array.from({length:20},(_,i)=>({mint:String(i),rank:{score:i}})),sourceAsOf:100,marketFailures:2,truncated:true};
test('preview is bounded and does not expose ranks or newly visible rows',()=>{
  for(const access of [null,undefined,{tools:false,basis:'preview'},{tools:false,charts:true,basis:'credits'}]){
    const out=visibleBondFeed(feed,access);
    assert.equal(out.preview,true);
    assert.equal(out.tokens.length,12);
    assert.equal(out.tokens.some(x=>'rank' in x),false);
    assert.equal(out.tokens.at(-1).mint,'11');
    assert.equal(out.sourceAsOf,100);
    assert.equal(out.marketFailures,2);
  }
});
test('entitled workspaces can rank beyond the twelve newest events without treating partial data as complete',()=>{
  for(const basis of ['admin','holder','pass']){
    const out=visibleBondFeed(feed,{tools:true,basis});
    assert.equal(out.preview,false);
    assert.equal(out.tokens.length,20);
    assert.equal(out.tokens.at(-1).rank.score,19);
    assert.equal(out.truncated,true);
  }
});
