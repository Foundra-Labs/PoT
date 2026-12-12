/** Regulated or canonical assets whose freeze or mint authority is the issuer's job.
 * Sources: Circle USDC mint, Tether USDT mint, PayPal PYUSD Solana SPL address
 * (https://www.paypal.com/uk/cshelp/article/what-is-paypal-usd-pyusd-help1005),
 * and the canonical wrapped SOL mint.
 */
export const KNOWN_ISSUERS = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: 'USDC', issuer: 'Circle', source: 'Circle USDC mint' },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', issuer: 'Tether', source: 'Tether USDT mint' },
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': { symbol: 'PYUSD', issuer: 'PayPal', source: 'PayPal PYUSD Solana SPL address' },
  So11111111111111111111111111111111111111112: { symbol: 'wSOL', issuer: 'the wrapped SOL mint', source: 'canonical wrapped SOL mint' },
};

export function knownIssuer(mint) {
  return KNOWN_ISSUERS[mint] || null;
}
