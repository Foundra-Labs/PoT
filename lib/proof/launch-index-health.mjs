const staleAfterMs = 15 * 60 * 1000;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Read the existing index runs and Pump sample without making RPC calls. */
export async function readLaunchIndexHealth(store, { samplingConfigured, nowMs = Date.now() }) {
  const [latestRun, lastSuccess, cursor] = await Promise.all([
    store.first(`SELECT started_at,finished_at,status,metrics_json FROM automation_runs
      WHERE kind='index-tick' ORDER BY started_at DESC LIMIT 1`),
    store.first(`SELECT finished_at FROM automation_runs
      WHERE kind='index-tick' AND status='succeeded' AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`),
    store.getState('pump-create-cursor'),
  ]);

  let metrics = null;
  if (latestRun?.finished_at) {
    try { metrics = JSON.parse(latestRun.metrics_json); } catch { /* Older runs may have no usable metrics. */ }
  }
  const ageMs = nowMs - Date.parse(cursor?.updatedAt);
  const oldestSlot = count(cursor?.oldestSlot);
  const newestSlot = count(cursor?.newestSlot);
  const sampled = count(cursor?.sampled);
  const sample = cursor?.state === 'sampled' && ageMs >= 0 && sampled !== null && sampled > 0 &&
    oldestSlot !== null && newestSlot !== null && oldestSlot <= newestSlot ? {
      at: cursor.updatedAt, ageMinutes: Math.floor(ageMs / 60_000), oldestSlot, newestSlot, sampled,
      queued: count(cursor.queued),
    } : null;

  return {
    latestRun: latestRun ? {
      started_at: latestRun.started_at, finished_at: latestRun.finished_at, status: latestRun.status,
    } : null,
    lastSucceededAt: lastSuccess?.finished_at ?? null,
    launchesIndexed: count(metrics?.indexed),
    runFailures: count(metrics?.failed),
    runWarnings: Array.isArray(metrics?.errors) ? metrics.errors.length : null,
    sample,
    sampleStatus: !samplingConfigured ? 'off' : !sample ? 'awaiting' : ageMs >= staleAfterMs ? 'stale' : 'recent',
  };
}
