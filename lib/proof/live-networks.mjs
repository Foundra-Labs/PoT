/** Active product scope. Retired network identifiers remain valid in saved reports.
 * @type {readonly "solana"[]} */
export const liveScanNetworks=Object.freeze(['solana']);
export const retiredNetworkNotice='New scans run on Solana only. Previously saved reports remain available.';
export const isLiveScanNetwork=network=>liveScanNetworks.includes(network);
export function retiredLiveLookup(path,search) {
  const endpoints=['/api/token-scanner','/api/token-overview','/api/token-brief','/api/token-market','/api/chart','/api/setup-risk','/api/trade'];
  const network=search.get('network');
  return endpoints.includes(path.replace(/\/+$/,''))&&['bsc','robinhood'].includes(network);
}
