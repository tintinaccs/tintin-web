import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeFirestoreFields, encodeFirestoreFields } from '../../cloudflare/firebase-admin-ligero.js';
import { eventDocumentId } from '../../cloudflare/nucleo-push.js';
import { createInitialOrderPushStore } from '../../cloudflare/initial-order-push-store.mjs';
import { runInitialOrderPushRecovery } from '../../cloudflare/initial-order-push-intent.mjs';

const projectId = 'demo-tintin-initial-fixture';
const epoch = 'fixture_epoch_new';
const cursorPath = 'syncMeta/initialOrderPushCursor_' + epoch;
const now = Date.parse('2026-12-06T10:20:00Z');
const at = '2026-12-06T10:10:00Z';
const before = '2026-12-06T10:09:00Z';
const key = '1'.repeat(40) + ':' + 'a'.repeat(16);
const prefix = `projects/${projectId}/databases/(default)/documents/`;
const audit = (id, version = 1, recordEpoch = epoch) => ({
  name: prefix + 'auditLog/EVT_' + id,
  fields: encodeFirestoreFields({
    initialOrderPushVersion: version, initialOrderPushEpoch: recordEpoch,
    initialOrderPushAt: new Date(at), entityId: 'public_fixture_' + id,
  }),
});
const snapshot = { canonicalCheckout: true, policy: { epoch, enabled: true, enabledSince: before },
  devices: [{ epoch, key, operatorAuthorized: true, enabled: true, subscriptionActivatedAt: before }] };

function fake({ rows = [audit('alpha'), audit('beta')], failClose = false } = {}) {
  let seq = 0;
  const docs = new Map();
  const counts = { get: 0, query: 0, commit: 0 };
  const calls = [];
  const deps = {
    get: async path => { counts.get++; return docs.get(path) || null; },
    query: async query => {
      counts.query++;
      const names = query.where.compositeFilter.filters.map(filter => filter.fieldFilter.field.fieldPath);
      assert.deepEqual(names, ['initialOrderPushEpoch', 'initialOrderPushVersion', 'initialOrderPushAt', 'initialOrderPushAt']);
      const start = query.startAt?.values[1].referenceValue || '';
      return rows.filter(doc => doc.name > start &&
        doc.fields.initialOrderPushEpoch.stringValue === epoch &&
        doc.fields.initialOrderPushVersion.integerValue === '1').slice(0, query.limit);
    },
    commit: async writes => {
      counts.commit++;
      for (const { path, currentDocument } of writes) {
        const prior = docs.get(path);
        if (currentDocument.exists === false && prior || currentDocument.updateTime && currentDocument.updateTime !== prior?.updateTime) {
          throw Object.assign(new Error('fixture CAS'), { code: 'version_conflict' });
        }
      }
      if (failClose && writes.length === 1 && writes[0].path.startsWith('pushEvents/')) throw new Error('fixture close ACK lost');
      return { writeResults: writes.map(({ path, fields, mergeFields }) => {
        const updateTime = 'rev-' + ++seq;
        docs.set(path, { updateTime, fields: mergeFields ? { ...docs.get(path)?.fields, ...fields } : fields });
        return { updateTime };
      }) };
    },
  };
  const run = (deliver = async () => 'accepted', deliverySnapshot = snapshot) => runInitialOrderPushRecovery({ epoch, now }, {
    ...createInitialOrderPushStore({ projectId, epoch }, deps),
    readDeliverySnapshot: async (orderId, onlyKey) => typeof deliverySnapshot === 'function' ? deliverySnapshot(orderId, onlyKey) : deliverySnapshot,
    deliverOnce: async input => { calls.push(input); return deliver(input); },
  });
  return { run, docs, counts, calls, commit: deps.commit };
}

test('dos consumidores no pisan cursor ni reenvían; se omiten explícitamente época y esquema previos', async () => {
  const f = fake({ rows: [audit('alpha'), audit('beta'), audit('legacy', 0), audit('prior', 1, 'fixture_previous')] });
  await Promise.all([f.run(), f.run()]);
  await f.run();
  assert.deepEqual(f.calls.map(x => x.orderId), ['public_fixture_alpha', 'public_fixture_beta']);
  assert.match(decodeFirestoreFields(f.docs.get(cursorPath).fields).reference, /EVT_beta$/);
  assert.equal(f.docs.size, 3);
});

