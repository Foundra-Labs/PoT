import test from 'node:test';
import assert from 'node:assert/strict';
import { sections, sectionFor, hrefFor, viewOf } from '../lib/proof/workspace-navigation.ts';
import { viewGate } from '../lib/proof/workspace-gate.mjs';

test('every research destination has exactly one section and round-trips its link', () => {
  assert.equal(viewOf(''), 'home');
  assert.equal(viewOf('?view=hub'), 'home');
  assert.equal(hrefFor('home'), '/');
  const seen = new Set();
  for (const section of sections) {
    assert.ok(section.pages.includes(section.home));
    for (const page of [...section.pages, ...(section.detail || [])]) {
      assert.equal(seen.has(page), false);
      seen.add(page);
      assert.equal(sectionFor(page), section);
      assert.equal(viewOf(new URL(hrefFor(page),'https://example.org').search), page);
    }
  }
});

test('existing case, watchlist and scanner links retain their target and access', () => {
  const wallet = 'So11111111111111111111111111111111111111112';
  for (const trail of ['exit','atlas']) assert.equal(viewOf('?case=wallet&address='+wallet+'&trail='+trail), 'terminal');
  assert.equal(viewOf('?wallet='+wallet), 'explorer');
  assert.equal(viewOf('?view=bonded&tab=scan'), 'tokens');
  assert.equal(viewOf('?view=bonded&tab=ranked'), 'tokens');
  assert.equal(viewOf('?view=bonded&tab=watch'), 'runners');
  assert.equal(viewOf('?view=watchlist'), 'saved');
  const member = { signedIn: true, tools: false };
  assert.equal(viewGate('market', member), true);
  assert.equal(viewGate('tokens', member), true);
});

test('a buyer filter only counts purchases of the requested token', async () => {
  const { rankWallets, filterWalletRanking } = await import('../lib/proof/active-wallets.mjs');
  const first = 'So11111111111111111111111111111111111111112';
  const second = 'So11111111111111111111111111111111111111113';
  const symbols = { [first]:'TKN', [second]:'TKNS' };
  const trades = [
    { wallet:'Alpha', side:'buy', mint:second },
    { wallet:'Alpha', side:'sell', mint:first },
    { wallet:'Beta', side:'buy', mint:first },
    { wallet:'Beta', side:'buy', mint:second },
  ].map((trade,index)=>({...trade,slot:100+index,index,signature:String(index)}));
  const ranked = rankWallets(trades);
  const find = (query, side) => filterWalletRanking(ranked,symbols,new Map(),query,side);
  assert.deepEqual(find('$tkn','buy').map(row=>[row.wallet,row.buys,row.sells]), [['Beta',1,0]]);
  assert.deepEqual(find(first,'sell').map(row=>row.wallet), ['Alpha']);
  assert.equal(find('Alpha','all')[0].trades.length,2);
  assert.equal(find('','all').length,2);
});

test('tokens rank by distinct buyers and duplicate receipts count once', async () => {
  const {rankBoughtTokens}=await import('../lib/proof/active-wallets.mjs');
  const rows=[['A','X','buy'],['A','X','buy'],['A','Y','buy'],['B','Y','buy'],['A','Y','sell'],['B','Z','sell']]
    .map(([wallet,mint,side],i)=>({wallet,mint,side,index:i,slot:4,signature:String(i)}));
  assert.deepEqual(rankBoughtTokens([...rows,rows[0]]),[
    {mint:'Y',buyers:2,buys:2,sells:1},{mint:'X',buyers:1,buys:2,sells:0}
  ]);
});
