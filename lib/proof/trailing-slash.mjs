// Next does not match /wallet/ to the /wallet page. Send one permanent redirect
// to the slashless path before the app or the public allowlist can 404 it.
const skipped = /^\/(?:api|assets|_next)(?:\/|$)/;

export function trailingSlashRedirect(request) {
  let url;
  try { url = new URL(request.url); } catch { return null; }
  const path = url.pathname;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (path.length < 2 || path === '/' || !path.endsWith('/') || path.includes('..') || path.includes('\\') || /%2e/i.test(path)) return null;
  if (skipped.test(path)) return null;
  const target = path.replace(/\/+$/, '');
  if (!target.startsWith('/') || target.includes('//') || target.includes('..')) return null;
  return new Response(null, {
    status: 308,
    headers: {
      Location: target + url.search,
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
