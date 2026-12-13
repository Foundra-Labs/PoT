const daySeconds = 86_400;
const thresholds = { volume: 250_000, liquidity: 50_000 };
const nonnegative = n => Number.isFinite(n) && n >= 0;
const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b), i = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
};

export function launchConditions(rows, now) {
  const dated = rows.filter(r => Number.isFinite(r.createdAt) && r.createdAt > 0 && r.createdAt <= now);
  const recent = dated.filter(r => r.createdAt > now - daySeconds);
  const assessed = recent.filter(r => nonnegative(r.volume?.h24) && nonnegative(r.liquidity));
  const standout = assessed.filter(r => r.volume.h24 >= thresholds.volume && r.liquidity >= thresholds.liquidity)
    .sort((a,b) => b.volume.h24-a.volume.h24 || b.liquidity-a.liquidity || a.pool.localeCompare(b.pool));
  return { checkedAt:now, pools:rows.length, dated:dated.length, recent:recent.length, mints:new Set(recent.map(r=>r.mint)).size,
    assessed:assessed.length, significant:standout.length, thresholds, top:standout.slice(0,5).map(r=>({
      network:'solana', mint:r.mint, pool:r.pool, name:r.name?.slice(0,80) || null, symbol:r.symbol?.slice(0,24) || null,
      volume:r.volume.h24, liquidity:r.liquidity, createdAt:r.createdAt })) };
}

export function holderSample(mints, records, now) {
  const requested = new Set(mints), changes = new Map(), duplicate = new Set();
  for (const row of Array.isArray(records) ? records : []) {
    if (!requested.has(row?.id) || duplicate.has(row.id)) continue;
    const change = row.stats24h?.holderChange, updated = Date.parse(row.updatedAt)/1000;
    if (!Number.isFinite(change) || change < -100 || !Number.isFinite(updated) || updated < now-7200 || updated > now+5) continue;
    if (changes.has(row.id)) { changes.delete(row.id); duplicate.add(row.id); continue; }
    changes.set(row.id,change);
  }
  const values = [...changes.values()];
  return { attempted:requested.size, covered:values.length, up:values.filter(x=>x>0).length,
    down:values.filter(x=>x<0).length, flat:values.filter(x=>x===0).length, median:median(values) };
}

const system = '11111111111111111111111111111111';
const tokenOwners = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function sampledAccountCreations(blocks, now) {
  const accounts = new Map(), slots = new Set();
  let firstTime=Infinity, lastTime=0, incomplete=false;
  for (const {slot,block} of blocks) {
    if (!Number.isSafeInteger(slot) || slots.has(slot) || !Array.isArray(block?.transactions) ||
        !Number.isSafeInteger(block.blockTime) || block.blockTime < now-300 || block.blockTime > now+5) continue;
    let readable = false;
    for (const tx of block.transactions) {
      if (!tx?.meta || !Object.hasOwn(tx.meta,'err')) { incomplete=true; continue; }
      if (tx.meta.err !== null) continue;
      const instructions=tx.transaction?.message?.instructions;
      if (!Array.isArray(instructions)) { incomplete=true; continue; }
      readable = true;
      if (!Array.isArray(tx.meta.innerInstructions)) incomplete=true;
      for (const ix of instructions.concat((tx.meta.innerInstructions || []).flatMap(group=>group?.instructions||[]))) {
        if (ix?.programId !== system) continue;
        if (!ix.parsed) { incomplete=true; continue; }
        if (!['createAccount','createAccountWithSeed'].includes(ix.parsed.type)) continue;
        const info=ix.parsed.info;
        if (!address.test(info?.newAccount || '') || !address.test(info?.owner || '')) { incomplete=true; continue; }
        accounts.set(info.newAccount,accounts.get(info.newAccount) || tokenOwners.has(info.owner));
      }
    }
    if (!readable) continue;
    slots.add(slot); firstTime=Math.min(firstTime,block.blockTime); lastTime=Math.max(lastTime,block.blockTime);
  }
  if (!slots.size) return null;
  return { total:accounts.size, tokenOwned:[...accounts.values()].filter(Boolean).length, blocks:slots.size,
    firstSlot:Math.min(...slots), lastSlot:Math.max(...slots), firstTime,lastTime,incomplete };
}

const signedPercent = value => (value>0?'+':'') + value.toLocaleString('en-US',{maximumFractionDigits:2}) + '%';
export function conditionCards(conditions) {
  const {launches:l,holders:h,accounts:a}=conditions;
  const known=l.dated>0, assessed=l.assessed>0 || known && l.recent===0;
  return [
    {label:'New pairs observed · 24h',value:known?String(l.recent):'Unavailable',
      detail:l.mints+' distinct base mints. Creation times available for '+l.dated+' of '+l.pools+' sampled pairs.'},
    {label:'Significant launches · 24h',value:assessed?String(l.significant):'Unavailable',
      detail:l.assessed+' of '+l.recent+' new pairs had both figures. Thresholds are $250K in volume and $50K in liquidity.'},
    {label:'Median holder change · 24h',value:h?.covered?signedPercent(h.median):'Unavailable',
      detail:(h?.covered?h.up+' growing · '+h.down+' shrinking · '+h.flat+' flat. ':'')+'Jupiter reported fresh changes for '+(h?.covered??0)+' of '+(h?.attempted??0)+' sampled mints.'},
    {label:'New accounts · block sample',value:a?String(a.total):'Unavailable',
      detail:a?a.tokenOwned+' token-program owned. Solana slots '+a.firstSlot+'–'+a.lastSlot+' ('+a.blocks+' finalized block'+(a.blocks===1?'':'s')+').'+(a.incomplete?' Partial instruction coverage.':''):
      'No readable finalized block sample returned. Counts cover on-chain accounts of all types.'}
  ];
}

export function conditionSummary(conditions) {
  const {launches, holders, accounts} = conditions;
  const pairs = launches.dated
    ? launches.recent + ' new pairs from ' + launches.dated + ' dated pools in the 24-hour sample'
    : 'new pair counts unavailable';
  const significant = launches.assessed || launches.dated && !launches.recent
    ? launches.significant + ' of ' + launches.assessed + ' assessed pairs cleared both launch thresholds'
    : 'launch thresholds could not be checked';
  const holder = holders?.covered
    ? 'median 24-hour holder change was ' + signedPercent(holders.median) + ' across ' + holders.covered + ' of ' + holders.attempted + ' sampled mints'
    : 'holder change unavailable';
  const created = accounts
    ? accounts.total + ' on-chain account creations in ' + accounts.blocks + ' finalized blocks' + (accounts.incomplete ? ' with partial instruction coverage' : '')
    : 'account creation count unavailable';
  return 'Solana sample — ' + pairs + ', ' + significant + ', ' + holder + ', and ' + created + '.';
}
