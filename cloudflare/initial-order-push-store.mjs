import { decodeFirestoreFields, encodeFirestoreFields } from './firebase-admin-ligero.js';
import { eventDocumentId } from './nucleo-push.js';
import { buildInitialOrderPushDiscoveryQuery, INITIAL_RECOVERY_PENDING } from './initial-order-push-intent.mjs';

const clock = value => Date.parse(value);
// Firestore ordena hasta nanosegundos; Date.parse trunca a milisegundos.
const precise = timestamp => String(timestamp).replace(/(?:\.(\d{1,9}))?Z$/, (_, fraction) => '.' + (fraction || '').padEnd(9, '0') + 'Z');
const before = (one, two) => precise(one.timestamp) < precise(two.timestamp) ||
  (precise(one.timestamp) === precise(two.timestamp) && one.reference < two.reference);

/**
 * Server-side CAS adapter. get/query/commit are explicitly injected; this
 * module does not connect to Firestore or install a scheduler by itself.
 */
export function createInitialOrderPushStore({ projectId, epoch }, { get, query, commit }) {
  if (!/^[A-Za-z0-9_-]+$/.test(projectId) || !/^[A-Za-z0-9_-]{8,40}$/.test(epoch)) throw new TypeError('Invalid recovery scope');
  const cursorPath = `syncMeta/initialOrderPushCursor_${epoch}`;
  const prefix = `projects/${projectId}/databases/(default)/documents/auditLog/`;
  const leases = new Map();
  const listed = new Map();
  let cursorSnapshot;
  let position;
  let halted = false;
  const conflict = error => error?.code === 'version_conflict' || error?.status === 409;
  const cursorOf = document => ({ timestamp: document?.fields?.initialOrderPushAt?.timestampValue, reference: document.name });

  async function listIntents(bounds) {
    if (bounds.epoch !== epoch) throw new TypeError('Invalid recovery epoch');
    cursorSnapshot = await get(cursorPath);
    position = cursorSnapshot ? decodeFirestoreFields(cursorSnapshot.fields) : null;
    if (position && (!position.reference?.startsWith(prefix) || !Number.isFinite(clock(position.timestamp)))) {
      throw new Error('Invalid stored recovery watermark');
    }
    if (position && clock(position.timestamp) > bounds.throughMs) return [];
    const raw = await query(buildInitialOrderPushDiscoveryQuery({
      ...bounds,
      cursor: position && clock(position.timestamp) > bounds.afterMs ? position : null,
    }));
    return raw.slice(0, bounds.limit).map(document => {
      const fields = decodeFirestoreFields(document.fields);
      const sourceId = String(document.name || '').slice(prefix.length);
      if (!document.name?.startsWith(prefix) || !/^EVT_[A-Za-z0-9_-]+$/.test(sourceId)) {
        throw new Error('Unexpected recovery source');
      }
      const intent = {
        sourceId, orderId: fields.entityId, committedAt: fields.initialOrderPushAt,
        marker: {
          initialOrderPushEpoch: fields.initialOrderPushEpoch,
          initialOrderPushVersion: fields.initialOrderPushVersion,
        },
      };
      listed.set(intent, cursorOf(document));
      return intent;
    });
  }

  async function move(intent, writes = []) {
    const next = listed.get(intent);
    if (halted || !next || (position && !before(position, next))) return null;
    if (cursorSnapshot && !cursorSnapshot.updateTime) throw new Error('Missing cursor revision');
    const cursorWrite = {
      path: cursorPath,
      fields: encodeFirestoreFields({ ...next }),
      currentDocument: cursorSnapshot ? { updateTime: cursorSnapshot.updateTime } : { exists: false },
    };
    try {
      const response = await commit([...writes, cursorWrite]);
      const cursorTime = response?.writeResults?.[writes.length]?.updateTime;
      if (!cursorTime) throw new Error('Uncertain recovery cursor commit');
      cursorSnapshot = { fields: cursorWrite.fields, updateTime: cursorTime };
      position = next;
      return response.writeResults;
    } catch (error) {
      halted = true;
      if (conflict(error)) return null;
      throw error;
    }
  }

  async function noteIneligible(intent, reason) {
    if (halted || !listed.has(intent) || !['no_proved_recipient', 'over_device_budget'].includes(reason)) return false;
    // La falta de prueba para recuperar NO demuestra que el productor
    // canónico deba omitir este pedido. No crear ni tocar pushEvents.
    return Boolean(await move(intent));
  }

  async function reserveOnce({ intent, eventId, keys }) {
    if (halted || !listed.has(intent) || eventId !== `order.created:${intent.orderId}`) return { state: 'conflict' };
    const eventPath = `pushEvents/${await eventDocumentId(eventId)}`;
    // Both current checkout producers and scheduled recovery use this key.
    // The existence precondition prevents a race with normal senders.
    if (await get(eventPath)) return { state: await move(intent) ? 'exists' : 'conflict' };
    const owner = crypto.randomUUID();
    const now = new Date();
    const fields = encodeFirestoreFields({
      eventId, type: 'order.created', orderId: intent.orderId,
      status: INITIAL_RECOVERY_PENDING, recoveryMode: 'initial-one-shot',
      claimId: owner, attempts: 1, createdAt: now, updatedAt: now,
      successCount: 0, failureCount: 0, initialExpectedTargets: keys.length,
    });
    const results = await move(intent, [{ path: eventPath, fields, currentDocument: { exists: false } }]);
    if (!results) return { state: 'conflict' };
    const version = results[0]?.updateTime;
    if (!version) throw new Error('Uncertain recovery reservation');
    leases.set(owner, { eventId, eventPath, version });
    return { state: 'owned', owner };
  }

  async function recordOutcomes({ eventId, owner, outcomes }) {
    const lease = leases.get(owner);
    if (lease?.eventId !== eventId) throw new Error('Unknown initial push reservation');
    const count = state => outcomes.filter(receipt => receipt.state === state).length;
    const successCount = count('accepted');
    const rejectedCount = count('rejected');
    const ambiguousCount = count('ambiguous');
    const skippedCount = count('no_longer_eligible');
    const summary = {
      updatedAt: new Date(), successCount, failureCount: rejectedCount + ambiguousCount,
      ambiguousCount, skippedCount, status: ambiguousCount ? INITIAL_RECOVERY_PENDING :
        (successCount && !rejectedCount ? 'sent' : 'initial_recovery_closed'),
    };
    try {
      await commit([{
        path: lease.eventPath, fields: encodeFirestoreFields(summary), mergeFields: Object.keys(summary),
        currentDocument: { updateTime: lease.version },
      }]);
    } finally {
      leases.delete(owner);
    }
  }

  return { listIntents, noteIneligible, reserveOnce, recordOutcomes };
}
