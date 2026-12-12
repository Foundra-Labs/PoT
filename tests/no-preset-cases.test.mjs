import test from 'node:test';
import assert from 'node:assert/strict';
import { GET } from '../app/cases/reference/route.ts';

test('retired reference URLs never return token data, including receipt requests', async () => {
  for (const path of ['/cases/reference', '/cases/reference?format=receipt']) {
    const response = await GET(new Request('https://proof-of-touch.test' + path));
    assert.equal(response.status, 410);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(typeof body.error, 'string');
    assert.equal(body.metadata, undefined);
    assert.equal(body.events, undefined);
  }
});
