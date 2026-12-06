// Contrato de la marca y política de recuperación inicial del push de checkout.
const MAX_AGE_MS = 60 * 60 * 1000;
const VERSION = 1;

function enabled(value) {
  return /^(true|on|1)$/i.test(String(value ?? '').trim());
}

export function configuredEpoch(env) {
  const epoch = String(env?.TINTIN_INITIAL_ORDER_PUSH_EPOCH ?? '').trim();
  return enabled(env?.TINTIN_PUSH_ENABLED) && /^[A-Za-z0-9_-]{8,40}$/.test(epoch) ? epoch : '';
}

export function buildInitialOrderPushIntent(env, { actor, orderId, order }) {
  const epoch = configuredEpoch(env);
  if (!epoch || actor?.role !== 'client' || actor?.origin !== 'public-checkout' ||
      !actor.uid || order?.source !== 'public-checkout-v1' || order.userId !== actor.uid ||
      !String(orderId).startsWith(`public_${actor.uid}_`)) return {};
  return { initialOrderPushVersion: VERSION, initialOrderPushEpoch: epoch };
}

// Ningún dato ausente o ambiguo autoriza un envío. El cutoff debe venir de
// Firestore (commit/createTime), no del navegador ni de una fecha del pedido.
export function classifyInitialOrderPushEligibility({ marker, epoch, committedAt, policy, device, now = Date.now() }) {
  if (marker?.initialOrderPushVersion !== VERSION || marker?.initialOrderPushEpoch !== epoch ||
      !/^[A-Za-z0-9_-]{8,40}$/.test(String(epoch ?? ''))) return 'outside_rollout';
  const committedMs = Date.parse(committedAt);
  if (!Number.isFinite(committedMs) || !Number.isFinite(now) ||
      committedMs >= now || now - committedMs >= MAX_AGE_MS) return 'outside_window';
  const enabledSinceMs = Date.parse(policy?.enabledSince);
  if (policy?.enabled !== true || policy.epoch !== epoch || !Number.isFinite(enabledSinceMs) || enabledSinceMs >= committedMs) return 'no_eligible_policy';
  const activatedMs = Date.parse(device?.subscriptionActivatedAt);
  if (device?.enabled !== true || device.epoch !== epoch || !Number.isFinite(activatedMs) || activatedMs >= committedMs) return 'no_eligible_subscription';
  return 'eligible';
}

export const INITIAL_RECOVERY_MAX_INTENTS = 3;
export const INITIAL_RECOVERY_MAX_DEVICES = 6;
const DISCOVERY_LAG_MS = 2 * 60 * 1000;
const EVENT_ID = /^public_[A-Za-z0-9_-]{2,209}$/;
const SOURCE_ID = /^EVT_[A-Za-z0-9_-]+$/;
const DESTINATION_ID = /^[a-f0-9]{40}:[a-f0-9]{16}$/;

function eligibleKeys(intent, epoch, snapshot, now) {
  if (snapshot?.canonicalCheckout !== true || snapshot?.deleted === true ||
      !Array.isArray(snapshot?.devices)) return [];
  const base = { marker: intent.marker, epoch, committedAt: intent.committedAt, now, policy: snapshot.policy };
  return [...new Set(snapshot.devices.filter(device =>
    device?.operatorAuthorized === true && DESTINATION_ID.test(device.key) &&
    classifyInitialOrderPushEligibility({ ...base, device }) === 'eligible').map(device => device.key))];
}

/**
 * Motor de recuperación inicial independiente del transporte al proveedor.
 *
 * El adaptador debe consultar solo auditLog versionado, persistir el cursor
 * junto a la reserva exclusiva del evento canónico y respetar los límites
 * de consulta. "owned" exige un documento nuevo antes de tocar el proveedor;
 * nunca permite que una reserva ambigua vencida vuelva a ser elegible.
 * Las claves enviadas refieren a la misma instancia de suscripción verificada.
 */
