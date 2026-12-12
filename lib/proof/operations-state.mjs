/** A saved schedule registration is historical metadata, not a live scheduler read. */
export function scheduleRegistration(value) {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit ? value : null;
  const id = text(record.id, 200);
  const date = text(record.recordedAt, 100), at = date ? Date.parse(date) : NaN;
  return {
    registered: Boolean(id), id,
    currentStatus: 'unverified',
    recordedEnabled: id && typeof record.enabled === 'boolean' ? record.enabled : null,
    recordedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
    schedule: id ? text(record.schedule, 1000) : null,
    timezone: id ? text(record.timezone, 100) : null,
  };
}
