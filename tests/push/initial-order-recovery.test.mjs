import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { encodeFirestoreFields } from '../../cloudflare/firebase-admin-ligero.js';
import { firestoreAdminBatchCommit } from '../../cloudflare/firestore-admin-batch.js';
import { initialPushStampAction, runConfiguredInitialOrderPushRecovery, runInitialOrderPushRecovery } from '../../cloudflare/initial-order-push-intent.mjs';

const epoch = 'fixtures_v1';
const now = Date.parse('2026-12-06T10:20:00Z');
const committedAt = '2026-12-06T10:10:00Z';
const earlier = '2026-12-06T10:09:00Z';
const key = 'a'.repeat(40) + ':' + 'b'.repeat(16);
const device = { key, epoch, enabled: true, operatorAuthorized: true, subscriptionActivatedAt: earlier };
const policy = { epoch, enabled: true, enabledSince: earlier };
const marker = { initialOrderPushVersion: 1, initialOrderPushEpoch: epoch };
const orderId = 'public_fixture_request';
const intent = { sourceId: 'EVT_fixture', orderId, marker, committedAt };

function fixture({ intents = [intent], snapshot = () => ({ canonicalCheckout: true, policy, devices: [device] }), deliver, afterReserve, close } = {}) {
  const journal = new Map();
  const calls = [];
  let reads = 0;
  const skipped = [];
  const deps = {
    listIntents: async options => {
      assert.deepEqual(options, { epoch, afterMs: now - 3600000, throughMs: now - 120000, limit: 3 });
      return intents;
    },
    readDeliverySnapshot: async (id, onlyKey) => { reads++; return snapshot(id, onlyKey, reads); },
    reserveOnce: async ({ eventId, keys }) => {
      if (journal.has(eventId)) return { state: 'exists' };
      journal.set(eventId, { state: 'sending', keys });
      if (afterReserve) await afterReserve();
      return { state: 'owned', owner: 'fixture-lease' };
    },
    noteIneligible: async (...args) => skipped.push(args),
    deliverOnce: async options => { calls.push(options); return deliver ? deliver(options) : 'accepted'; },
    recordOutcomes: async ({ eventId, owner, outcomes }) => {
      if (close) await close();
      assert.equal(owner, 'fixture-lease');
      journal.set(eventId, { state: 'closed', outcomes });
    },
  };
  return { deps, calls, journal, skipped, get reads() { return reads; } };
}

test('dos consumidores o dos ejecuciones solo reclaman una vez y preservan la clave del checkout', async () => {
  const { deps, calls, journal } = fixture();
  const summaries = await Promise.all([
    runInitialOrderPushRecovery({ epoch, now }, deps),
    runInitialOrderPushRecovery({ epoch, now }, deps),
  ]);
  assert.equal(summaries[0].accepted + summaries[1].accepted, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].eventId, `order.created:${orderId}`);
  assert.equal(calls[0].key, key);
  await runInitialOrderPushRecovery({ epoch, now }, deps);
  assert.equal(calls.length, 1);
  assert.equal(journal.size, 1);
});

test('no repite una reserva inconclusa ni una entrega sin respuesta, aun si se pierde la escritura de cierre', async () => {
  const crash = fixture({ afterReserve: () => { throw new Error('launch lost'); } });
  await assert.rejects(runInitialOrderPushRecovery({ epoch, now }, crash.deps), /launch lost/);
  await runInitialOrderPushRecovery({ epoch, now }, crash.deps);
  assert.equal(crash.calls.length, 0);

  const ambiguous = fixture({ deliver: () => { throw new Error('no provider response'); }, close: () => { throw new Error('no commit ack'); } });
  await assert.rejects(runInitialOrderPushRecovery({ epoch, now }, ambiguous.deps), /no commit ack/);
  await runInitialOrderPushRecovery({ epoch, now }, ambiguous.deps);
  assert.equal(ambiguous.calls.length, 1);
  assert.equal(ambiguous.journal.get(`order.created:${orderId}`).state, 'sending');
});

test('el límite de lote y transporte no se supera y rechazos explícitos no se confunden con ACK', async () => {
  const all = Array.from({ length: 5 }, (_, i) => ({ ...intent, sourceId: 'EVT_fixture_' + i, orderId: orderId + i }));
  const devices = Array.from({ length: 3 }, (_, i) => ({ ...device, key: String(i).repeat(40) + ':' + 'a'.repeat(16) }));
  const state = fixture({ intents: all, snapshot: () => ({ canonicalCheckout: true, policy, devices }), deliver: () => 'rejected' });
  const result = await runInitialOrderPushRecovery({ epoch, now }, state.deps);
  assert.equal(result.examined, 3);
  assert.equal(result.rejected, 6);
  assert.equal(result.ambiguous, 0);
  assert.equal(state.calls.length, 6);
  assert.equal(state.journal.size, 2);
});