test('se preserva el evento de un productor normal y solo se reserva el pedido siguiente', async () => {
  const f = fake();
  const oldPath = 'pushEvents/' + await eventDocumentId('order.created:public_fixture_alpha');
  const old = { updateTime: 'already-there', fields: encodeFirestoreFields({ status: 'sent', successCount: 2 }) };
  f.docs.set(oldPath, old);
  await f.run();
  assert.equal(f.docs.get(oldPath), old);
  assert.deepEqual(f.calls.map(x => x.orderId), ['public_fixture_beta']);
});

test('si falta el ACK de cierre no existe segundo envío y se registra el cursor con la reserva original', async () => {
  const f = fake({ rows: [audit('alpha')], failClose: true });
  await assert.rejects(f.run(async () => { throw new Error('fixture provider ACK lost'); }), /fixture close ACK lost/);
  await f.run();
  assert.equal(f.calls.length, 1);
  const path = 'pushEvents/' + await eventDocumentId('order.created:public_fixture_alpha');
  const stored = decodeFirestoreFields(f.docs.get(path).fields);
  assert.equal(stored.status, 'initial_recovery_uncertain');
  assert.equal(stored.recoveryMode, 'initial-one-shot');
  assert.match(decodeFirestoreFields(f.docs.get(cursorPath).fields).reference, /EVT_alpha$/);
});


test('sin audiencia probada, el cursor avanza sin bloquear la reserva del productor normal', async () => {
  const f = fake({ rows: [audit('alpha')] });
  const outcome = await f.run(undefined, { ...snapshot, devices: [{ ...snapshot.devices[0], epoch: 'fixture_previous' }] });
  assert.equal(outcome.skipped, 1);
  assert.equal(f.calls.length, 0);
  const path = 'pushEvents/' + await eventDocumentId('order.created:public_fixture_alpha');
  assert.equal(f.docs.has(path), false);
  // Misma precondición de alta de claimEvent: el productor que llegó
  // tarde aún puede ganar su reserva exacta.
  await f.commit([{ path, currentDocument: { exists: false }, fields: encodeFirestoreFields({ status: 'processing' }) }]);
  await f.run();
  assert.equal(f.calls.length, 0);
  assert.equal(decodeFirestoreFields(f.docs.get(path).fields).status, 'processing');
  assert.match(decodeFirestoreFields(f.docs.get(cursorPath).fields).reference, /EVT_alpha$/);
});

test('el cursor respeta microsegundos aunque el ID siguiente ordene antes', async () => {
  const later = audit('alpha');
  const earlier = audit('beta');
  earlier.fields.initialOrderPushAt.timestampValue = '2026-12-06T10:10:00.000001Z';
  later.fields.initialOrderPushAt.timestampValue = '2026-12-06T10:10:00.000002Z';
  const f = fake({ rows: [earlier, later] });
  await f.run();
  assert.deepEqual(f.calls.map(x => x.orderId), ['public_fixture_beta', 'public_fixture_alpha']);
  assert.match(decodeFirestoreFields(f.docs.get(cursorPath).fields).reference, /EVT_alpha$/);
});

test('revocar el segundo token mientras FCM confirma el primero evita su envío', async () => {
  const f = fake({ rows: [audit('alpha')] });
  const second = { ...snapshot.devices[0], key: '2'.repeat(40) + ':' + 'b'.repeat(16) };
  let revoked = false;
  const result = await f.run(async () => { revoked = true; return 'accepted'; }, (_id, onlyKey) => ({
    ...snapshot,
    devices: !onlyKey ? [...snapshot.devices, second] : [
      onlyKey === second.key ? { ...second, enabled: !revoked } : snapshot.devices[0],
    ],
  }));
  assert.deepEqual(f.calls.map(x => x.key), [key]);
  assert.equal(result.accepted, 1);
});

test('el timeout durante el proveedor se registra ambiguo y no provoca otro intento', async () => {
  const f = fake({ rows: [audit('alpha')] });
  const result = await f.run(async () => { throw new DOMException('fixture deadline', 'TimeoutError'); });
  await f.run();
  assert.equal(result.ambiguous, 1);
  assert.equal(f.calls.length, 1);
});

test('una cohorte sobre el límite no envía a un subconjunto arbitrario', async () => {
  const f = fake({ rows: [audit('alpha')] });
  assert.equal((await f.run(undefined, { overBudget: true })).skipped, 1);
  assert.equal(f.calls.length, 0);
  const path = 'pushEvents/' + await eventDocumentId('order.created:public_fixture_alpha');
  assert.equal(f.docs.has(path), false);
  assert.match(decodeFirestoreFields(f.docs.get(cursorPath).fields).reference, /EVT_alpha$/);
});
