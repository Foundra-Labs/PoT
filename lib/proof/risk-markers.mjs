export const riskLabels={observed:'Observed',watch:'Watch',unknown:'Unknown',concern:'Concern'};
export const toneForRisk=level=>level==='observed'?'green':level==='concern'?'red':'yellow';
export const toneForSource=status=>status==='ok'?'green':'yellow';
export function riskCounts(checks){
  const counts={observed:0,watch:0,unknown:0,concern:0};
  for(const check of checks){
    const level=check?.level;
    counts[typeof level==='string'&&Object.hasOwn(counts,level)?level:'unknown']++;
  }
  return counts;
}
