import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLaunchpadFeed } from '../lib/proof/launchpad-feed.mjs';

test('feed preserves explicit provenance, chain identity and working sources during outages', async () => {
  const mint = '3d4yjNPjN6X12NtYLP95Pk6YdvEDQ3hztnh51Nbipump';
  const other = 'F1r5AqRj8bJyzM4nUZpVBH1JQT8ToR4Rvjj2YwxHmoon';
  const evm = '0x1234567890123456789012345678901234567890';
  const feed = await fetchLaunchpadFeed(async url => {
    if (url.includes('api.jup.ag')) return Response.json([{ id: mint, launchpad: 'pump.fun' }, { id: other, launchpad: 'pump.fun' }, { id: mint }]);
    if (url.includes('clanker.world')) return Response.json({ data: [{ contract_address: evm }] });
    if (url.includes('four-meme')) {
      const id = 'bsc_' + evm;
      return Response.json({ data: ['pancakeswap', 'four-meme', 'four-meme'].map(dex => ({
        relationships: { dex: { data: { id: dex } }, base_token: { data: { id } } } })),
        included: [{ type: 'token', id, attributes: { address: evm, symbol: 'BNBTEST' } }] });
    }
    if (url.includes('platformId=')) return Response.json({ data: { rows: [{ mint: other, platformInfo: {pubKey: 'unexpected'} }] } });
    return new Response(null, { status: 429 });
  });
  assert.deepEqual(feed.rows.map(r => [r.network, r.launchpad]), [
    ['solana','Pump.fun'], ['bsc','Four.meme'], ['base','Clanker'], ['solana','Pump.fun']]);
  assert.equal(feed.sources.find(s => s.name === 'Bags.fm').status, 'unavailable');
  assert.ok(Date.parse(feed.checkedAt));
});

test('Solana launches require exactly 32 decoded bytes and exclude native or system addresses', async () => {
  const mint = '3d4yjNPjN6X12NtYLP95Pk6YdvEDQ3hztnh51Nbipump';
  const invalid = [
    'A'.repeat(32), // Valid base58 characters, but only 24 bytes.
    'z'.repeat(44), // Valid base58 characters, but 33 bytes.
    '0'.repeat(32),
    '1'.repeat(32),
    'So11111111111111111111111111111111111111111',
    'So11111111111111111111111111111111111111112',
    null,
  ];
  const feed = await fetchLaunchpadFeed(async url => url.includes('api.jup.ag')
    ? Response.json([...invalid, mint].map(id => ({ id, launchpad: 'pump.fun' })))
    : new Response(null, { status: 503 }));
  assert.deepEqual(feed.rows.map(row => row.mint), [mint]);
  assert.equal(feed.rows[0].launchpad, 'Pump.fun');
  assert.equal(feed.sources.find(source => source.name === 'Jupiter launches').status, 'ok');
});

test('Base and BSC launches exclude zero and native placeholders without losing valid tokens', async () => {
  const mint = '0x' + '12ab'.repeat(10);
  const addresses = ['0x' + '0'.repeat(40), '0x' + 'E'.repeat(40), '0x1234', mint, mint.toUpperCase()];
  const feed = await fetchLaunchpadFeed(async url => {
    if (url.includes('clanker.world')) return Response.json({ data: addresses.map(contract_address => ({ contract_address, chain_id: 8453 })) });
    if (url.includes('four-meme')) return Response.json({
      data: addresses.map(address => ({ relationships: {
        dex: { data: { id: 'four-meme' } }, base_token: { data: { id: 'bsc_' + address } },
      } })),
      included: addresses.map(address => ({ type: 'token', id: 'bsc_' + address, attributes: { address } })),
    });
    return new Response(null, { status: 503 });
  });
  assert.deepEqual(feed.rows.map(row => [row.network, row.mint, row.launchpad]), [
    ['bsc', mint, 'Four.meme'], ['base', mint, 'Clanker'],
  ]);
});
