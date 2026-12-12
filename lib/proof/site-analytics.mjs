import {pages,actions,sources,searchSources} from './activity-labels.mjs';

import {scanAttemptReport} from './scan-attempt-store.mjs';

const day=86400000, perPage=25;
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields=new Set(['id','browser','visit','page','kind','source','previous']);
const known=(obj,key)=>typeof key==='string'&&Object.hasOwn(obj,key);
export function validActivity(e){
  if(!e||typeof e!=='object'||Object.keys(e).length!==fields.size||Object.keys(e).some(k=>!fields.has(k)))return false;
  if(![e.id,e.browser,e.visit].every(id=>typeof id==='string'&&idPattern.test(id))||!known(pages,e.page))return false;
  if(e.kind==='page')return e.previous===null?known(sources,e.source):known(pages,e.previous)&&e.source===null;
  return known(actions,e.kind)&&e.page===(e.kind==='tokenOverview'?'overview':'terminal')&&e.source===null&&e.previous===null;
}
export async function acceptActivity(store,e,now=Date.now()){
  if(!validActivity(e))throw Error('Invalid site activity');
  await store.db.batch([
    store.db.prepare('INSERT OR IGNORE INTO site_activity(id,recorded_at,browser,visit,page,kind,previous,source) VALUES(?,?,?,?,?,?,?,?)').bind(e.id,now,e.browser,e.visit,e.page,e.kind,e.previous,e.source),
    store.db.prepare('DELETE FROM site_activity WHERE id IN (SELECT id FROM site_activity WHERE recorded_at<? ORDER BY recorded_at LIMIT 64)').bind(now-30*day),
    store.db.prepare("DELETE FROM system_state WHERE key IN (SELECT key FROM system_state WHERE key>='auth-rate:v1:site-activity:' AND key<? LIMIT 8)").bind('auth-rate:v1:site-activity:'+new Date(now-day).toISOString().slice(0,10)),
  ]);
}
export async function activityReport(store, params, now=Date.now()){
  const days=[1,7,30].includes(Number(params.get('days')))?Number(params.get('days')):7;
  const offsetPage=Math.max(1,Math.min(1000000,Math.floor(Number(params.get('walletPage')))||1));
  const cutoff=now-days*day, from=' FROM site_activity WHERE recorded_at BETWEEN ? AND ? ';
  const pageViews=from+"AND kind='page' ";
  const all=(sql,...extra)=>store.all(sql,cutoff,now,...extra);
  const [totals,top,edges,entries,channels,organic,features,visitors,walletCount,nativeDaily,trend,lastScreens,scans]=await Promise.all([
    store.first('SELECT COUNT(*) views,COUNT(DISTINCT visit) visits,COUNT(DISTINCT browser) browsers'+pageViews,cutoff,now),
    all('SELECT page,COUNT(*) n,COUNT(DISTINCT browser) reach'+pageViews+'GROUP BY page ORDER BY n DESC,page LIMIT 30'),
    all('SELECT previous,page,COUNT(*) n'+pageViews+'AND previous IS NOT NULL AND previous<>page GROUP BY previous,page ORDER BY n DESC,previous,page LIMIT 15'),
    all('SELECT page,COUNT(*) n'+pageViews+'AND source IS NOT NULL GROUP BY page ORDER BY n DESC,page LIMIT 15'),
    all('SELECT source,COUNT(*) n'+pageViews+'AND source IS NOT NULL GROUP BY source ORDER BY n DESC,source'),
    all('SELECT source,page,COUNT(*) n'+pageViews+'AND source IN ('+Object.keys(searchSources).map(()=>'?').join(',')+') GROUP BY source,page ORDER BY n DESC,source,page LIMIT 25',...Object.keys(searchSources)),
    all('SELECT kind,COUNT(*) n,COUNT(DISTINCT browser) reach'+from+"AND kind<>'page' GROUP BY kind ORDER BY n DESC,kind"),
    all('SELECT page,lastSeen,views,visits FROM (SELECT page,recorded_at lastSeen,count(*) OVER(PARTITION BY browser) views,row_number() OVER(PARTITION BY browser ORDER BY recorded_at DESC,id DESC) rn,browser'+pageViews+') latest JOIN (SELECT browser,count(DISTINCT visit) visits'+pageViews+'GROUP BY browser) counts USING(browser) WHERE rn=1 ORDER BY lastSeen DESC,browser LIMIT 25',cutoff,now),
    store.first("SELECT count(*) n FROM system_state WHERE key>='account:wallet:' AND key<'account:wallet;'"),
    store.first("SELECT coalesce(sum(CAST(value_json AS INTEGER)),0) n FROM system_state WHERE key BETWEEN ? AND ?",
      'native-analytics:daily:'+new Date(now-(days-1)*day).toISOString().slice(0,10),'native-analytics:daily:'+new Date(now).toISOString().slice(0,10)),
    all("SELECT strftime('%Y-%m-%d',recorded_at/1000,'unixepoch') date,count(*) views,count(DISTINCT visit) visits,count(DISTINCT browser) browsers"+pageViews+"GROUP BY date ORDER BY date DESC"),
    all('SELECT page,COUNT(*) n FROM (SELECT page,recorded_at,row_number() OVER(PARTITION BY visit ORDER BY recorded_at DESC,id DESC) rn'+from+') WHERE rn=1 AND recorded_at<=? GROUP BY page ORDER BY n DESC,page LIMIT 15',now-30*60000),
    scanAttemptReport(store,cutoff,now),
  ]);
  const walletPages=Math.max(1,Math.ceil(walletCount.n/perPage)),walletPage=Math.min(walletPages,offsetPage);
  const wallets=await store.all(`WITH sessions AS (SELECT json_extract(value_json,'$.address') address,
    max(json_extract(value_json,'$.verifiedAt')) latest,max(json_extract(value_json,'$.expires')) expires
    FROM system_state WHERE key>='session:' AND key<'session;' GROUP BY address)
    SELECT substr(w.key,16) address,w.updated_at linkedAt,coalesce(CAST(last.value_json AS INTEGER),s.latest) lastVerified,
    CASE WHEN s.expires>? THEN 1 ELSE 0 END signedIn FROM system_state w
    LEFT JOIN sessions s ON s.address=substr(w.key,16)
    LEFT JOIN system_state last ON last.key='wallet-signin:'||substr(w.key,16)
    WHERE w.key>='account:wallet:' AND w.key<'account:wallet;'
    ORDER BY coalesce(CAST(last.value_json AS INTEGER),s.latest,unixepoch(w.updated_at)*1000) DESC,address LIMIT ? OFFSET ?`,now,perPage,(walletPage-1)*perPage);
  return {days,asOf:now,scans,nativeDaily:nativeDaily.n,trend,lastScreens,totals,top,edges,entries,channels,organic,features,visitors,walletCount:walletCount.n,wallets,walletPage,walletPages};
}
