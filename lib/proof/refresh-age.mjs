/** Honest age of a fetch. Under a minute stays in seconds. */
export function updatedAgo(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0 || at > now) return '';
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 60) return 'Updated ' + seconds + 's ago';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return 'Updated ' + minutes + 'm ago';
  return 'Updated ' + Math.floor(minutes / 60) + 'h ago';
}

export function updatedMinutesAgo(at, now = Date.now()) {
  return updatedAgo(at, now);
}

/**
 * A failed refresh keeps the previous age visible and does not call it current.
 * @param {{ at?: number, now?: number, failed?: boolean }} [input]
 */
export function refreshLabel({ at, now = Date.now(), failed = false } = {}) {
  const age = updatedAgo(at, now).replace(/^Updated /, '');
  if (failed) return age ? 'Could not refresh. Last update ' + age : 'Could not refresh.';
  return updatedAgo(at, now);
}

/** A stored view, not a failed refresh. */
export function savedAgo(at, now = Date.now()) {
  const age = updatedAgo(at, now).replace(/^Updated /, '');
  return age ? 'Saved ' + age : '';
}
