import test from 'node:test';
import assert from 'node:assert/strict';
import { phantomBrowse, walletBrowseLinks, walletBrowserLinks } from '../lib/proof/phantom-browse.mjs';
import { STAGING_ORIGIN } from '../lib/proof/site-origins.mjs';

test('every Phantom entry point opens the production page and provides an encoded referrer', () => {
  for (const view of ['account', 'explorer', 'portfolio', 'terminal', 'credits']) {
    const link = phantomBrowse(view);
    const outer = new URL(link.href);
    assert.equal(outer.origin, 'https://phantom.com');
    assert.equal(outer.pathname, '/ul/browse/' + encodeURIComponent(link.address));
    assert.equal(outer.searchParams.get('ref'), 'https://proofoftouch.com');
    assert.equal(link.address, 'https://proofoftouch.com/?view=' + view);
  }
});

test('wallet sign-in preserves a nested investigation and excludes unrelated embedded-page parameters', () => {
  const desired = '?case=wallet&address=abc123';
  const params = new URLSearchParams({view:'account',next:desired+'&token=private',token:'private'});
  const link = phantomBrowse('account', params.toString());
  assert.equal(new URL(link.address).searchParams.get('next'), desired);
  assert.equal(link.address.includes('private'), false);
  assert.equal(new URL(phantomBrowse('account', '?next=https://example.org').address).searchParams.has('next'), false);
});

test('Phantom restores the specific receipt, archive game and selected market timeframe',()=>{
  const hash='a'.repeat(64);
  for(const destination of ['?view=receipt&proof='+hash,
    '?view=overview&mint=abc&pool=def&window=m5','?case=wallet&address=abc&trail=atlas']){
    const page=new URL(phantomBrowse('account',new URLSearchParams({connect:'1',next:destination})).address);
    assert.equal(page.searchParams.get('connect'),'1');assert.equal(page.searchParams.get('next'),destination);
  }
  const next='?view=receipt&proof=wrong&window=5d&next=https://outside.invalid';
  assert.equal(new URL(phantomBrowse('account',new URLSearchParams({next})).address).searchParams.get('next'),'?view=receipt');
});

test('staging Phantom handoff cannot turn a saved credits checkout into production navigation', () => {
  const staging = STAGING_ORIGIN;
  const link = phantomBrowse('credits', '?plan=monthly&token=private', staging, 'single');
  assert.equal(link.address, staging + '/?view=credits&plan=single');
  assert.equal(new URL(link.href).searchParams.get('ref'), staging);
  assert.equal(new URL(phantomBrowse('credits', '', staging + '.example.test').address).origin, 'https://proofoftouch.com');
  const nested = phantomBrowse('account', new URLSearchParams({next:'?view=credits&plan=single&token=private'}), staging);
  assert.equal(new URL(nested.address).searchParams.get('next'), '?view=credits&plan=single');
  const links = walletBrowseLinks('credits', '?plan=single', staging, 'single');
  assert.deepEqual(links.map(row => row.name), ['Phantom', 'Solflare', 'Backpack']);
  assert.equal(links.every(row => row.address === links[0].address), true);
  assert.equal(new URL(links[1].href).origin, 'https://solflare.com');
  assert.equal(new URL(links[2].href).origin, 'https://backpack.app');
  assert.equal(new URL(links[1].href).searchParams.get('ref'), staging);
  const current = walletBrowserLinks(staging + '/?view=account&token=private');
  assert.equal(current[0].address, staging + '/?view=account');
  assert.equal(current[0].address.includes('token'), false);
  assert.equal(decodeURIComponent(new URL(current[0].href).pathname.slice('/ul/browse/'.length)), current[0].address);
  assert.equal(decodeURIComponent(new URL(current[2].href).pathname.slice('/ul/v1/browse/'.length)), current[0].address);
  assert.equal(staging, 'https://staging.example.invalid');
});

test('wallet handoffs stay on the selected public page without checkout or account query data', () => {
  for (const path of ['/wallet', '/account', '/pricing', '/scanner']) {
    const page = 'https://proofoftouch.com' + path;
    for (const link of walletBrowserLinks(page + '?order=abc&link=def#history')) {
      assert.equal(link.address, page);
    }
  }
  assert.equal(walletBrowserLinks('https://proofoftouch.com/api/example?token=abc')[0].address, 'https://proofoftouch.com/');
});
