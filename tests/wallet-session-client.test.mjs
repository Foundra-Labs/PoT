import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createWalletSessionGuard, providerAddress, serializeWalletMutation, setWalletPaymentApproving, walletProviders } from '../lib/proof/wallet-session-client.mjs';

const first = '3qywYFmCbouvC2EDKbe7FSDxgjYFPcJ1V2nYtSvKAmCV', second = 'So11111111111111111111111111111111111111112';
const provider = address => Object.assign(new EventEmitter(), { publicKey: address ? { toString: () => address } : null });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const next = () => new Promise(resolve => setImmediate(resolve));
function harness(logout = async () => {}, readRevision = () => null) {
  const calls = { blocks: 0, clears: 0, refreshes: 0, errors: [], notices: [], hints: [], logouts: 0 };
  const guard = createWalletSessionGuard({
    readRevision,
    logout: async valid => { calls.logouts++; return logout(valid); },
    onBlock() { calls.blocks++; }, onClear() { calls.clears++; }, onError(message) { calls.errors.push(message); },
    onRefresh() { calls.refreshes++; },
    notify(action) { calls.notices.push(action); }, saveHint(hint) { calls.hints.push(hint); },
  });
  return { guard, calls };
}

test('matching provider events preserve session; switching wallets closes views and revokes once', async () => {
  const request = deferred(), { guard, calls } = harness(() => request.promise), wallet = provider(first);
  guard.bind(wallet, first, 'phantom');
  wallet.emit('accountChanged', { toString: () => first });
  assert.equal(calls.blocks, 0); assert.equal(calls.logouts, 0);
  wallet.publicKey = { toString: () => second };
  wallet.emit('accountChanged', wallet.publicKey); wallet.emit('disconnect');
  assert.equal(calls.blocks, 1); assert.equal(guard.blocked, true);
  assert.equal(wallet.listenerCount('accountChanged'), 0);
  await next(); assert.equal(calls.logouts, 1);
  request.resolve(); await next();
  assert.equal(guard.blocked, false); assert.equal(calls.clears, 1);
  assert.deepEqual(calls.notices, ['invalidating', 'logout']); assert.equal(calls.hints.at(-1), null);
  guard.stop();
});

test('null public-key and explicit disconnect events both invalidate the signed provider', async () => {
  for (const name of ['accountChanged', 'disconnect']) {
    const { guard, calls } = harness(), wallet = provider(first);
    guard.bind(wallet, first, 'phantom'); wallet.emit(name, null);
    await next(); assert.equal(calls.logouts, 1); assert.equal(calls.clears, 1); guard.stop();
  }
});

test('unrelated providers cannot revoke a session and duplicate binds keep one pair of listeners', async () => {
  const { guard, calls } = harness(), wallet = provider(first), other = provider(second);
  guard.bind(wallet, first, 'phantom'); guard.bind(wallet, first, 'phantom');
  assert.equal(wallet.listenerCount('accountChanged'), 1); assert.equal(wallet.listenerCount('disconnect'), 1);
  other.emit('disconnect'); await next(); assert.equal(calls.logouts, 0);
  guard.stop(); assert.equal(wallet.listenerCount('accountChanged'), 0); assert.equal(wallet.listenerCount('disconnect'), 0);
  wallet.emit('disconnect'); await next(); assert.equal(calls.logouts, 0);
});

test('failed revocation keeps all private views closed until explicit retry succeeds', async () => {
  let available = false;
  const { guard, calls } = harness(async () => { if (!available) throw Error('network'); });
  guard.bind(provider(first), first, 'phantom'); await guard.revoke();
  assert.equal(guard.blocked, true); assert.equal(calls.clears, 0);
  assert.match(calls.errors[0], /sign-out could not be confirmed/);
  assert.deepEqual(calls.notices, ['invalidating', 'logout-error']);
  available = true; await guard.revoke();
  assert.equal(guard.blocked, false); assert.equal(calls.clears, 1); assert.equal(calls.logouts, 2);
  guard.stop();
});

test('queued stale logout is cancelled after a newer provider proof is bound', async () => {
  const wait = deferred(); let requests = 0;
  const { guard, calls } = harness(async valid => { await wait.promise; if (valid()) requests++; });
  guard.bind(provider(first), first, 'phantom'); const logout = guard.revoke(); await next();
  const newer = provider(second); guard.bind(newer, second, 'solflare');
  wait.resolve(); await logout;
  assert.equal(requests, 0); assert.equal(calls.clears, 1, 'newly verified session reopens clean views');
  assert.equal(guard.blocked, false); assert.equal(newer.listenerCount('disconnect'), 1);
  assert.deepEqual(calls.notices, ['invalidating']); guard.stop();
});

