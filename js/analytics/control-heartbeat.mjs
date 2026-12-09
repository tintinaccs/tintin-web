export const MIN_HEARTBEAT_INTERVAL_MS = 20_000;

export function heartbeatDecision({
  inFlight = false,
  lastWriteAt = 0,
  now = Date.now(),
  minIntervalMs = MIN_HEARTBEAT_INTERVAL_MS
} = {}) {
  if (inFlight) return { allowed: false, reason: 'in-flight' };
  if (lastWriteAt && now - lastWriteAt < minIntervalMs) {
    return { allowed: false, reason: 'rule-throttle-window' };
  }
  return { allowed: true, reason: 'eligible' };
}


export function activityRetryAt(status, retryAfter, now = Date.now()) {
  if (status !== 429 && status !== 503) return 0;
  const header = String(retryAfter || '').trim();
  const requestedMs = /^\d+$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - now;
  // La telemetría opcional no repite peticiones cada 20 s si la base no
  // puede atenderlas. Un 429 puede pedir la espera de toda la ventana.
  const minimumMs = status === 503 ? 5 * 60 * 1000 : 60 * 1000;
  return now + Math.min(86_400_000, Math.max(minimumMs, requestedMs || 0));
}
