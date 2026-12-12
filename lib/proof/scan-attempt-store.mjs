import {validScanAttempt} from './scan-attempt.mjs';
const day=86400000;
export async function saveScanAttempt(store,e,now=Date.now()){
  if(!validScanAttempt(e))throw Error('Invalid scan event');
  const start=e.outcome==='start';
  // Each side can arrive first. Retries preserve the original timestamp and outcome.
  const update=start?'started_at=excluded.started_at':'finished_at=excluded.finished_at,outcome=excluded.outcome,elapsed=excluded.elapsed';
  const missing=start?'started_at IS NULL':'finished_at IS NULL';
  await store.db.batch([
    store.db.prepare('INSERT INTO scan_attempts(id,tool,entry,observed_at,started_at,finished_at,outcome,elapsed) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET '+update+' WHERE tool=excluded.tool AND entry=excluded.entry AND '+missing)
      .bind(e.id,e.tool,e.entry,now,start?now:null,start?null:now,start?null:e.outcome,e.elapsed),
    store.db.prepare('DELETE FROM scan_attempts WHERE id IN (SELECT id FROM scan_attempts WHERE observed_at<? ORDER BY observed_at LIMIT 64)').bind(now-30*day),
  ]);
}
export async function scanAttemptReport(store,cutoff,now){
  const from=' FROM scan_attempts WHERE started_at BETWEEN ? AND ? ';
  const group=key=>'SELECT '+key+',COUNT(*) starts,COUNT(finished_at) finished,SUM(CASE WHEN outcome=\'complete\' THEN 1 ELSE 0 END) completed,AVG(CASE WHEN outcome=\'complete\' THEN elapsed END) averageMs'+from+'GROUP BY '+key+' ORDER BY starts DESC,'+key;
  const [tools,entries,issues]=await Promise.all([
    store.all(group('tool'),cutoff,now),store.all(group('entry'),cutoff,now),
    store.all("SELECT tool,outcome,COUNT(*) n"+from+"AND outcome<>'complete' GROUP BY tool,outcome ORDER BY n DESC,tool,outcome",cutoff,now),
  ]);
  return {tools,entries,issues};
}
