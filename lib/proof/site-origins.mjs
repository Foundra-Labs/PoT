export const PRODUCTION_ORIGIN = 'https://proofoftouch.com';
export const STAGING_ORIGIN = 'https://proof-of-touch-staging.foundra.workers.dev';

/** https origin only. Production is never treated as the staging host. */
export function httpsOrigin(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    return url.origin;
  } catch { return ''; }
}

/** The origin used for sign-in challenges, sessions, and checkout. */
export function transactionOrigin(env) {
  if (env?.POT_STAGING_GATE !== '1' || env.POT_DEMO === '1') return PRODUCTION_ORIGIN;
  const value = env.POT_STAGING_ORIGIN;
  const configured = httpsOrigin(value);
  if (value !== configured && value !== configured + '/') return STAGING_ORIGIN;
  const hostname = configured && new URL(configured).hostname.replace(/\.$/, '');
  return hostname && hostname !== 'proofoftouch.com' && hostname !== 'www.proofoftouch.com'
    ? configured
    : STAGING_ORIGIN;
}

/**
 * Share origin from POT_SITE_URL, or https://proofoftouch.com.
 * Host, X-Forwarded-Host, and any other request header are ignored.
 * @param {string | { configured?: string, POT_SITE_URL?: string, host?: string, headers?: Headers } | undefined} [input]
 */
export function shareOrigin(input) {
  const configured = typeof input === 'string' ? input
    : (typeof input?.POT_SITE_URL === 'string' ? input.POT_SITE_URL
      : (typeof input?.configured === 'string' ? input.configured : ''));
  return httpsOrigin(configured) || PRODUCTION_ORIGIN;
}

/** Absolute og:image, twitter:image, og:url, and metadataBase. Request headers are not read. */
export function shareMetadata(input, mint = '') {
  const origin = shareOrigin(input);
  const id = typeof mint === 'string' ? mint : '';
  const image = origin + '/api/share-card?mint=' + id;
  const page = origin + (id ? '/receipt/' + id : '/');
  return { metadataBase: origin, ogImage: image, twitterImage: image, ogUrl: page };
}
