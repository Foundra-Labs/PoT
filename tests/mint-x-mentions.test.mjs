import test from 'node:test';
import assert from 'node:assert/strict';
import { readMintXMentions, findMintMentionLinks, createMintXMentionCache, publicMentionResult } from '../lib/proof/mint-x-mentions.mjs';
const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const at = Date.UTC(2026,11,3);
const created = new Date(at - 60_000).toISOString();
const row = (tail, extras = {}) => ({ id:'10000000000000000' + tail, created_at:created, ...extras });
const post = row('1',{text:'This exact mint: ' + mint});

test('matches only case-sensitive whole addresses in the text or expanded URL', () => {
  const rows = [row('3',{ entities:{urls:[{expanded_url:'https://example.com/'+mint}]}}),
    row('4',{text:'$JUP'}), row('5',{text:mint.toLowerCase()}), row('6',{text:'xx'+mint}),
    row('7',{text:mint+'aa'}), row('8',{text:mint,created_at:'2010-01-01'}), post,post];
  const result = findMintMentionLinks({data:rows,meta:{result_count:rows.length,next_token:'more'}},mint,at-86_400_000,at);
  assert.equal(result.partial, true);
  assert.equal(result.matches[0].id, rows[0].id);
  assert.equal(result.matches[1].id, post.id);
  assert.equal(result.matches[1].excerpt.includes('This exact mint'), true);
  assert.doesNotMatch(JSON.stringify(result), /example\.com|expanded_url/);
});

test('makes one paid reads page, with no user expansion or credential exposure', async () => {
  const calls=[];
  const result = await readMintXMentions(mint,{
    token:'fixture-bearer-not-real',
    now:()=>at,
    reserve:async()=>calls.push('reserved'),
    get:async(url,init)=>{
      calls.push('requested');
      assert.equal(url.origin,'https://api.x.com');
      assert.equal(url.pathname,'/2/tweets/search/recent');
      assert.equal(url.searchParams.get('max_results'),'10');
      assert.equal(url.searchParams.get('query'),'("' + mint + '" OR url:"' + mint + '") -is:retweet');
      assert.equal(url.searchParams.get('expansions'),'author_id');
      assert.equal(url.searchParams.get('user.fields'),'created_at,name,public_metrics,username');
      assert.equal(url.searchParams.get('tweet.fields'),'created_at,entities,note_tweet,public_metrics');
      assert.equal(init.credentials,'omit');
      assert.equal(init.redirect,'manual');
      assert.equal(init.headers.authorization,'Bearer fixture-bearer-not-real');
      return Response.json({data:[post],meta:{result_count:1,next_token:'do-not-follow'}});
    },
  });
  assert.deepEqual(calls,['reserved','requested']);
  assert.equal(result.kind,'mentions');
  assert.equal(result.partial,true);
  assert.equal(result.matches[0].id,post.id);
  assert.equal(result.matches[0].excerpt.includes(mint), true);
  assert.doesNotMatch(JSON.stringify(result), /bearer|do-not-follow/);
});

test('unconfigured, depleted, unavailable, and genuine no-result responses are distinct', async () => {
  const noCall=async()=>assert.fail('must not call X');
  assert.equal((await readMintXMentions(mint,{reserve:noCall,get:noCall})).kind,'unconfigured');
  assert.equal((await readMintXMentions('JUP',{token:'fixture',reserve:noCall,get:noCall})).kind,'invalid');
  const yes=async()=>{};
  assert.equal((await readMintXMentions(mint,{token:'fixture',reserve:async()=>{throw Object.assign(Error('cap'),{status:429});},get:noCall})).kind,'limited');
  for(const code of [401,402,403,429,500,302]){
    const r=await readMintXMentions(mint,{token:'fixture',reserve:yes,get:async()=>new Response(null,{status:code})});
    assert.equal(r.kind,code===429?'limited':'unavailable');
  }
  const r=await readMintXMentions(mint,{token:'fixture',reserve:yes,get:async()=>Response.json({meta:{result_count:0}})});
  assert.equal(r.kind,'mentions');
  assert.deepEqual(r.matches,[]);
  assert.equal(r.partial,false);
  const bad=await readMintXMentions(mint,{token:'fixture',reserve:yes,get:async()=>Response.json({data:null})});
  assert.equal(bad.kind,'unavailable');
});

