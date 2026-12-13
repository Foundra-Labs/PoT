import {POLICY,backoffSeconds,budgetMode,evaluateRelationships} from './policy.mjs';
import {relationshipClaim,renderClaimText} from './cited-claim.mjs';
import {PUMP_PROGRAM,inspectTransaction} from './core.mjs';
import {isMintAddress} from './mint-quick-check.mjs';
import {sha256} from './store.mjs';

// Pump's PDA for the "mint-authority" seed is used by Create and CreateV2.
export const PUMP_MINT_AUTHORITY = 'TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM';
export const PUMP_CREATE_HISTORY_SOURCE = 'pump-create-history';
const pumpCreateSampleSize = 5;

const TOKEN_PROGRAMS = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);

function signedBy(tx, wallet) {
  const keys = tx?.transaction?.message?.accountKeys || [];
  return keys.some(key => {
    const pubkey = typeof key === 'string' ? key : key?.pubkey;
    return pubkey === wallet && key?.signer === true;
  });
}

function initializedMints(tx, wallet) {
  if (!signedBy(tx, wallet)) return [];
  const outer = tx?.transaction?.message?.instructions || [];
  const inner = (tx?.meta?.innerInstructions || []).flatMap(group => group?.instructions || []);
  const mints = [];
  for (const ix of [...outer, ...inner]) {
    if (!TOKEN_PROGRAMS.has(ix?.programId)) continue;
    const type = ix?.parsed?.type;
    if (type !== 'initializeMint' && type !== 'initializeMint2') continue;
    const mint = ix?.parsed?.info?.mint;
    if (isMintAddress(mint)) mints.push(mint);
  }
  return mints;
}

/** Bounded pre-launch funding. At most two wallets, one signature page, and two transactions each. */
export async function scanRoleFunding(store, rpc, tx, options = {}) {
  const empty = { funders: [], priorMints: [], calls: 0 };
  if (!tx?.launch || !tx.time) return empty;
  const before = Date.parse(tx.time) / 1000;
  if (!Number.isFinite(before)) return empty;
  const maxCalls = Number.isInteger(options.maxCalls) && options.maxCalls > 0 ? options.maxCalls : 6;
  const txLimit = Number.isInteger(options.txLimit) && options.txLimit > 0 ? options.txLimit : 2;
  const funders = [];
  const priorMints = [];
  const seenMints = new Set([tx.launch.mint]);
  let calls = 0;
  const call = async (method, params) => {
    if (calls >= maxCalls) {
      const error = new Error('source unavailable');
      error.code = 'budget';
      throw error;
    }
    calls += 1;
    return rpc(method, params);
  };
  const wallets = [...new Set([tx.payer, tx.launch.creator])].filter(Boolean).slice(0, 2);
  try {
    for (const wallet of wallets) {
      const signatures = await call('getSignaturesForAddress', [wallet, { limit: 25, commitment: 'finalized' }]);
      if (!Array.isArray(signatures)) throw new Error('source unavailable');
      const prior = signatures.filter(row => row && !row.err && row.blockTime && row.blockTime < before && typeof row.signature === 'string').slice(0, txLimit);
      for (const row of prior) {
        const raw = await call('getTransaction', [row.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }]);
        const decoded = inspectTransaction(raw, row.signature);
        if (!decoded) continue;
        const ownLaunch = decoded.launch?.mint && signedBy(raw, wallet) ? decoded.launch.mint : '';
        const launched = [ownLaunch, ...initializedMints(raw, wallet)].filter(isMintAddress);
        for (const mint of launched) {
          if (seenMints.has(mint)) continue;
          seenMints.add(mint);
          priorMints.push({
            mint,
            signature: row.signature,
            href: 'https://solscan.io/token/' + mint,
            tx: 'https://solscan.io/tx/' + row.signature,
          });
        }
        for (const transfer of decoded.transfers.filter(item => item.destination === wallet && BigInt(item.lamports) >= BigInt(POLICY.minSharedFunderLamports))) {
          const id = await sha256({ mint: tx.launch.mint, wallet, signature: row.signature, transfer });
          const funder = {
            wallet,
            source: transfer.source,
            signature: row.signature,
            lamports: String(transfer.lamports),
            href: 'https://solscan.io/tx/' + row.signature,
            account: isMintAddress(transfer.source) ? 'https://solscan.io/account/' + transfer.source : '',
          };
          funders.push(funder);
          if (options.persist === false || !store?.run) continue;
          await store.run('INSERT OR IGNORE INTO wallet_touches(id,mint,wallet,role,signature,related_wallet,amount_lamports,at) VALUES(?,?,?,\'received-before-launch\',?,?,?,?)', id, tx.launch.mint, wallet, row.signature, transfer.source, String(transfer.lamports), decoded.time);
          await store.append('pre-launch-transfer', tx.launch.mint, { wallet, source: transfer.source, lamports: String(transfer.lamports), signature: row.signature, time: decoded.time, limitation: 'A prior transfer is not proof of ownership or intent.' }, id);
        }
      }
    }
  } catch (error) {
    if (error?.code === 'budget') return { funders, priorMints, calls };
    throw error;
  }
  return { funders, priorMints, calls };
}