export async function runInitialOrderPushRecovery({ epoch, now = Date.now() }, deps) {
  const summary = { examined: 0, accepted: 0, rejected: 0, ambiguous: 0, skipped: 0 };
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(epoch ?? '')) || !Number.isFinite(now)) return summary;
  const lower = now - MAX_AGE_MS;
  const upper = now - DISCOVERY_LAG_MS;
  let remainingSendBudget = INITIAL_RECOVERY_MAX_DEVICES;
  const intents = await deps.listIntents({ epoch, afterMs: lower, throughMs: upper, limit: INITIAL_RECOVERY_MAX_INTENTS });
  for (const intent of intents.slice(0, INITIAL_RECOVERY_MAX_INTENTS)) {
    summary.examined += 1;
    const committedMs = Date.parse(intent?.committedAt);
    if (intent?.marker?.initialOrderPushVersion !== VERSION ||
        intent.marker.initialOrderPushEpoch !== epoch || !SOURCE_ID.test(intent.sourceId || '') ||
        !EVENT_ID.test(intent.orderId || '') || !(committedMs > lower && committedMs <= upper)) {
      summary.skipped += 1;
      continue;
    }
    const initial = await deps.readDeliverySnapshot(intent.orderId);
    const first = eligibleKeys(intent, epoch, initial, now);
    const eventId = `order.created:${intent.orderId}`;
    if (initial?.overBudget || !first.length || first.length > INITIAL_RECOVERY_MAX_DEVICES) {
      const recorded = await deps.noteIneligible(intent, initial?.overBudget || first.length ? 'over_device_budget' : 'no_proved_recipient');
      if (recorded === false) break;
      summary.skipped += 1;
      continue;
    }
    if (first.length > remainingSendBudget) break;
    const reservation = await deps.reserveOnce({ intent, eventId, keys: first });
    if (reservation?.state === 'conflict') break;
    if (reservation?.state !== 'owned' || !reservation.owner) { summary.skipped += 1; continue; }

    // La reserva se hizo antes del primer intento. Si el proceso muere acá
    // se conserva como ambigua; un reinicio nunca presume que no hubo envío.
    const outcomes = [];
    for (const key of first) {
      const latest = await deps.readDeliverySnapshot(intent.orderId, key);
      if (!eligibleKeys(intent, epoch, latest, now).includes(key)) {
        outcomes.push({ key, state: 'no_longer_eligible' });
        continue;
      }
      remainingSendBudget -= 1;
      let result;
      try {
        result = await deps.deliverOnce({ eventId, orderId: intent.orderId, key, owner: reservation.owner, epoch, committedAt: intent.committedAt });
      } catch {
        result = 'ambiguous';
      }
      const state = ['accepted', 'rejected'].includes(result) ? result : 'ambiguous';
      outcomes.push({ key, state });
      summary[state] += 1;
    }
    // Solamente "rejected" significa rechazo explícito, no timeout ni fallo
    // de persistencia. No se programan más intentos desde este motor inicial.
    await deps.recordOutcomes({ eventId, owner: reservation.owner, outcomes });
  }
  return summary;
}


export function runConfiguredInitialOrderPushRecovery(env, deps, { now } = {}) {
  return runInitialOrderPushRecovery({ epoch: configuredEpoch(env), now }, deps);
}

export const INITIAL_RECOVERY_PENDING = 'initial_recovery_uncertain';

/** Query only the stamped audit subset; cursor points to a fully settled or
 * exclusively reserved marker. Never advance past an unrecorded marker. */
export function buildInitialOrderPushDiscoveryQuery({ epoch, afterMs, throughMs, limit, cursor }) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(epoch ?? '')) ||
      !Number.isFinite(afterMs) || !Number.isFinite(throughMs) || afterMs >= throughMs ||
      !Number.isInteger(limit) || limit < 1 || limit > INITIAL_RECOVERY_MAX_INTENTS) {
    throw new TypeError('Invalid initial push discovery bounds');
  }
  const query = {
    select: { fields: ['entityId', 'initialOrderPushVersion', 'initialOrderPushEpoch', 'initialOrderPushAt'].map(fieldPath => ({ fieldPath })) },
    from: [{ collectionId: 'auditLog' }],
    where: { compositeFilter: { op: 'AND', filters: [
      { fieldFilter: { field: { fieldPath: 'initialOrderPushEpoch' }, op: 'EQUAL', value: { stringValue: epoch } } },
      { fieldFilter: { field: { fieldPath: 'initialOrderPushVersion' }, op: 'EQUAL', value: { integerValue: String(VERSION) } } },
      { fieldFilter: { field: { fieldPath: 'initialOrderPushAt' }, op: 'GREATER_THAN', value: { timestampValue: new Date(afterMs).toISOString() } } },
      { fieldFilter: { field: { fieldPath: 'initialOrderPushAt' }, op: 'LESS_THAN_OR_EQUAL', value: { timestampValue: new Date(throughMs).toISOString() } } },
    ] } },
    orderBy: ['initialOrderPushAt', '__name__'].map(fieldPath => ({ field: { fieldPath }, direction: 'ASCENDING' })),
    limit,
  };
  if (cursor) {
    if (!Number.isFinite(Date.parse(cursor.timestamp)) ||
        !/^projects\/[A-Za-z0-9_-]+\/databases\/\(default\)\/documents\/auditLog\/EVT_[A-Za-z0-9_-]+$/.test(cursor.reference)) {
      throw new TypeError('Invalid initial push cursor');
    }
    query.startAt = { before: false, values: [{ timestampValue: cursor.timestamp }, { referenceValue: cursor.reference }] };
  }
  return query;
}

/** Stamp plans for already-authorized config and registration mutations.
 * Adapters must persist the server stamp in the same write as the change.
 * Old records stay ineligible until encountered on the legitimate write path. */
export function initialPushStampAction({ epoch, previous, next, kind }) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(epoch ?? ''))) return 'untouched';
  if (next?.enabled !== true) return 'disable';
  if (kind === 'policy') {
    return previous?.enabled === true && previous?.epoch === epoch &&
      Number.isFinite(Date.parse(previous.enabledSince)) ? 'preserve' : 'stamp';
  }
  if (kind === 'device' && next.key && next.uid) {
    return previous?.enabled === true && previous?.epoch === epoch &&
      previous?.key === next.key && previous?.uid === next.uid &&
      Number.isFinite(Date.parse(previous.subscriptionActivatedAt)) ? 'preserve' : 'stamp';
  }
  return 'untouched';
}
