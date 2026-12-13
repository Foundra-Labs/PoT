import assert from 'node:assert/strict';
import test from 'node:test';
import { LAUNCH_REPORTS_KEY, TERMINAL_CASES_KEY, caseShelf, reopenDeviceCase, readLaunchReports, readTerminalCases } from '../lib/proof/saved-research.ts';

const address = 'So11111111111111111111111111111111111111112';
const terminal = {
  id: 'saved-case', kind: 'token', address, title: 'Saved token', generatedAt: '2026-11-16T20:00:00Z',
  events: [], positions: [], note: 'User note', filters: { enabled: ['buy'] },
};
const launch = {
  id: 'saved-launch', version: '0.1', mode: 'live', address, name: 'Saved launch',
  actors: [], receipts: [], holders: [], coverage: [], warnings: [],
};

test('existing saved research retains evidence and preferences while ignoring examples and malformed entries', () => {
  const stored = new Map([
    [TERMINAL_CASES_KEY, JSON.stringify([terminal, { ...terminal, example: true }, { ...terminal, address: 'broken' }])],
    [LAUNCH_REPORTS_KEY, JSON.stringify([launch, { ...launch, mode: 'demo' }, null])],
  ]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => stored.get(key) } });
  assert.deepEqual(readTerminalCases(), [terminal]);
  assert.deepEqual(readLaunchReports(), [launch]);
  stored.set(TERMINAL_CASES_KEY, '{');
  stored.set(LAUNCH_REPORTS_KEY, '{}');
  assert.deepEqual(readTerminalCases(), []);
  assert.deepEqual(readLaunchReports(), []);
});

test('retired preset is removed from saved storage without removing genuine scans of the same address', () => {
  const userScan = { ...terminal, id: 'user-current-scan', note: 'My own investigation' };
  const stored = new Map([[TERMINAL_CASES_KEY, JSON.stringify([
    { ...terminal, id: 'POT-474363439-20', historical: true },
    { ...terminal, id: 'other-preset', example: true }, userScan,
  ])]]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value),
  } });
  assert.deepEqual(readTerminalCases(), [userScan]);
  assert.deepEqual(JSON.parse(stored.get(TERMINAL_CASES_KEY)), [userScan]);
});

test('guest saves reopen on the device, wallet shelves stay scoped and older exact bookmarks still resolve',()=>{
  const guest=caseShelf('',false), alice=caseShelf('alice',true), bob=caseShelf('bob',false);
  const rows=new Map([[guest.primary,JSON.stringify([terminal])],[alice.primary,JSON.stringify([{...terminal,note:'personal'}])],
    [TERMINAL_CASES_KEY,JSON.stringify([{...terminal,id:'older'}])]]);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:key=>rows.get(key)}});
  assert.equal(reopenDeviceCase(guest,terminal,terminal.id,'guest').note,'User note');
  assert.equal(reopenDeviceCase(alice,terminal,terminal.id,'wallet').note,'personal');
  assert.equal(reopenDeviceCase(bob,terminal,terminal.id,'wallet'),undefined);
  assert.equal(reopenDeviceCase(bob,terminal,'older','legacy'),undefined);
  assert.equal(reopenDeviceCase(alice,terminal,terminal.id,'guest').note,'User note');
  assert.equal(reopenDeviceCase(alice,terminal,'older',null).id,'older');
});
