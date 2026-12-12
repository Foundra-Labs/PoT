import test from 'node:test';import assert from 'node:assert/strict';import {atlasData,layoutAtlas} from '../lib/proof/atlas.mjs';import {parsePublicDirectory,normalizeIdentityRows,searchIdentities,identityQuery,rankedIdentityMatches} from '../lib/proof/identity.mjs';
const t=(id,source,destination,amount,time='2026-11-01T00:00:00Z',asset='SOL')=>({id,signature:id,source,destination,amount,time,asset});
test('joining wallet scans deduplicates exact transfers and attaches names only by exact address',()=>{const a=t('one','funder','root',5),b=t('two','root','trader',2);const data=atlasData([{address:'root',transfers:[a,b],identities:{trader:{name:'Named Trader'}}},{address:'trader',transfers:[b,t('three','trader','other',1)]}]);assert.equal(data.transfers.length,3);assert.equal(data.nodes.find(n=>n.id==='trader').label.name,'Named Trader');assert.equal(data.nodes.find(n=>n.id==='other').label,null);assert.equal(data.nodes.find(n=>n.id==='root').incoming,5);assert.equal(data.nodes.find(n=>n.id==='root').outgoing,2);});
test('groups require observed non-root transfer connections and co-signing does not invent ownership',()=>{const initial={address:'root',transfers:[t('a','root','a',1),t('b','root','b',1)],associations:[{wallet:'c',kind:'Repeated co-signing',count:2,signatures:['x','y']}]};assert.equal(atlasData([initial]).groups.length,0);const d=atlasData([initial,{address:'a',transfers:[t('c','a','b',2)]}]);assert.deepEqual(d.groups[0].members.sort(),['a','b']);assert.equal(d.edges.find(e=>e.type==='co-signing').amount,0);assert.ok(d.groups.every(g=>!g.members.includes('c')));});
test('timeline and asset filters keep token units separate and never invent zero-balance payments',()=>{const report={address:'root',transfers:[t('a','root','a',2),t('b','b','root',10,'2026-11-02T00:00:00Z'),t('c','root','c',500,'2026-11-01T00:00:00Z','TOKEN')]};assert.equal(atlasData([report],'SOL',Date.parse('2026-11-01T12:00:00Z')).transfers.length,1);assert.equal(atlasData([report],'TOKEN').nodes.find(n=>n.root).outgoing,500);assert.equal(atlasData([{address:'root',flows:[{wallet:'a',asset:'SOL',incoming:100,outgoing:0}]}]).transfers.length,0);});
test('mobile and desktop graph layouts are deterministic and stay in the drawing area',()=>{const data=atlasData([{address:'root',transfers:Array.from({length:12},(_,i)=>t('t'+i,i%2?'root':'w'+i,i%2?'w'+i:'root',i+1))}]);for(const width of [360,900]){const a=layoutAtlas(data,width,560),b=layoutAtlas(data,width,560);assert.deepEqual(a,b);for(const n of a.nodes){assert.ok(Number.isFinite(n.x)&&Number.isFinite(n.y));assert.ok(n.x>=n.r&&n.x<=width-n.r);assert.ok(n.y>=n.r&&n.y<=560-n.r);}}});
const address='So11111111111111111111111111111111111111112';
test('flow summaries and legacy fictional reports never generate synthetic transfer evidence', () => {
  for (const root of ['root', 'FICTIONAL-ROOT']) {
    const flows = [{ wallet: 'counterparty', asset: 'SOL', incoming: 8, outgoing: 2 }];
    for (const transfers of [undefined, [], { amount: 8 }, [{ ...t('generated', 'counterparty', root, 8), synthetic: true }]]) {
      const data = atlasData([{ address: root, flows, transfers }]);
      assert.deepEqual(data.transfers, []);
      assert.deepEqual(data.edges, []);
      assert.deepEqual(data.times, []);
      assert.equal(data.nodes.length, 1);
      assert.equal(data.nodes[0].volume, 0);
    }
    const observed = t('observed', 'counterparty', root, 3);
    const data = atlasData([{ address: root, flows, transfers: [observed] }]);
    assert.deepEqual(data.transfers, [observed]);
    assert.equal(data.nodes.find(node => node.root).incoming, 3);
  }
});
test('public name parsing reads data without executing page scripts and sanitizes social links',()=>{const rows=[{wallet_address:address,name:'Synthetic Test Trader',twitter:'javascript:alert(1)'},{wallet_address:'0x1234',name:'Not Solana'}];const payload='5:'+JSON.stringify(['$',null,{initialData:rows}])+'\n';const html='<script>self.__next_f.push('+JSON.stringify([1,payload])+')</script>';const d=parsePublicDirectory(html,'2026-11-06T00:00:00Z');assert.equal(d.length,1);assert.equal(d[0].socialUrl,null);assert.equal(d[0].identityVerified,false);assert.equal(d[0].status,'source-reported');assert.throws(()=>parsePublicDirectory('<script>throw new Error("untrusted")</script>'));});
test('directory aliases stay explicit and name searches do not pretend ambiguous matches are unique',()=>{const d=normalizeIdentityRows([{wallet_address:address,name:'Alpha',twitter:'https://x.com/alpha_test'},{wallet_address:address,name:'Earlier Alias'}]);assert.deepEqual(d[0].aliases,['Earlier Alias']);assert.equal(searchIdentities(d,'@alpha_test')[0].address,address);assert.equal(searchIdentities(d,'Earlier')[0].address,address);});