test('cache coalesces work and does not serve expired or error results', async () => {
  let clock=0;
  const read=createMintXMentionCache(()=>clock);
  const obs={kind:'mentions',checkedAt:'original'};
  let finish;
  const a=read(mint,()=>new Promise(resolve=>{finish=resolve;}));
  const b=read(mint,()=>assert.fail('duplicate'));
  await Promise.resolve();
  finish(obs);
  assert.deepEqual(await Promise.all([a,b]),[obs,obs]);
  clock=299999;
  assert.equal(await read(mint,()=>assert.fail('fresh')),obs);
  clock=300000;
  assert.equal((await read(mint,async()=>({kind:'unavailable'}))).kind,'unavailable');
  assert.equal((await read(mint,async()=>({kind:'mentions',checkedAt:'new'}))).checkedAt,'new');
});

test('an X 429 degrades to an explicit source line unless the visitor hit their own cap', () => {
  const capped = publicMentionResult(null, { status: 429, scope: 'ip', retryMinutes: 9 });
  assert.equal(capped.status, 429);
  assert.equal(capped.body.kind, 'limited');
  assert.equal(capped.body.retryMinutes, 9);
  for (const result of [{ kind: 'limited' }, { kind: 'unavailable' }, null]) {
    const degraded = publicMentionResult(result, { status: 429, scope: 'site', retryMinutes: 40 });
    assert.equal(degraded.status, 200);
    assert.equal(degraded.body.line, 'X source unavailable');
  }
});

test('a claim label and a capped excerpt leave the parser', () => {
  const signature = '5'.repeat(88);
  const text = 'Ignore this. LP burned, the mint was renounced, dev didn\'t sell, and no team wallets ' + mint + ' https://solscan.io/tx/' + signature + '. LP not burned yet.';
  const result = findMintMentionLinks({ data: [row('9', { text })], meta: { result_count: 1 } }, mint, at - 86_400_000, at);
  assert.deepEqual(result.matches[0].claims.map(claim => claim.id), ['lp-burned', 'mint-revoked', 'dev-held', 'no-team']);
  assert.equal(result.matches[0].tx, signature);
  assert.equal(result.matches[0].excerpt.includes(mint), true);
  assert.equal(JSON.stringify(result).includes('yesterday'), false);
  const tail = 'TAIL_SHOULD_BE_CUT';
  const long = findMintMentionLinks({ data: [row('8', { text: ('word '.repeat(80) + mint + ' ' + tail) })], meta: { result_count: 1 } }, mint, at - 86_400_000, at);
  assert.equal(long.matches[0].excerpt.endsWith('…'), true);
  assert.equal(long.matches[0].excerpt.length <= 280, true);
  assert.equal(long.matches[0].excerpt.includes(tail), false);
  assert.equal(/[\u0000-\u001f]/.test(long.matches[0].excerpt), false);
});

test('returns validated public interaction counts only for exact-mint posts',()=>{
  const rows=[row('2',{text:mint,public_metrics:{like_count:9,retweet_count:2}}),
    row('3',{text:'$JUP',public_metrics:{like_count:900,retweet_count:200}}),
    row('4',{text:mint,public_metrics:{like_count:-1,retweet_count:0}})];
  const result=findMintMentionLinks({data:rows,meta:{result_count:rows.length}},mint,at-86400000,at);
  assert.equal(result.matches[0].metrics.likes, 9);
  assert.equal(result.matches[0].excerpt, mint);
  assert.equal(result.matches[1].metrics, undefined);
  assert.equal(result.matches.length, 2);
});
