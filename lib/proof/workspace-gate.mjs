const serviceRoots = new Set(['account','admin','chain-scans','ingest','ops','settings','support','token-icons','token-images','token-scanner','token-overview']);
const evidenceRoots = new Set(['chart','token-market','token-brief']);
const walletActions=new Set(['challenge','verify','logout']);
export function walletAuthAction(action){return typeof action==='string'&&walletActions.has(action);}
export function publicPostAction(kind,action){
  if(kind==='case-action')return action==='scan'||action==='drill'||action==='token-recipient'||action==='token-source-trace'||action==='token-sale-amount'||action==='launch-depth'||action==='launch-path'||action==='investigation-report';
  return kind==='wallet-action'&&(action==='resolve'||walletAuthAction(action));
}
export function workspaceGate(path,method,search){
  if(path==='/api/health'&&(method==='GET'||method==='HEAD'))return null;
  if((path==='/api/auth/x'||path==='/api/auth/x/callback'||path==='/api/auth/x/bot'||path==='/api/auth/x/bot/callback')&&(method==='GET'||method==='HEAD'))return null;
  if((path==='/api/auth/x/logout'||path==='/api/auth/x/confirm'||path==='/api/auth/logout'||path==='/api/auth/wallet/challenge'||path==='/api/auth/wallet/verify'||path==='/api/pricing'||path==='/api/wallet-transaction')&&method==='POST')return null;
  if(method==='POST'&&(path==='/api/mint-x-mentions'||path==='/api/verdict-receipt'))return null;
  if((path==='/api/active-wallets'||path==='/api/home-rankings'||path==='/api/exit-flags'||path==='/api/address-kind'||path==='/api/token-health'||path==='/api/mint-quick-check'||path==='/api/mint-market-snapshot'||path==='/api/mint-x-mentions'||path==='/api/trending-example'||path==='/api/live-launch-receipt'||path==='/api/launch-funding'||path==='/api/launch-receipt'||path==='/api/early-scanner'||path==='/api/promo-allowance'||path==='/api/health'||path==='/api/token-info'||path==='/api/token-search'||path==='/api/share-card'||path==='/api/holders'||path==='/api/explain'||path==='/api/market-depth'||path==='/api/wallet-health') && method==='GET')return null;
  if ((path === '/api/mint-investigation' || path === '/api/chat-research') && (method === 'GET' || method === 'POST')) return null;
  if(path==='/api/analytics'&&method==='POST')return null;
  if(path==='/api/terminal'&&method==='POST')return 'case-action';
  if((path==='/api/atlas-history'||path==='/api/identities')&&method==='GET')return null;
  if(path==='/cases/reference'||path.startsWith('/cases/'))return 'full';
  if(!path.startsWith('/api/'))return null;
  const root=path.split('/')[2];
  if(serviceRoots.has(root))return null;
  if(root==='wallet')return method==='POST'?'wallet-action':'full';
  if(evidenceRoots.has(root))return 'chart';
  if(root==='scanner-intel'&&search.has('mint')&&search.has('scan'))return 'report';
  if(root==='setup-risk'&&search.has('mint')&&search.has('pool')&&search.has('scan'))return 'report-pool';
  return 'full';
}
const publicViews = new Set(['saved','rankings','receipt','market','terminal','home','account','overview','credits','early']);
const signInViews = new Set(['support','tokens']);
/** What a guest should be told before the existing access check runs.
 * @param {string} view
 * @param {string|null} [game]
 */
export function viewRequirement(view){
  if(publicViews.has(view))return 'public';
  if(view==='admin')return 'admin';
  if(view==='chart')return 'charts';
  if(signInViews.has(view))return 'signin';
  return 'pro';
}
const launchSupplyViews = new Set(['launch', 'bonded']);
export function accessPaywallCopy(view) {
  if (launchSupplyViews.has(view)) return 'These reports need Pro. Scan credits open token reports from your own ranked scans.';
  return 'Pro unlocks the full workspace. You can also buy ranked reports with one-time scan credits.';
}
/** @param {string} view @param {any} access @param {string|null} [game] */
export function viewGate(view,access){
  if(view==='saved'||view==='rankings'||view==='receipt'||view==='market'||view==='terminal'||view==='home'||view==='account'||view==='overview'||view==='credits'||view==='early')return true;
  if(!access.signedIn)return false;
  if(['support','tokens'].includes(view))return true;
  if(view==='admin')return access.admin===true;
  if(view==='chart')return access.charts===true;
  return access.tools===true;
}
export function scanHasMint(job,mint){
  if(typeof mint!=='string'||!mint||job?.status!=='completed'||!Array.isArray(job.results))return false;
  return job.results.some(result=>result?.chain==='solana'&&
    ((Array.isArray(result.tokens)&&result.tokens.some(row=>row?.mint===mint))||
      Object.values(result.windows??{}).some(window=>Array.isArray(window?.rows)&&window.rows.some(row=>row?.mint===mint))));
}

export function scanHasPool(job,network,mint,pool){
  if(!['solana','bsc','robinhood'].includes(network)||typeof mint!=='string'||typeof pool!=='string'||!mint||!pool||
     job?.status!=='completed'||!Array.isArray(job.results))return false;
  const equal=(a,b)=>typeof a==='string'&&(network==='solana'?a===b:a.toLowerCase()===b.toLowerCase());
  const matched=row=>equal(row?.mint,mint)&&equal(row?.pool,pool);
  return job.results.some(result=>result?.chain===network&&
    ((Array.isArray(result.tokens)&&result.tokens.some(matched))||
      Object.values(result.windows??{}).some(window=>Array.isArray(window?.rows)&&window.rows.some(matched))));
}
