import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { clientRateIdentity } from '../lib/proof/request-security.mjs';
import { sha256 } from '../lib/proof/store.mjs';
import { PROMO_GLOBAL, PROMO_PER_DAY_DEFAULT, promoDecision, promoEnabled, promoMessage, promoPayments, promoPerDay, promoRemainingText, promoVisitorId, promoWithoutRawIps, readPromo, takePromoSlot } from '../lib/proof/promo-scans.mjs';

const day = '2026-12-02';

test('each visitor gets three free health checks, then a pricing offer, while the scanner stays free', () => {
  assert.equal(promoEnabled({ POT_PROMO_FREE_SCANS: '1' }), true);
  assert.equal(promoEnabled({}), false);
  assert.equal(promoPerDay({}), PROMO_PER_DAY_DEFAULT);
  assert.equal(promoPerDay({ POT_PROMO_FREE_SCANS_PER_DAY: '5' }), 5);
  assert.equal(promoPerDay({ POT_PROMO_FREE_SCANS_PER_DAY: '0' }), 3);
  let state = null;
  for (let i = 0; i < 3; i++) {
    const next = takePromoSlot(state, { day, ip: 'ip-a', wallet: '', perDay: 3, payments: true });
    assert.equal(next.allow, true);
    assert.equal(next.remaining, 2 - i);
    state = next.state;
  }
  const blocked = takePromoSlot(state, { day, ip: 'ip-a', wallet: '', perDay: 3, payments: true });
  assert.equal(blocked.allow, false);
  assert.match(blocked.message, /used up for today/);
  assert.match(blocked.message, /credits or a Pro pass/);
  assert.equal(blocked.href, '/pricing');
  assert.equal(promoPayments({ POT_DEMO: '1' }), true);
  assert.equal(takePromoSlot(state, { day, ip: 'ip-a', wallet: '', perDay: 3, payments: promoPayments({ POT_DEMO: '1' }) }).href, '/pricing');
  const priced = takePromoSlot(state, { day, ip: 'ip-a', wallet: '', perDay: 3, payments: false });
  assert.match(priced.message, /credits or a Pro pass/);
  assert.equal(priced.href, '/pricing');
  assert.equal(takePromoSlot(state, { day, ip: 'ip-a', wallet: 'wallet-a', perDay: 3, payments: true }).allow, false);
  const freshWallet = takePromoSlot(null, { day, ip: 'ip-b', wallet: 'wallet-b', perDay: 3, payments: true });
  assert.equal(freshWallet.allow, true);
  state = { day, total: 1, ips: { 'ip-c': 1 }, wallets: { 'wallet-c': 3 } };
  assert.equal(readPromo(state, { day, ip: 'ip-c', wallet: 'wallet-c', perDay: 3, payments: true }).allow, false);
  state = { day, total: PROMO_GLOBAL, ips: {}, wallets: {} };
  assert.equal(takePromoSlot(state, { day, ip: 'fresh', wallet: '', perDay: 3, payments: true }).allow, false);
  assert.equal(takePromoSlot(state, { day: '2026-12-03', ip: 'fresh', wallet: '', perDay: 3, payments: true }).allow, true);
  assert.equal(promoRemainingText(2), '2 health checks left today');
  assert.equal(promoRemainingText(1), '1 health check left today');
  const scanner = readFileSync(new URL('../app/api/early-scanner/route.ts', import.meta.url), 'utf8');
  assert.equal(scanner.includes('takePromoSlot'), false);
});

test('the free-check counter stores the same salted hash as the rate limiter', async () => {
  const env = { POT_RATE_SALT: 'rate-salt-value-16' };
  const ip = '203.0.113.9';
  const id = await promoVisitorId(ip, env);
  assert.equal(id, await sha256(env.POT_RATE_SALT + '\n' + clientRateIdentity(ip)));
  assert.equal(await promoVisitorId('::ffff:203.0.113.9', env), id);
  assert.notEqual(await promoVisitorId(ip, { POT_RATE_SALT: 'other-salt-value-16' }), id);
  await assert.rejects(() => promoVisitorId(ip, {}), error => error.status === 503);
  const day = '2026-12-06';
  const prior = { day, total: 4, ips: { '203.0.113.9': 3, [id]: 1 }, wallets: { wallet: 2 } };
  const cleaned = promoWithoutRawIps(prior);
  assert.equal(cleaned.total, 4);
  assert.equal(cleaned.ips['203.0.113.9'], undefined);
  assert.equal(cleaned.ips[id], 1);
  const first = await promoDecision(cleaned, { day, ip, wallet: '', perDay: 3, payments: true, env });
  assert.equal(first.allow, true);
  assert.equal(JSON.stringify(first.state).includes(ip), false);
  assert.equal(first.state.ips[id], 2);
  assert.equal(first.state.total, 5);
  const second = await promoDecision(first.state, { day, ip, wallet: '', perDay: 3, payments: true, env });
  assert.equal(second.allow, true);
  assert.equal(second.state.ips[id], 3);
  const blocked = await promoDecision(second.state, { day, ip, wallet: '', perDay: 3, payments: true, env });
  assert.equal(blocked.allow, false);
  assert.equal(blocked.write, false);
});
