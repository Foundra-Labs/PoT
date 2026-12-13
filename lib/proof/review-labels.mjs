const uint = value =>
  typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) :
  Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;

/** Includes the token-account storage deposit without representing it as a fee. */
export function reviewedBuyOutflow(inputIncludingPlatformFee, networkFee, accountDeposit) {
  const entries=[inputIncludingPlatformFee,networkFee,accountDeposit].map(uint);
  if(entries.some(value=>value===null))return null;
  return entries.reduce((total,value)=>total+value,0n).toString();
}

export function nextDailyReset(day) {
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;
  const start=new Date(day+'T00:00:00.000Z');
  if(!Number.isFinite(start.getTime())||start.toISOString().slice(0,10)!==day)return null;
  return new Date(start.getTime()+86_400_000);
}