export async function enrichReport(store,report){
 const history=[],seen=new Set();for(const actor of report.actors.slice(0,4)){for(const h of await store.history(actor.address)){const key=[h.mint,h.wallet,h.role].join('|');if(!seen.has(key)){seen.add(key);history.push(h);}}}
 report.history=history;report.persisted=true;
 const previous=history.filter(h=>h.mint!==report.address);
 const touches=await store.all('SELECT * FROM wallet_touches WHERE mint=?',report.address);
 const funding=touches.filter(t=>t.role==='received-before-launch').map(t=>({source:t.related_wallet,destination:t.wallet,lamports:t.amount_lamports,signature:t.signature,at:t.at}));
 const trades=touches.filter(t=>['buy','sell'].includes(t.role)).map(t=>({wallet:t.wallet,direction:t.role,time:Date.parse(t.at)/1000,signature:t.signature,at:t.at}));
 for(const finding of evaluateRelationships({funding,trades})){const citations=[];for(const signature of finding.signatures||[]){const trade=trades.find(row=>row.signature===signature);citations.push({signature,at:trade?.at||trade?.time});}if(!citations.length){for(const row of funding){if(finding.wallets.includes(row.destination)&&row.signature)citations.push({signature:row.signature,at:row.at});}}const claim=relationshipClaim(finding,citations);const status=claim.status==='observed'||claim.status==='inferred'?claim.status:'unknown';report.receipts.push({id:`RULE-${await sha256(finding)}`,title:finding.rule==='shared-funding'?'Shared pre-launch transfer source':'Related-wallet sell window',status,summary:renderClaimText(claim),detail:JSON.stringify({policyVersion:POLICY.version,finding,evidence:funding,tradeReferences:trades},null,2),addresses:finding.wallets,source:`Proof of Touch deterministic rules ${POLICY.version}`,limitation:finding.limitation});}
 if(previous.length){const historyClaim=relationshipClaim({rule:'exact-role-reuse'},previous.filter(row=>row.signature).slice(0,4).map(row=>({signature:row.signature,at:row.launched_at})));const historyStatus=historyClaim.status==='observed'||historyClaim.status==='inferred'?historyClaim.status:'unknown';report.coverage=report.coverage.map(c=>c.label==='Cross-launch history'?{label:c.label,available:true,note:'Exact wallet-role reuse in the local indexed history, not a comprehensive global search.'}:c);report.receipts.push({id:'INDEXED-HISTORY',title:'Exact wallet-role reuse',status:historyStatus,summary:renderClaimText(historyClaim),detail:JSON.stringify(previous,null,2),addresses:[...new Set(previous.map(h=>h.wallet))],source:'Proof of Touch indexed successful creation transactions',limitation:'Address reuse is observable. It does not prove a human identity, hidden wallets, or responsibility for another launch’s outcome.'});}
 await store.persistReport(report);return report;
}


function validSignaturePage(page, before) {
  return Array.isArray(page) && page.every(row =>
    row && typeof row.signature === 'string' && row.signature &&
    Number.isSafeInteger(row.slot) && row.slot >= 0 && row.signature !== before);
}

export async function discoverProgramPage(store,rpc,now){
 const saved=await store.getState('network-cursor');
 const options={limit:POLICY.networkHistoryPageSize,commitment:'finalized',...(saved?.before?{before:saved.before}:{})};
 const page=await rpc('getSignaturesForAddress',[PUMP_PROGRAM,options]);
 if (!validSignaturePage(page, saved?.before)) throw new Error('Invalid signature page.');
 if(!page.length){if(saved?.before)await store.putState('network-cursor',{...saved,state:'gap',error:'Provider history ended before the saved anchor. Coverage is incomplete.',updatedAt:now});return{queued:0,state:saved?.before?'gap':'idle'};}
 const bootstrap=!saved;
 let signatures=page.filter(s=>!s.err);let reached=false;
 if(saved?.anchor){const i=page.findIndex(s=>s.signature===saved.anchor);if(i>=0){signatures=page.slice(0,i).filter(s=>!s.err);reached=true;}}
 const statements=signatures.map(s=>store.db.prepare('INSERT OR IGNORE INTO index_jobs(signature,slot,status,attempts,not_before,source) VALUES(?,?,\'pending\',0,0,\'program-history\')').bind(s.signature,s.slot));
 if(statements.length)await store.db.batch(statements);
 if(bootstrap){await store.putState('network-cursor',{anchor:page[0].signature,before:null,state:'tracking',coverageStartSlot:page.at(-1).slot,coverageStartSignature:page.at(-1).signature,bootstrapSample:page.length,updatedAt:now});}
 else if(reached){await store.putState('network-cursor',{...saved,anchor:saved.scanHead||page[0].signature,before:null,scanHead:null,state:'tracking',error:null,updatedAt:now});}
 else{await store.putState('network-cursor',{...saved,scanHead:saved.scanHead||page[0].signature,before:page.at(-1).signature,state:'catching-up',error:null,updatedAt:now});}
 return{queued:signatures.length,state:bootstrap?'tracking':reached?'tracking':'catching-up'};
}

