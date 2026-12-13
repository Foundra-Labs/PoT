import assert from 'node:assert/strict';
import test from 'node:test';
import {mergeSearchPosts, searchPosts, summarizeTokenPosts} from '../lib/proof/x-search.ts';

const mint = 'hGenTvzmwK6VxwCsNXabhmrdiByCpENiyyxFyNYpump';
const ticker = '$ABR';
const checkedAt = '2026-11-30T21:15:00Z';
const stock = {id:'1900000000000000001',text:'$ABR dividend',created_at:'2026-11-30T20:00:00Z'};
const otherMint = {...stock,id:'1900000000000000002',text:'$ABR R9Gr9oUoJYPSoudnAgWDQX1HY3Cbv3LQujToNE6pump'};
const linkedMint = {...stock,id:'1900000000000000003',text:'$ABR launch',created_at:'2026-11-30T19:10:00Z',
  entities:{urls:[{expanded_url:'https://example.com/token/'+mint}]}};
const search = rows => searchPosts({data:rows},mint,ticker,checkedAt);
const summary = (rows,exactCoverage='complete',tickerCoverage='complete') =>
  summarizeTokenPosts({posts:mergeSearchPosts(rows),status:'available',capped:false,exactCoverage,tickerCoverage,checkedAt});

test('ticker collisions never contribute to exact-mint count or latest post',()=>{
  const noise = search([stock,otherMint]);
  const empty = summary([noise]);
  assert.equal(empty.exactCount,0);
  assert.equal(empty.latestExactAt,null);
  assert.equal(empty.tickerOnlyCount,2);
  const matched = summary([search([linkedMint]),search([stock,otherMint,linkedMint])]);
  assert.equal(matched.exactCount,1);
  assert.equal(matched.tickerOnlyCount,2);
  assert.equal(matched.latestExactAt,linkedMint.created_at);
  assert.ok(matched.latestExactUrl.endsWith(linkedMint.id));
});

test('failed or capped exact searches preserve unknowns and observed lower bounds',()=>{
  for (const coverage of ['unavailable','limited']) {
    const unknown = summary([search([stock])],coverage);
    assert.equal(unknown.exactCount,null);
    assert.equal(unknown.tickerOnlyCount,1);
    assert.equal(unknown.latestExactAt,null);
    const partial = summary([search([linkedMint])],coverage,'unavailable');
    assert.equal(partial.exactCount,1);
    assert.equal(partial.exactCoverage,coverage);
    assert.equal(partial.tickerOnlyCount,null);
  }
  const mintOnly = summary([[]],'complete','skipped');
  assert.equal(mintOnly.exactCount,0);
  assert.equal(mintOnly.tickerOnlyCount,null);
});
