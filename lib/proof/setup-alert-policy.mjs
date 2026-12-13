import { liveScanNetworks,isLiveScanNetwork } from './live-networks.mjs';
export const alertChains=liveScanNetworks;
export function liveAlertPreferences(state){
  const chains=Array.isArray(state?.chains)?state.chains.filter(isLiveScanNetwork):[];
  return {...state,chains,enabled:chains.length>0&&state.enabled===true,push:chains.length>0&&state.push===true,
    unavailable:Array.isArray(state.unavailable)?state.unavailable.filter(isLiveScanNetwork):[],
    pending:Array.isArray(state.pending)?state.pending.filter(item=>isLiveScanNetwork(item?.chain)):[]};
}
export function validAlertSettings(value){
  return Number.isInteger(value.threshold)&&value.threshold>=1&&value.threshold<=100&&
    Array.isArray(value.chains)&&value.chains.length>=1&&value.chains.length<=3&&
    new Set(value.chains).size===value.chains.length&&value.chains.every(c=>alertChains.includes(c))&&
    typeof value.enabled==='boolean'&&typeof value.push==='boolean';
}
export function newMatches(feed,chain,prefs,seen,now){
  if(!prefs.enabled||!prefs.chains.includes(chain)||!Number.isFinite(feed.checkedAt)||
     Math.abs(now/1000-feed.checkedAt)>180)return [];
  const result=[];
  for(const t of feed.tokens){
    const score=t.rank?.score,id=chain+':'+t.mint;
    if(!Number.isInteger(score)||score<prefs.threshold||score>100||seen[id]||!t.pool)continue;
    seen[id]=now;
    result.push({id,chain,mint:t.mint,pool:t.pool,name:t.symbol||t.name||t.mint.slice(0,8),score,at:feed.checkedAt*1000});
  }
  return result.sort((a,b)=>b.score-a.score);
}
