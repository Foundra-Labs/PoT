import assert from 'node:assert/strict';
import test from 'node:test';
import {scheduleRegistration} from '../lib/proof/operations-state.mjs';
import {readLaunchIndexHealth} from '../lib/proof/launch-index-health.mjs';
import {EvidenceStore} from '../lib/proof/store.mjs';
import {sqliteAdapter} from '../services/sqlite.mjs';

test('recorded enabled or paused schedules never claim current scheduler status',()=>{
  for(const enabled of [true,false]){
    const result=scheduleRegistration({id:'existing-task',enabled,recordedAt:'2026-11-05T21:10:16.460Z',schedule:'BEGIN:VEVENT\nEND:VEVENT',timezone:'America/Anchorage'});
    assert.equal(result.registered,true);
    assert.equal(result.currentStatus,'unverified');
    assert.equal(result.recordedEnabled,enabled);
    assert.equal(result.enabled,undefined);
    assert.equal(result.recordedAt,'2026-11-05T21:10:16.460Z');
  }
});

test('missing or malformed schedule registration stays unknown without inventing a schedule',()=>{
  for(const value of [null,undefined,[],{},'enabled']){
    const result=scheduleRegistration(value);
    assert.equal(result.registered,false);
    assert.equal(result.currentStatus,'unverified');
    assert.equal(result.recordedEnabled,null);
    assert.equal(result.recordedAt,null);
  }
  const invalid=scheduleRegistration({id:'task',enabled:'true',recordedAt:'not-a-date'});
  assert.equal(invalid.recordedEnabled,null);
  assert.equal(invalid.recordedAt,null);
});

test('index health keeps missing and in-progress runs distinct from completed runs with zero launches', async t => {
  const db = sqliteAdapter();
  t.after(() => db.database.close());
  db.database.exec(`CREATE TABLE automation_runs(kind TEXT, started_at TEXT, finished_at TEXT, status TEXT, metrics_json TEXT);
    CREATE TABLE system_state(key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  const store = new EvidenceStore(db);
  const observedAt = '2026-12-11T23:18:00.000Z';
  const time = Date.parse(observedAt);
  const read = nowMs => readLaunchIndexHealth(store, { samplingConfigured: true, nowMs });
  assert.equal((await read(time)).sampleStatus, 'awaiting');
  const insert = db.database.prepare('INSERT INTO automation_runs VALUES(?,?,?,?,?)');
  insert.run('index-tick', observedAt, observedAt, 'succeeded', '{"indexed":0,"failed":0}');
  insert.run('other-kind', '2026-12-11T23:19:00.000Z', '2026-12-11T23:19:01.000Z', 'succeeded', '{"indexed":8}');
  assert.equal((await read(time + 60_000)).launchesIndexed, 0);

  insert.run('index-tick', '2026-12-11T23:20:00.000Z', null, 'running', '{}');
  const running = await read(time + 2 * 60_000);
  assert.equal(running.latestRun.status, 'running');
  assert.equal(running.lastSucceededAt, observedAt);
  assert.equal(running.launchesIndexed, null);
  await store.putState('pump-create-cursor', {
    state: 'sampled', updatedAt: observedAt, oldestSlot: 123, newestSlot: 134, sampled: 5, queued: 0,
  });
  assert.equal((await read(time - 1)).sample, null);
  assert.equal((await read(time + 15 * 60_000 - 1)).sampleStatus, 'recent');
  const stale = await read(time + 15 * 60_000);
  assert.equal(stale.sampleStatus, 'stale');
  assert.equal(stale.sample.ageMinutes, 15);
  assert.equal(stale.sample.queued, 0);
});