test('delayed old logout completion does not remove a newer provider binding or broadcast stale logout', async () => {
  const wait = deferred(), { guard, calls } = harness(() => wait.promise);
  guard.bind(provider(first), first, 'phantom'); const logout = guard.revoke(); await next();
  const newer = provider(second); guard.bind(newer, second, 'solflare');
  const cleared = calls.clears; wait.resolve(); await logout;
  assert.equal(calls.clears, cleared); assert.equal(newer.listenerCount('disconnect'), 1);
  assert.equal(calls.notices.includes('logout'), false); guard.stop();
});

test('cookie-changing requests serialize, recover after failures, and use the same cross-tab Web Lock', async () => {
  const wait = deferred(), order = [], locks = { request: async (name, work) => { order.push(name); return work(); } };
  const logout = serializeWalletMutation(async () => { order.push('logout:start'); await wait.promise; order.push('logout:end'); }, locks);
  const signin = serializeWalletMutation(async () => { order.push('verify'); }, locks);
  await next(); assert.deepEqual(order, ['pot-wallet-session-mutation', 'logout:start']);
  wait.resolve(); await Promise.all([logout, signin]);
  assert.deepEqual(order, ['pot-wallet-session-mutation', 'logout:start', 'logout:end', 'pot-wallet-session-mutation', 'verify']);
  await assert.rejects(serializeWalletMutation(async () => { throw Error('failure'); }, locks));
  assert.equal(await serializeWalletMutation(async () => 'recovered', locks), 'recovered');
});

test('cross-tab revocation clears old views without issuing a second server logout', async () => {
  const { guard, calls } = harness(), wallet = provider(first);
  guard.bind(wallet, first, 'phantom'); guard.external('invalidating');
  assert.equal(guard.blocked, true); assert.equal(wallet.listenerCount('disconnect'), 0);
  guard.external('logout-error'); assert.equal(calls.errors.length, 1);
  guard.external('logout'); assert.equal(guard.blocked, false); assert.equal(calls.clears, 1);
  assert.equal(calls.logouts, 0); assert.deepEqual(calls.notices, []); guard.stop();
});

test('simultaneous disconnects in two tabs cannot cancel both revocations and leave their views blocked', async () => {
  const waits = [deferred(), deferred()], requests = [0, 0];
  const sides = waits.map((wait, i) => harness(async valid => { await wait.promise; if (valid()) requests[i]++; }));
  sides.forEach(({ guard }) => guard.bind(provider(first), first, 'phantom'));
  const pending = sides.map(({ guard }) => guard.revoke());
  sides.forEach(({ guard }) => guard.external('invalidating'));
  waits[0].resolve(); await pending[0];
  assert.equal(requests[0], 1); sides[1].guard.external('logout');
  waits[1].resolve(); await pending[1];
  assert.equal(requests[1], 0);
  for (const { guard } of sides) { assert.equal(guard.blocked, false); guard.stop(); }
});

test('a superseded logout cannot suppress disconnect handling for a newly verified session', async () => {
  const old = deferred(), fresh = deferred(); let count = 0;
  const { guard, calls } = harness(async valid => { const run = ++count; await (run === 1 ? old.promise : fresh.promise); return valid(); });
  guard.bind(provider(first), first, 'phantom'); const oldAttempt = guard.revoke(); await next();
  const nextWallet = provider(second); guard.bind(nextWallet, second, 'solflare');
  nextWallet.emit('disconnect'); const freshAttempt = guard.pending; await next();
  assert.notEqual(freshAttempt, oldAttempt); assert.equal(calls.logouts, 2); assert.equal(guard.blocked, true);
  old.resolve(); await oldAttempt; assert.equal(guard.blocked, true);
  fresh.resolve(); await freshAttempt; assert.equal(guard.blocked, false); guard.stop();
});

test('a delayed verify notice for the invalidated session cannot cancel its logout or reopen a failed sign-out', async () => {
  for (const fail of [false, true]) {
    let revision = 'session-before-change', requests = 0;
    const wait = deferred(), { guard, calls } = harness(async valid => {
      await wait.promise;
      if (!valid()) return { superseded: true };
      requests++;
      if (fail) throw Error('network');
      revision = 'logged-out'; return { revision };
    }, () => revision);
    guard.bind(provider(first), first, 'phantom'); const pending = guard.revoke();
    guard.external('verify', 'session-before-change');
    assert.equal(guard.blocked, true); assert.equal(calls.clears, 0);
    wait.resolve(); await pending; assert.equal(requests, 1);
    if (fail) {
      guard.external('verify', 'session-before-change');
      assert.equal(guard.blocked, true); assert.equal(calls.clears, 0); assert.equal(calls.errors.length, 1);
    } else assert.equal(guard.blocked, false);
    guard.stop();
  }
});

