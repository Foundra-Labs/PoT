import { DEPTH_WINDOWS } from './market-depth.mjs';
import { isMintAddress } from './mint-quick-check.mjs';
import { validReceiptComparisonQuery } from './receipt-comparison.mjs';
import { launchArchiveId } from './launch-receipt-archive.mjs';
import { validSearchQuery } from './token-search.mjs';
import { validWalletHealthQuery, walletPageAddress } from './wallet-health-query.mjs';
import { validShareCardQuery, verdictArchiveId } from './verdict-receipt.mjs';
import { trailingSlashRedirect } from './trailing-slash.mjs';
import { xCredentials, xLoginMessage } from './x-auth.mjs';

const staticRoot = new Set(['/proof-mark.png', '/favicon.ico', '/robots.txt', '/llms.txt']);
const builtAsset = /^\/(?:_next\/static|assets)\/[a-zA-Z0-9._/-]+\.(?:css|js|mjs|woff2?|ttf|png|webp|svg|ico)$/;

export function validMintMarketQuery(params) {
  const keys = [...params.keys()];
  return isMintAddress(params.get('mint')) && (keys.length === 1 ||
    (keys.length === 2 && isMintAddress(params.get('pool'))));
}

export function validLaunchFundingQuery(params) {
  return [...params.keys()].length === 2 &&
    isMintAddress(params.get('mint')) && isMintAddress(params.get('buyer'));
}

export function validLaunchArchiveQuery(params) {
  return [...params.keys()].length === 1 && launchArchiveId.test(params.get('report') ?? '');
}

export function validExplainQuery(params) {
  const keys = [...params.keys()];
  if (!isMintAddress(params.get('mint'))) return false;
  if (keys.length === 1 && keys[0] === 'mint') return true;
  return keys.length === 2 && keys.includes('mint') && keys.includes('receipt') && launchArchiveId.test(params.get('receipt') ?? '');
}

export function validVerdictSaveQuery(params) {
  const keys = [...params.keys()];
  return keys.length === 2 && keys.includes('mint') && keys.includes('snapshot') &&
    isMintAddress(params.get('mint')) && verdictArchiveId.test(params.get('snapshot') ?? '');
}

export function isPublicAlpha(env) {
  return env?.POT_DEMO === '1';
}

export async function alphaWorkspaceRequest(request, env, publicRoute, verifyAdmin) {
  if (!isPublicAlpha(env) || !env.POT_ALPHA_ADMIN_WALLET) return false;
  const url = new URL(request.url);
  const workspacePage = url.pathname === '/' && (url.searchParams.has('view') || url.searchParams.has('wallet'));
  const unavailableInAlpha = publicRoute instanceof Response && publicRoute.status === 404;
  if ((!workspacePage && !unavailableInAlpha) || !/(?:^|;\s*)pot_session=/.test(request.headers.get('cookie') || '')) return false;
  try { return await verifyAdmin(request); }
  catch { return false; }
}

