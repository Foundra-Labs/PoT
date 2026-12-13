export const scanTools={token:'Token investigator',wallet:'Wallet investigator',ranked:'Ranked Solana scan'};
export const entryNames={lookup:'Lookup form',link:'Direct case link',related:'Related case',fallback:'Direct Solana read',ranked:'New ranked scan',recovery:'Recover ranked scan'};
export const outcomes={complete:'Report opened',empty:'Insufficient market data to rank',choice:'Wallet selection needed',input:'Input could not be resolved',missing:'No matching result',access:'Sign-in or access needed',limited:'Rate limit',busy:'Another operation in progress',timeout:'Request timed out',service:'Service unavailable',other:'Other error'};

export function scanProblem(error,stage='report'){
  const status=error?.status;
  if(error?.name==='TimeoutError'||status===408||status===504)return 'timeout';
  if(status===409)return Array.isArray(error?.choices)&&error.choices.length?'choice':'busy';
  if(status===401||status===402||status===403)return 'access';
  if(status===429)return 'limited';
  if(status===404)return 'missing';
  if(stage==='resolve'&&(status===400||status===422))return 'input';
  if(status>=500||error instanceof TypeError)return 'service';
  return 'other';
}

export function rankedOutcome(rows){
  const hasResults=rows.some(row=>!row?.error&&(row?.tokens?.length||Object.values(row?.windows||{}).some(board=>board?.rows?.length)));
  if(hasResults)return 'complete';
  return rows.some(row=>row?.windows&&!row.partial)?'empty':'service';
}

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const known=(choices,v)=>typeof v==='string'&&Object.hasOwn(choices,v);
export function validScanAttempt(e){
  if(!e||Object.keys(e).length!==6||e.kind!=='scanAttempt'||typeof e.id!=='string'||!uuid.test(e.id)||!known(scanTools,e.tool)||!known(entryNames,e.entry))return false;
  if((e.tool==='ranked')!==(e.entry==='ranked'||e.entry==='recovery')||(e.entry==='fallback'&&e.tool!=='wallet'))return false;
  if(e.outcome==='start')return e.elapsed===null;
  return known(outcomes,e.outcome)&&Number.isSafeInteger(e.elapsed)&&e.elapsed>=0&&e.elapsed<=86400000;
}
