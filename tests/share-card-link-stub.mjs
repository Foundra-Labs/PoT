import { createElement } from 'react';

/** Closed share trigger for server renders that do not load the modal stylesheet. */
export function ShareCardLink({ mint = '', snapshot = '', className = 'pot-link' }) {
  const href = '/receipt/' + mint + (snapshot ? '?snapshot=' + snapshot : '');
  return createElement('a', { className, href }, 'Share receipt');
}