// Public alpha is an allowlist, not a weakened version of the private workspace.
// crypto.randomUUID(): version 4, variant 8/9/a/b, lowercase. Anything else is not an order id.
const pricingOrderId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function publicAlphaRequest(request, env) {
  if (!isPublicAlpha(env)) return request;
  // /wallet is allowlisted exactly. A trailing slash would 404 here if this ran before the worker redirect.
  // /pricing/ is not redirected: the allowlist below must 404 it instead of opening /pricing.
  let pricingSlash = false;
  try { pricingSlash = new URL(request.url).pathname.replace(/\/+$/, '') === '/pricing'; } catch { pricingSlash = false; }
  const slashed = pricingSlash ? null : trailingSlashRedirect(request);
  if (slashed) return slashed;
  const url = new URL(request.url);
  const path = url.pathname;
  const safeMethod = request.method === 'GET' || request.method === 'HEAD';
  const keys = [...url.searchParams.keys()];
  const exact = key => keys.length === 1 && keys[0] === key;
  const tokenPath = /^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  const apiOn = keys.length === 1 && keys[0] === 'api' && url.searchParams.get('api') === '1';
  if (safeMethod && tokenPath && isMintAddress(tokenPath[1]) && (keys.length === 0 || apiOn)) {
    url.pathname = '/public-alpha';
    url.search = '?mint=' + tokenPath[1] + (apiOn ? '&api=1' : '');
    return new Request(url, request);
  }
  if (safeMethod && path === '/' && keys.length === 1 && keys[0] === 'view' && url.searchParams.get('view') === 'account') {
    return Response.redirect(new URL('/account', url.origin), 308);
  }
  if (safeMethod && path === '/') {
    url.pathname = '/public-alpha';
    if (keys.length === 1 && keys[0] === 'signin' && url.searchParams.get('signin') === 'failed') {
      url.search = '?signin=failed';
      return new Request(url, request);
    }
    const extras = keys.filter(key => key !== 'mint' && key !== 'api');
    const next = new URLSearchParams();
    if (!extras.length && keys.filter(key => key === 'mint').length === 1 && isMintAddress(url.searchParams.get('mint'))) next.set('mint', url.searchParams.get('mint'));
    if (!extras.length && keys.filter(key => key === 'api').length === 1 && url.searchParams.get('api') === '1') next.set('api', '1');
    url.search = next.toString() ? '?' + next.toString() : '';
    return new Request(url, request);
  }
  if (safeMethod && !path.includes('..') && (staticRoot.has(path) || builtAsset.test(path))) return request;
  const demoReport = (path === '/mint-investigation' || path === '/api/mint-investigation') &&
    exact('report') && url.searchParams.get('report') === 'abr';
  const mintCheck = (path === '/api/mint-quick-check' || path === '/api/mint-x-mentions' || path === '/api/live-launch-receipt') &&
    exact('mint') && isMintAddress(url.searchParams.get('mint'));
  const marketSnapshot = path === '/api/mint-market-snapshot' && validMintMarketQuery(url.searchParams);
  const funding = path === '/api/launch-funding' && validLaunchFundingQuery(url.searchParams);
  const savedLaunch = (path === '/launch-receipt' || path === '/api/launch-receipt') && validLaunchArchiveQuery(url.searchParams);
  const trendingExample = path === '/api/trending-example' && keys.length === 0;
  const health = path === '/api/health' && keys.length === 0 && (request.method === 'GET' || request.method === 'HEAD');
  const tokenInfo = path === '/api/token-info' && exact('mint') && isMintAddress(url.searchParams.get('mint'));
  const tokenSearch = path === '/api/token-search' && exact('q') && validSearchQuery(url.searchParams.get('q'));
  const shareCard = path === '/api/share-card' && validShareCardQuery(url.searchParams);
  const holders = path === '/api/holders' && exact('mint') && isMintAddress(url.searchParams.get('mint'));
  const explain = path === '/api/explain' && validExplainQuery(url.searchParams);
  const depth = path === '/api/market-depth' && isMintAddress(url.searchParams.get('mint')) &&
    (url.searchParams.get('window') == null || Object.hasOwn(DEPTH_WINDOWS, url.searchParams.get('window'))) &&
    [...url.searchParams.keys()].every(key => key === 'mint' || key === 'window' || (key === 'pool' && isMintAddress(url.searchParams.get('pool'))));
  const methodology = path === '/methodology' && keys.length === 0;
  const legalPage = (path === '/terms' || path === '/privacy') && keys.length === 0;
  const supportPage = path === '/support' && keys.length === 0;
  const supportQueue = path === '/api/support/queue' && keys.length === 0 && (request.method === 'GET' || request.method === 'POST');
  const supportReply = /^\/api\/support\/queue\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/reply$/i.test(path) && keys.length === 0 && request.method === 'POST';
  const receiptPage = /^\/receipt\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  const receiptOk = Boolean(receiptPage && isMintAddress(receiptPage[1]) &&
    (keys.length === 0 || (exact('snapshot') && verdictArchiveId.test(url.searchParams.get('snapshot') ?? ''))));
  const receiptComparison = /^\/receipt\/([1-9A-HJ-NP-Za-km-z]{32,44})\/compare$/.exec(path);
  const compareOk = Boolean(receiptComparison && validReceiptComparisonQuery(receiptComparison[1], url.searchParams));
  const rawAddress = url.searchParams.get('address');
  const walletAddress = walletPageAddress(rawAddress);
  const walletLink = path === '/wallet' && keys.length === 1 && keys[0] === 'address' && walletAddress !== '' && walletAddress === rawAddress;
  const walletPage = (path === '/wallet' && keys.length === 0) || walletLink;
  const walletHealth = path === '/api/wallet-health' && validWalletHealthQuery(url.searchParams);
  const xCallbackKey = key => key === 'code' || key === 'state' || key === 'error' || key === 'error_description';
  const xSignIn = Boolean(xCredentials(env)) && safeMethod && (
    (path === '/api/auth/x' && keys.length === 0) ||
    (path === '/api/auth/x/callback' && keys.every(xCallbackKey)));
  const xBotConnect = safeMethod && (
    (path === '/api/auth/x/bot' && keys.length === 0) ||
    (path === '/api/auth/x/bot/callback' && keys.every(xCallbackKey)));
  const xLogout = path === '/api/auth/x/logout' && keys.length === 0 && request.method === 'POST';
  const walletAuth = (path === '/api/auth/wallet/challenge' || path === '/api/auth/wallet/verify' || path === '/api/auth/logout') && keys.length === 0 && request.method === 'POST';
  const xConfirm = path === '/api/auth/x/confirm' && keys.length === 0 && request.method === 'POST';
  const xReplyOpt = path === '/api/account/x-reply' && keys.length === 0 && request.method === 'POST';
  const linkStart = path === '/api/account/link/start' && keys.length === 0 && request.method === 'POST';
  const accountError = keys.length === 1 && keys[0] === 'x_error' && Boolean(xLoginMessage(url.searchParams.get('x_error') || ''));
  const accountLinked = keys.length === 1 && keys[0] === 'x' && url.searchParams.get('x') === 'linked';
  const accountLink = keys.length === 1 && keys[0] === 'link' && /^[0-9a-f]{64}$/.test(url.searchParams.get('link') || '');
  const accountPage = path === '/account' && safeMethod && (keys.length === 0 || accountError || accountLinked || accountLink);
  const accountMe = path === '/api/account/me' && keys.length === 0 && request.method === 'GET';
  const orderIds = url.searchParams.getAll('order');
  const scannerPage = path === '/scanner' && request.method === 'GET' && keys.length === 0;
  const scannerApi = path === '/api/scanner' && request.method === 'GET' && keys.length === 1 && keys[0] === 'tab' && (url.searchParams.get('tab') === 'movers' || url.searchParams.get('tab') === 'early');
  const pricingPage = path === '/pricing' && request.method === 'GET' && (
    keys.length === 0 ||
    (keys.length === 1 && keys[0] === 'order' && orderIds.length === 1 && pricingOrderId.test(orderIds[0]))
  );
  const pricingApi = path === '/api/pricing' && keys.length === 0 && request.method === 'POST';
  const walletTransaction = path === '/api/wallet-transaction' && keys.length === 0 && request.method === 'POST';
  if (health && request.method === 'HEAD') return request;
  if (supportQueue || supportReply) return request;
  const analytics = path === '/api/analytics' && keys.length === 0 && request.method === 'POST';
  if (request.method === 'POST' && (
    analytics ||
    (path === '/api/mint-x-mentions' && mintCheck) ||
    (path === '/api/verdict-receipt' && validVerdictSaveQuery(url.searchParams)))) return request;
  if (xSignIn || xBotConnect || xLogout || xConfirm || xReplyOpt || linkStart || walletAuth || pricingApi || walletTransaction || accountMe) return request;
  if (request.method === 'GET' && (demoReport || mintCheck || marketSnapshot || trendingExample || funding || savedLaunch || health || tokenInfo || tokenSearch || shareCard || holders || explain || depth || methodology || legalPage || supportPage || receiptOk || compareOk || walletPage || walletHealth || pricingPage || accountPage || scannerPage || scannerApi)) return request;
  const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
  return path.startsWith('/api/')
    ? Response.json({error:'Not available in the public alpha.'}, { status:404, headers })
    : new Response('Not available in the public alpha.', { status:404, headers });
}
