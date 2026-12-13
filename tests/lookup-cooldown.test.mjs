import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cachedReportOnCooldown, lookupCooldownWait } from '../lib/proof/lookup-cooldown.mjs';

test('the first token view retries a lookup cooldown without showing it', () => {
  const message = 'Please wait 30 seconds between fresh lookups. Recently cached reports remain available.';
  assert.equal(lookupCooldownWait(message), 30_000);
  assert.equal(lookupCooldownWait('Token history is unavailable for this mint.'), 0);
  assert.equal(lookupCooldownWait(''), 0);
  const terminal = readFileSync(new URL('../components/investigative-terminal.tsx', import.meta.url), 'utf8');
  const scan = terminal.slice(terminal.indexOf('async function scan'), terminal.indexOf('async function openDirectWallet'));
  assert.ok(scan.indexOf('lookupCooldownWait') < scan.indexOf('setError(message)'));
  assert.equal(scan.includes(message), false);
  const saved = { id: 'case-1' };
  const cooldown = Object.assign(new Error(message), { status: 429 });
  assert.equal(cachedReportOnCooldown(cooldown, saved), saved);
  assert.equal(cachedReportOnCooldown(Object.assign(new Error('down'), { status: 503 }), saved), null);
  assert.equal(cachedReportOnCooldown(cooldown, null), null);
  const route = readFileSync(new URL('../app/api/terminal/route.ts', import.meta.url), 'utf8');
  assert.match(route, /cachedReportOnCooldown\(error, await savedCase\(\)\)/);
});
