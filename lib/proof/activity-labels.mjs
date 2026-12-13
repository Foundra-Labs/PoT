// Only these categories can leave the browser. Dynamic paths and lookup inputs are excluded.
export const pages = {
  home:'Live wire',receipt:'Published receipt',rankings:'Leaderboards',kols:'KOL wallets',styles:'Trader styles',
  market:'Market scanner',tokens:'Ranked reports',bonded:'Launches',deployers:'Deployers',daily:'Daily scan',
  terminal:'Case lookup',explorer:'Wallet connections',launch:'Launch receipts',saved:'Saved cases',runners:'Token watchlist',
  overview:'Token overview',chart:'Pool chart',account:'Account',portfolio:'Portfolio',credits:'Plans & credits',
  support:'Support',method:'Methodology',
  launchReport:'Shared launch report'
};
export const actions = {walletScan:'Wallet investigation completed',tokenScan:'Token investigation completed',tokenOverview:'Token overview loaded'};
export const searchSources = {google:'Google',bing:'Bing',duckduckgo:'DuckDuckGo',yahoo:'Yahoo',brave:'Brave Search'};
export const sources = {...searchSources,direct:'Direct / unknown',socialX:'X',telegram:'Telegram',reddit:'Reddit',other:'Other referral',internal:'Internal referral'};
export function referral(referrer, siteOrigin){
  if (!referrer) return 'direct';
  try {
    const url = new URL(referrer);
    if (url.origin === siteOrigin) return 'internal';
    const host=url.hostname.toLowerCase();
    const matches=(domain)=>host===domain || host.endsWith('.'+domain);
    if (/^(?:www\.)?google\.(?:com|ca|de|fr|es|it|nl|in|co\.uk|com\.au|co\.jp|com\.br)$/.test(host)) return 'google';
    for (const [domain,source] of [['bing.com','bing'],['duckduckgo.com','duckduckgo'],['search.yahoo.com','yahoo'],['search.brave.com','brave'],['t.co','socialX'],['x.com','socialX'],['twitter.com','socialX'],['t.me','telegram'],['reddit.com','reddit']]) if(matches(domain)) return source;
    return 'other';
  } catch { return 'direct'; }
}