async function discoverPumpCreates(store, rpc, now, availableJobs) {
  const page = await rpc('getSignaturesForAddress', [PUMP_MINT_AUTHORITY, {
    limit: pumpCreateSampleSize, commitment: 'finalized',
  }]);
  if (!validSignaturePage(page) || page.length > pumpCreateSampleSize) throw new Error('Invalid mint-authority signature page.');
  if (!page.length) return 0;

  const signatures = [...new Map(page.filter(row => row.err === null)
    .map(row => [row.signature, row])).values()];
  let queued = 0;
  if (signatures.length) {
    const placeholders = signatures.map(() => '?').join(',');
    const existing = await store.all(`SELECT signature FROM index_jobs WHERE signature IN (${placeholders})`,
      ...signatures.map(row => row.signature));
    const seen = new Set(existing.map(row => row.signature));
    const candidates = signatures.filter(row => !seen.has(row.signature)).slice(0, availableJobs);
    if (candidates.length) {
      const results = await store.db.batch(candidates.map(row => store.db.prepare(
        "INSERT OR IGNORE INTO index_jobs(signature,slot,status,attempts,not_before,source) VALUES(?,?,'pending',0,0,?)",
      ).bind(row.signature, row.slot, PUMP_CREATE_HISTORY_SOURCE)));
      queued = results.reduce((count, result) => count + (result.meta?.changes ?? 0), 0);
    }
  }

  await store.putState('pump-create-cursor', {
    state: 'sampled', address: PUMP_MINT_AUTHORITY, updatedAt: now,
    newestSignature: page[0].signature, newestSlot: page[0].slot, oldestSlot: page.at(-1).slot,
    sampled: page.length, queued,
  });
  return queued;
}

