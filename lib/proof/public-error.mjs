export function publicError(error, fallback = 'Investigation unavailable.') {
  const raw = String(error?.message || error || '');
  if (/SQLITE|D1_?ERROR|no such table|system_state/i.test(raw)) return 'Saved investigation storage is not ready. The on-chain read can be tried again.';
  return raw || fallback;
}
