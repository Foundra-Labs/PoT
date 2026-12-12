// HTML that can show a session must not be reused for a different cookie.
export function sessionDocumentCache(request, response) {
  const type = response.headers.get('content-type') || '';
  if (!type.includes('text/html') || !response) return response;
  const headers = new Headers(response.headers);
  const vary = new Set((headers.get('Vary') || '').split(',').map(part => part.trim()).filter(Boolean));
  vary.add('Cookie');
  headers.set('Vary', [...vary].join(', '));
  const cookie = request.headers.get('cookie') || '';
  if (/(?:^|;\s*)pot_session=/.test(cookie)) headers.set('Cache-Control', 'private, no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