export async function runTick({store,rpc,scan,discoverProfiles,config,nowSeconds=Math.floor(Date.now()/1000)}){
 const runId=crypto.randomUUID(),startedAt=new Date(nowSeconds*1000).toISOString();
 if(!await store.acquire('index-tick',runId,POLICY.leaseSeconds,nowSeconds))return{status:'already-running'};
 const metrics={discovered:0,scanned:0,indexed:0,failed:0,errors:[]};let outcome='succeeded';
 try{
  await store.run('INSERT INTO automation_runs(id,kind,started_at,status,metrics_json) VALUES(?,\'index-tick\',?,\'running\',?)',runId,startedAt,'{}');
  let spendable=0n;
  if(config.receivingWallet){try{const result=await rpc('getBalance',[config.receivingWallet,{commitment:'finalized'}]);spendable=BigInt(result.value);await store.putState('operating-balance',{address:config.receivingWallet,balanceLamports:String(spendable),observedAt:startedAt,source:'Solana getBalance'});}catch{metrics.errors.push('Operating balance unavailable; conserve mode.');}}
  const budget=budgetMode({spendableLamports:spendable,monthlyBudgetLamports:config.monthlyBudgetLamports||'0',explicitMode:config.mode});await store.putState('budget',{...budget,observedAt:startedAt,monthlyBudgetLamports:config.monthlyBudgetLamports||'0',note:'A compute throttle, not an automatic vendor-payment guarantee.'});
  if(budget.mode==='paused'){outcome='paused';return{status:'paused',runId,budget};}
  if (config.pumpCreateDiscovery && config.dedicatedRpc) {
    try {
      const { pending } = await store.first("SELECT COUNT(*) AS pending FROM index_jobs WHERE source=? AND status='pending'",
        PUMP_CREATE_HISTORY_SOURCE);
      const availableJobs = budget.maxJobs - pending;
      if (availableJobs > 0) metrics.discovered += await discoverPumpCreates(store, rpc, startedAt, availableJobs);
    } catch {
      metrics.errors.push('Pump mint-authority discovery failed; sample checkpoint not advanced.');
    }
  } else if (config.networkDiscovery && config.dedicatedRpc) {
    try {
      // Drain a page before adding the next one. A busy program can produce
      // signatures much faster than the configured budget can inspect them.
      const backlog = await store.first("SELECT 1 AS pending FROM index_jobs WHERE source='program-history' AND status='pending' LIMIT 1");
      if (!backlog) {
        const discovery = await discoverProgramPage(store, rpc, startedAt);
        metrics.discovered += discovery.queued;
        if (discovery.state === 'gap') metrics.errors.push('Program history ended before the saved anchor.');
      }
    } catch {
      metrics.errors.push('Program history discovery failed; cursor not advanced.');
    }
  }
  const lastProfile=await store.getState('profile-discovery-at',0);
  if(discoverProfiles&&nowSeconds-lastProfile>=POLICY.discoveryIntervalSeconds){try{const profiles=await discoverProfiles();for(const p of profiles.filter(p=>p.chainId==='solana').slice(0,POLICY.maxDiscoveryPerTick)){try{await store.track(p.tokenAddress,'sampled-profile-feed');metrics.discovered++;}catch{}}await store.putState('profile-discovery-at',nowSeconds);}catch{metrics.errors.push('Sampled discovery feed unavailable.');}}
  const jobs = await store.all(
    "SELECT * FROM index_jobs WHERE status IN ('pending','failed') AND not_before<=? ORDER BY (source=?) DESC,slot LIMIT ?",
    nowSeconds, config.pumpCreateDiscovery ? PUMP_CREATE_HISTORY_SOURCE : '', budget.maxJobs);
  for (const job of jobs) {
    try {
      const tx = await rpc('getTransaction', [job.signature, {
        encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized',
      }]);
      if (!tx) throw new Error('Transaction not yet available.');
      if (!tx.meta || tx.slot !== job.slot || tx.transaction?.signatures?.[0] !== job.signature) {
        throw new Error('Finalized transaction does not match the queued signature and slot.');
      }
      const createCandidate = job.source === PUMP_CREATE_HISTORY_SOURCE;
      const parsed = !createCandidate || tx.meta.err === null ? inspectTransaction(tx, job.signature) : null;
      if (!createCandidate || parsed?.launch) await store.storeTransaction(parsed);
      if (parsed?.launch) {
        if (config.dedicatedRpc && !config.pumpCreateDiscovery) {
          try { await scanRoleFunding(store, rpc, parsed); }
          catch { metrics.errors.push('Launch indexed; bounded funding history incomplete.'); }
        }
        await store.track(parsed.launch.mint, 'verified-program-create');
        metrics.indexed++;
      }
      await store.run("UPDATE index_jobs SET status='done',last_error=NULL WHERE signature=?", job.signature);
    } catch (error) {
      const attempts = job.attempts + 1;
      const exhausted = attempts >= POLICY.maxAttempts;
      await store.run('UPDATE index_jobs SET attempts=?,not_before=?,status=?,last_error=? WHERE signature=?',
        attempts, nowSeconds + (exhausted ? 86400 : backoffSeconds(attempts)), exhausted ? 'failed' : 'pending',
        String(error.message || 'Transaction lookup failed').slice(0, 250), job.signature);
      metrics.failed++;
    }
  }
  const targets = scan
    ? await store.all('SELECT * FROM scan_targets WHERE enabled=1 AND next_scan<=? ORDER BY last_scan ASC LIMIT ?', nowSeconds, budget.maxTargets)
    : [];
  for(const target of targets){try{const report=await scan(target.input,tx=>store.storeTransaction(tx));await enrichReport(store,report);await store.run('UPDATE scan_targets SET last_scan=?,next_scan=?,failures=0,last_error=NULL WHERE address=?',nowSeconds,nowSeconds+POLICY.targetRefreshSeconds,target.address);metrics.scanned++;}catch(e){const failures=target.failures+1;await store.run('UPDATE scan_targets SET failures=?,next_scan=?,last_error=? WHERE address=?',failures,nowSeconds+backoffSeconds(failures),String(e.message||'Scan failed').slice(0,250),target.address);metrics.failed++;}}
  await store.append('automation-run',runId,{policy:POLICY.version,startedAt,metrics,budgetMode:budget.mode},`run:${runId}`);
  return{status:metrics.failed||metrics.errors.length?'partial':'succeeded',runId,metrics,budget};
 }catch(e){outcome='failed';metrics.errors.push(String(e.message||'Automation failure').slice(0,250));return{status:'failed',runId,metrics};}
 finally {
   try {
     await store.run('UPDATE automation_runs SET finished_at=?,status=?,metrics_json=? WHERE id=?',new Date().toISOString(),outcome==='succeeded'&&(metrics.errors.length||metrics.failed)?'partial':outcome,JSON.stringify(metrics),runId);
   } finally {
     await store.release('index-tick',runId);
   }
 }
}
