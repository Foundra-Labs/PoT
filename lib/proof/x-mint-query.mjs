/** Shared exact-mint X search query and matcher. Callers must already know the mint is valid. */
export function exactMintQuery(mint) {
  return '("' + mint + '" OR url:"' + mint + '") -is:retweet';
}

export function exactMintPattern(mint) {
  return new RegExp('(?:^|[^A-Za-z0-9])' + mint + '(?![A-Za-z0-9])');
}