test('descubre solo nuevos marcadores y revalida pausa/revocación/cambio de cuenta antes de enviar', async () => {
  for (const altered of [
    { policy: { epoch, enabled: false, enabledSince: earlier }, devices: [device] },
    { policy, devices: [{ ...device, enabled: false }] },
    { policy, devices: [{ ...device, operatorAuthorized: false }] },
    { policy, devices: [{ ...device, key: 'c'.repeat(40) + ':' + 'b'.repeat(16) }] },
    { policy, devices: [{ ...device, subscriptionActivatedAt: '2026-12-06T10:11:00Z' }] },
  ]) {
    const f = fixture({ intents: [{ ...intent, marker: {} }, intent], snapshot: (_id, onlyKey) =>
      onlyKey ? { canonicalCheckout: true, ...altered } : { canonicalCheckout: true, policy, devices: [device] } });
    const r = await runInitialOrderPushRecovery({ epoch, now }, f.deps);
    assert.equal(r.examined, 2);
    assert.equal(f.calls.length, 0);
    assert.equal(f.journal.size, 1);
  }
});

test('Firestore REST agrega REQUEST_TIME a la escritura existente solamente para la marca de auditoría', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const env = { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'fixture-phase2', client_email: 'fixture@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }) };
  const writes = [
    { path: 'orders/public_fixture_request', fields: encodeFirestoreFields(marker), currentDocument: { exists: false } },
    { path: 'auditLog/EVT_fixture', fields: encodeFirestoreFields(marker), currentDocument: { exists: false } },
    { path: 'auditLog/EVT_historical', fields: encodeFirestoreFields({}) },
  ];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.equal(new URL(url).hostname, 'oauth2.googleapis.com');
    return Response.json({ access_token: 'fixture-only', expires_in: 3600 });
  };
  try {
    await firestoreAdminBatchCommit(env, writes, { fetchImpl: async (url, request) => {
      assert.equal(new URL(url).hostname, 'firestore.googleapis.com');
      const payload = JSON.parse(request.body).writes;
      assert.equal(payload.length, 3);
      assert.equal(payload[0].updateTransforms, undefined);
      assert.equal(payload[2].updateTransforms, undefined);
      assert.deepEqual(payload[1].currentDocument, { exists: false });
      assert.deepEqual(payload[1].updateTransforms, [{ fieldPath: 'initialOrderPushAt', setToServerValue: 'REQUEST_TIME' }]);
      return Response.json({ writeResults: [{}, {}, {}] });
    } });
  } finally { globalThis.fetch = previousFetch; }
});


test('renovar el registro original preserva su sello; alta, reactivación, epoch, token o cuenta nuevos lo reemplazan', () => {
  const existing = { ...device, uid: 'fixture-owner' };
  const check = (previous, next, kind='device') => initialPushStampAction({ epoch, previous, next, kind });
  assert.equal(check(existing, existing), 'preserve');
  for (const previous of [null, { ...existing, epoch: 'fixtures_old' }, { ...existing, enabled: false },
    { ...existing, key: 'c'.repeat(40) + ':' + 'b'.repeat(16) }, { ...existing, uid: 'another-fixture' },
    { ...existing, subscriptionActivatedAt: null }]) {
    assert.equal(check(previous, existing), 'stamp');
  }
  assert.equal(check(existing, { ...existing, enabled: false }), 'disable');
  assert.equal(check(policy, policy, 'policy'), 'preserve');
  assert.equal(check({ ...policy, enabled: false }, policy, 'policy'), 'stamp');
  assert.equal(check({ ...policy, enabledSince: null }, policy, 'policy'), 'stamp');
  assert.equal(check(policy, { ...policy, enabled: false }, 'policy'), 'disable');
});


test('ejecución fría sin bandera válida no hace lecturas, reservas ni llamadas', async () => {
  const offline = new Proxy({}, {get() { throw new Error('no I/O allowed with flag off'); }});
  for (const env of [{}, { TINTIN_PUSH_ENABLED:'false', TINTIN_INITIAL_ORDER_PUSH_EPOCH:epoch },
      { TINTIN_PUSH_ENABLED:'true' }, { TINTIN_PUSH_ENABLED:'true', TINTIN_INITIAL_ORDER_PUSH_EPOCH:'?' }]) {
    assert.deepEqual(await runConfiguredInitialOrderPushRecovery(env, offline, { now }), { examined:0, accepted:0, rejected:0, ambiguous:0, skipped:0 });
  }
});
