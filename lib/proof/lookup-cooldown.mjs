/** A provider cooldown is retried quietly. The first view does not show the wait message. */
/** A 429 cooldown serves the saved case. Any other failure does not. */
export function cachedReportOnCooldown(error, cached) {
  if (!error || error.status !== 429) return null;
  return cached || null;
}

export function lookupCooldownWait(message) {
  const match = /Please wait (\d+) seconds between fresh lookups/.exec(String(message || ''));
  if (!match) return 0;
  const seconds = Number(match[1]);
  return Number.isInteger(seconds) && seconds > 0 && seconds <= 120 ? seconds * 1000 : 0;
}
