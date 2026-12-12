const checkedAt = { market: null, scanner: null };

export function noteCacheAge(kind, seconds) {
  if ((kind === 'market' || kind === 'scanner') && Number.isSafeInteger(seconds) && seconds > 0) checkedAt[kind] = seconds;
}

export function cacheAgeSeconds(kind, now = Date.now()) {
  const checked = checkedAt[kind];
  if (!Number.isSafeInteger(checked)) return null;
  const age = Math.floor(now / 1000) - checked;
  return age >= 0 ? age : null;
}
