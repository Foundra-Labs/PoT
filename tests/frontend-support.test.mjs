import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSupportSnapshot, SupportRequestError } from '../components/support-client.ts';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const controller = () => new AbortController();
const summary = { id: 'request-1', title: 'Chart issue', category: 'Charts or data', status: 'open', updatedAt: '2026-11-20T12:00:00Z', preview: 'First message', messageCount: 1 };

test('refreshing an open support conversation retrieves new replies as well as the request list', async () => {
  const requests = [], signal = controller().signal;
  let messages = [{ id: 'message-1', body: 'First message' }];
  const fetcher = async (url, init) => {
    requests.push(url);
    assert.equal(init.signal, signal);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'same-origin');
    return json(url.includes('?ticket=') ? { ticket: { ...summary, messages }, admin: false } : { tickets: [summary], admin: false });
  };
  const before = await loadSupportSnapshot(false, summary.id, signal, fetcher);
  assert.equal(before.ticket.messages.length, 1);
  messages = [...messages, { id: 'message-2', body: 'Source fixed', role: 'support' }];
  const after = await loadSupportSnapshot(false, summary.id, signal, fetcher);
  assert.equal(after.ticket.messages.at(-1).body, 'Source fixed');
  assert.equal(before.ticket.messages.length, 1);
  assert.deepEqual(requests, ['/api/support?scope=mine', '/api/support?ticket=request-1', '/api/support?scope=mine', '/api/support?ticket=request-1']);
});

test('the inbox requests no hidden conversation and enforces authorization before reading a thread', async () => {
  const requests = [];
  const inbox = await loadSupportSnapshot(true, undefined, controller().signal, async url => {
    requests.push(url); return json({ tickets: [], admin: true });
  });
  assert.equal(inbox.admin, true);
  assert.equal(inbox.ticket, undefined);
  assert.deepEqual(requests, ['/api/support?scope=inbox']);
  let calls = 0;
  await assert.rejects(loadSupportSnapshot(false, summary.id, controller().signal, async () => {
    calls++; return json({ error: 'Sign in required.' }, 401);
  }), error => error instanceof SupportRequestError && error.status === 401);
  assert.equal(calls, 1, 'a signed-out response never fetches private thread contents');
});

test('a mismatched or malformed conversation is rejected rather than displayed under the selected request', async () => {
  for (const ticket of [{ ...summary, id: 'another-request', messages: [] }, { ...summary, messages: null }]) {
    await assert.rejects(loadSupportSnapshot(false, summary.id, controller().signal, async url => json(url.includes('?ticket=')
      ? { ticket, admin: false } : { tickets: [summary], admin: false })), /did not match/);
  }
  await assert.rejects(loadSupportSnapshot(false, undefined, controller().signal, async () => json({ tickets: null })), /could not be read/);
  await assert.rejects(loadSupportSnapshot(false, undefined, controller().signal, async () => new Response('<!doctype html>', { status: 503 })), /temporarily unavailable/);
});

test('cancelling a refresh passes cancellation through to the pending conversation read', async () => {
  const request = controller();
  let readingThread;
  const started = new Promise(resolve => { readingThread = resolve; });
  const pending = loadSupportSnapshot(false, summary.id, request.signal, async (url, init) => {
    if (!url.includes('?ticket=')) return json({ tickets: [summary], admin: false });
    readingThread();
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  });
  await started; request.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});
