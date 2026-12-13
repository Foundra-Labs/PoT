// Rank a copy of the currently available rows; null, undefined and non-finite
// numbers always follow known values, in either direction. Preserve original
// order for ties so a display sort never alters the underlying ranking/sample.
/** @template T @param {readonly T[]} rows @param {(row:T)=>string|number|null|undefined} read @param {'asc'|'desc'} [direction] @returns {T[]} */
export function sortKnown(rows, read, direction='desc') {
  const known=value=>typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&value.trim().length>0;
  const sign=direction==='asc'?1:-1;
  return rows.map((row,index)=>({row,index,value:read(row)})).sort((a,b)=>{
    const left=known(a.value),right=known(b.value);
    if(left!==right)return left?-1:1;
    if(!left)return a.index-b.index;
    const order=typeof a.value==='number'&&typeof b.value==='number'
      ?a.value-b.value:String(a.value).localeCompare(String(b.value),undefined,{sensitivity:'base',numeric:true});
    return order*sign||a.index-b.index;
  }).map(({row})=>row);
}
export const reportedCount=(first,second)=>Number.isSafeInteger(first)&&first>=0&&Number.isSafeInteger(second)&&second>=0
  ?first+second:null;
export const reportedRate=(part,total)=>Number.isSafeInteger(part)&&part>=0&&Number.isSafeInteger(total)&&total>0&&part<=total
  ?part/total:null;
