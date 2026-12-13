// Current, exact-pool evidence only. Unknown evidence is never an automatic exclusion.
const fresh=(seconds, now)=>typeof seconds==='number'&&Number.isFinite(seconds)&&seconds>0&&seconds<=now&&now-seconds<=180;
const address=(network,value)=>typeof value!=='string'?'':network==='solana'?value:value.toLowerCase();
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const rankedSetupKey=({network,mint,pool})=>[network,address(network,mint),address(network,pool)].join(':');

export function rankedRiskHref(row, reportId) {
  if (!uuid.test(reportId||'') || !row?.mint || !row?.pool) return null;
  const params=new URLSearchParams({network:row.network,mint:row.mint,pool:row.pool,scan:reportId});
  if(Number.isFinite(row.createdAt)&&row.createdAt>0)params.set('createdAt',String(row.createdAt));
  return '/api/setup-risk?'+params.toString();
}
export function matchesRankedRisk(report,row) {
  return Boolean(report?.target?.mint&&report?.target?.pool&&rankedSetupKey(report.target)===rankedSetupKey(row)&&Array.isArray(report.checks));
}

export function verifiedAvoidReasons(report,row,now) {
  if (!matchesRankedRisk(report,row)||!fresh(report.checkedAt,now)) return [];
  return report.checks.filter(check=>check?.level==='avoid'&&typeof check.title==='string'&&typeof check.detail==='string'&&
    // A historical opening read may be useful evidence, but cannot auto-hide on its own.
    !['Curve bought out at launch','Early-buyer concentration','Opening-buy cluster','Same-block selling'].includes(check.title)&&
    Array.isArray(report.sources)&&report.sources.some(source=>source?.name===check.source&&source.status==='available'&&
      source.freshness==='current'&&fresh(source.checkedAt,now)&&fresh(source.sourceAsOf,now)));
}
