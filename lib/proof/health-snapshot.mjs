/** Last public health result seen in this isolate. Anything other than ok is degraded. */
let snapshot = 'degraded';

export function noteHealthSnapshot(status) {
  snapshot = status === 'ok' ? 'ok' : 'degraded';
}

export function currentHealthSnapshot() {
  return snapshot;
}