test('reads all leaderboard windows and preserves exact wallet choices for a shared X handle', () => {
  const second = '2fg5QD1eD7rzNNCsvnhmXFm5hqNgwTTG8p7kQ6f3rx6f';
  const payload = JSON.stringify({ initialData: [], initLeaderboard: [
    { wallet_address: address, name: 'Alpha' },
    { wallet_address: address, name: 'Alpha', twitter: 'alpha_trade' },
    { wallet_address: second, name: 'Alpha II', twitter: 'https://twitter.com/ALPHA_TRADE' },
  ] });
  const point = Math.floor(payload.length / 2);
  const frame = chunk => '<script>self.__next_f.push(' + JSON.stringify([1, chunk]) + ')</script>';
  const rows = parsePublicDirectory(frame(payload.slice(0, point)) + frame(payload.slice(point)));
  const query = identityQuery(' https://x.com/Alpha_Trade/?s=21 ');
  assert.deepEqual(query, { type: 'handle', value: 'alpha_trade' });
  assert.equal(rankedIdentityMatches(rows, query).filter(match => match.score === 0).length, 2);
  assert.deepEqual(searchIdentities(rows, '@alpha_trade').map(row => row.address), [address, second]);
  assert.equal(rankedIdentityMatches(rows, identityQuery('@alpha')).find(match => match.row.address === address).score, 1);
  assert.equal(identityQuery('https://x.com/Alpha_Trade/status/123'), null);
});

test('all-token replay joins dated receipts chronologically and compares transfer counts across mints', () => {
  const first = t('one','root','peer',0.5);
  const second = t('two','root','peer',200000,'2026-11-02T00:00:00Z','TOKEN');
  const undated = {...t('three','peer','root',100),time:null};
  const reports = [{address:'root',transfers:[second,first,undated]}, {address:'peer',transfers:[first]}];
  const all = atlasData(reports,'all');
  assert.deepEqual(all.times,[Date.parse(first.time),Date.parse(second.time)]);
  assert.equal(all.nodes.find(n=>n.root).outgoing,2);
  assert.equal(all.edges.find(e=>e.source==='root').amount,2);
  assert.deepEqual(atlasData(reports,'all',all.times[0]).transfers,[first]);
  assert.equal(atlasData(reports,'all',all.times[1]).transfers.length,2);
  assert.equal(all.transfers.length,3);
  assert.equal(atlasData(reports,'TOKEN').edges[0].amount,200000);
});