test('a newer committed sign-in cancels an older queued logout even before its cross-tab notice is delivered', async () => {
  for (const noticeArrivesFirst of [false, true]) {
    let revision = 'old-session', requests = 0;
    const wait = deferred(), { guard, calls } = harness(async valid => {
      await wait.promise;
      if (!valid()) return { superseded: true };
      requests++; return { revision: 'logged-out' };
    }, () => revision);
    guard.bind(provider(first), first, 'phantom'); const pending = guard.revoke();
    // A successful verify holding the mutation lock commits before logout can
    // enter it. The storage event itself may arrive before or after this check.
    revision = 'new-session';
    if (noticeArrivesFirst) guard.external('verify', 'new-session');
    guard.external('verify', 'old-session');
    wait.resolve(); await pending;
    assert.equal(requests, 0); assert.equal(guard.blocked, false); assert.equal(calls.refreshes, 1);
    assert.deepEqual(calls.notices, ['invalidating'], 'no stale logout completion is broadcast');
    guard.external('logout', 'old-session'); assert.equal(calls.clears, 1, 'old logout notices cannot clear the new view');
    guard.stop();
  }
});

test('a failed compensation for a newer session keeps views blocked when the old queued logout is skipped', async () => {
  let revision = 'old-session', requests = 0;
  const wait = deferred(), { guard, calls } = harness(async valid => {
    await wait.promise;
    if (!valid()) return { superseded: true };
    requests++; revision = 'logged-out'; return { revision };
  }, () => revision);
  guard.bind(provider(first), first, 'phantom'); const oldAttempt = guard.revoke();
  revision = 'new-session';
  guard.external('invalidating', revision); guard.external('logout-error', revision);
  wait.resolve(); await oldAttempt;
  assert.equal(requests, 0); assert.equal(guard.blocked, true);
  assert.equal(calls.clears, 0); assert.equal(calls.refreshes, 0); assert.equal(calls.errors.length, 1);
  await guard.revoke();
  assert.equal(requests, 1); assert.equal(guard.blocked, false); guard.stop();
});

test('restored mismatched provider is revoked while an absent provider is never invented', async () => {
  const { guard, calls } = harness();
  assert.deepEqual(walletProviders({}), []);
  const wallet = provider(second);
  const legacy = new EventTarget();
  legacy.phantom = { solana: wallet }; legacy.solana = wallet;
  assert.equal(walletProviders(legacy).length, 0, 'injected phantom and window.solana are not a second discovery path');
  guard.bind(wallet, first, 'phantom'); await next(); assert.equal(calls.logouts, 1);
  assert.equal(providerAddress({ get publicKey() { throw Error('unavailable'); } }), null); guard.stop();
});

test('a scan payment approval pauses restore, revocation, clearing, and remount', async () => {
  const { guard, calls } = harness(), wallet = provider(first);
  guard.bind(wallet, first, 'phantom');
  setWalletPaymentApproving(true);
  try {
    wallet.emit('accountChanged', { toString: () => second });
    wallet.emit('disconnect');
    guard.revoke();
    guard.clear();
    guard.external('invalidating');
    guard.external('logout');
    guard.external('verify');
    const other = provider(second);
    guard.bind(other, second, 'solflare');
    assert.equal(calls.logouts, 0);
    assert.equal(calls.blocks, 0);
    assert.equal(calls.clears, 0);
    assert.equal(calls.refreshes, 0);
    assert.equal(guard.blocked, false);
    assert.equal(wallet.listenerCount('disconnect'), 1);
    assert.equal(other.listenerCount('disconnect'), 0);
  } finally { setWalletPaymentApproving(false); }
  await next();
  assert.equal(calls.logouts, 0);
  assert.equal(calls.clears, 0);
  assert.equal(guard.blocked, false);
  wallet.emit('disconnect');
  await next();
  assert.equal(calls.logouts, 1);
  assert.equal(calls.clears, 1);
  guard.stop();
});

test('a Phantom disconnect does not drop the dev wallet while that same key is still connected', async () => {
  const { guard, calls } = harness(), wallet = provider(first);
  wallet.isConnected = true;
  guard.bind(wallet, first, 'phantom');
  wallet.emit('disconnect');
  wallet.emit('accountChanged', { toString: () => first });
  await next();
  assert.equal(calls.logouts, 0);
  assert.equal(guard.blocked, false);
  wallet.isConnected = false;
  wallet.publicKey = null;
  wallet.emit('disconnect');
  await next();
  assert.equal(calls.logouts, 1);
  assert.equal(calls.clears, 1);
  guard.stop();
});

test('unmount during logout removes listeners and never calls an unmounted UI', async () => {
  const wait = deferred(), { guard, calls } = harness(() => wait.promise), wallet = provider(first);
  guard.bind(wallet, first, 'phantom'); const logout = guard.revoke(); await next(); guard.stop();
  wait.resolve(); await logout;
  assert.equal(calls.clears, 0); assert.equal(calls.errors.length, 0); assert.deepEqual(calls.notices, ['invalidating']);
});
