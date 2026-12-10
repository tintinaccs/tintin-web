import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ADMIN_RUNTIME_CHECK_IDS,
  classifyAdminRuntimeError,
  compactAdminRuntimeChecks,
  runAdminRuntimeChecks,
} from '../../cloudflare/admin-runtime-health.js';
import { handlePublicHealth } from '../../functions/api/health.js';
import { onRequest as adminRuntimeHealthRequest } from '../../functions/api/admin-runtime-health.js';
import { onRequest as systemHealthRequest } from '../../functions/api/system-health.js';

test('admin runtime health recorre todas las superficies sin devolver datos', async () => {
  const calls = [];
  const access = {
    async get(_env, path) {
      calls.push(['get', path]);
      return null;
    },
    async list(_env, path, pageSize) {
      calls.push(['list', path, pageSize]);
      return [];
    },
  };

  const report = await runAdminRuntimeChecks({}, { access });
  assert.equal(report.ok, true);
  assert.deepEqual(report.failed, []);
  assert.deepEqual(Object.keys(report.checks), ADMIN_RUNTIME_CHECK_IDS);
  assert.deepEqual(compactAdminRuntimeChecks(report), Object.fromEntries(ADMIN_RUNTIME_CHECK_IDS.map(id => [id, true])));
  assert.ok(calls.some(([, path]) => path === 'visualBuilderPages/index'));
  assert.ok(calls.some(([, path]) => path === 'visualBuilderDrafts/index'));
  assert.ok(calls.some(([, path]) => path === 'visualBuilderHistory'));
  assert.ok(calls.some(([, path]) => path === 'reviewRecords'));
  assert.ok(calls.some(([, path]) => path === 'likeRecords'));
});

test('admin runtime health calienta OAuth primero y limita la concurrencia de lecturas', async () => {
  let tokenWarmed = false;
  let active = 0;
  let maximumActive = 0;
  const read = async path => {
    if (path === 'products') {
      await new Promise(resolve => setTimeout(resolve, 5));
      tokenWarmed = true;
      return [];
    }
    assert.equal(tokenWarmed, true, 'la primera lectura debe completar antes de las concurrentes');
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active -= 1;
    return [];
  };
  const report = await runAdminRuntimeChecks({}, {
    access: {
      get: (_env, path) => read(path),
      list: (_env, path) => read(path),
    },
  });

  assert.equal(report.ok, true);
  assert.ok(maximumActive > 1, 'las lecturas posteriores al calentamiento se agrupan');
  assert.ok(maximumActive <= 4, `la concurrencia debe quedar acotada a cuatro, obtuvo ${maximumActive}`);
});

test('un fallo de un módulo queda aislado y los demás probes siguen corriendo', async () => {
  const visited = [];
  const access = {
    async get(_env, path) {
      visited.push(path);
      return null;
    },
    async list(_env, path) {
      visited.push(path);
      if (path === 'orders') throw new Error('Firestore LIST falló (503)');
      return [];
    },
  };

  const report = await runAdminRuntimeChecks({}, { access });
  assert.equal(report.ok, false);
  assert.deepEqual(report.failed, ['orders']);
  assert.equal(report.checks.orders.ok, false);
  assert.equal(report.checks.orders.code, 'firestore_unavailable');
  assert.equal(report.checks.visualBuilder.ok, true);
  assert.ok(visited.includes('emailLogs'));
  assert.ok(visited.includes('visualBuilderHistory'));
});

test('clasificación de fallos no expone detalles internos como contrato público', () => {
  assert.equal(classifyAdminRuntimeError(new Error('FIREBASE_SERVICE_ACCOUNT_KEY no está configurada')), 'service_account_config');
  assert.equal(classifyAdminRuntimeError(new Error('No se pudo autenticar la cuenta de servicio de Firebase')), 'service_account_auth');
  assert.equal(classifyAdminRuntimeError(new Error('Firestore GET falló (500)')), 'firestore_unavailable');
  assert.equal(classifyAdminRuntimeError(new Error('fetch failed')), 'network_unavailable');
  assert.equal(classifyAdminRuntimeError(new Error('otra cosa')), 'runtime_check_failed');
});

test('el health privado exige una sesión real de Super Admin', async () => {
  const request = new Request('https://tintinaccesorios.pages.dev/api/admin-runtime-health', {
    method: 'GET',
    headers: { origin: 'https://tintinaccesorios.pages.dev' },
  });
  const response = await adminRuntimeHealthRequest({ request, env: {} });
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'authentication_required');
  assert.match(payload.requestId, /^admin-health-/);
});

test('system-health clasifica una petición sin token como autenticación requerida', async () => {
  const request = new Request('https://tintinaccesorios.pages.dev/api/system-health', {
    method: 'GET',
    headers: { origin: 'https://tintinaccesorios.pages.dev' },
  });
  const response = await systemHealthRequest({ request, env: {} });
  const payload = await response.json();
  assert.equal(response.status, 401);
  assert.equal(payload.ok, false);
});

test('el flujo de conexiones envía Bearer Firebase a sus probes protegidos', () => {
  const source = readFileSync(new URL('../../js/admin/flujo-conexiones/flujo-conexiones-admin.js', import.meta.url), 'utf8');
  assert.match(source, /user\.getIdToken\(\)/);
  assert.match(source, /authorization: `Bearer \$\{idToken\}`/);
  assert.match(source, /credentials: 'same-origin'/);
});


test('salud pública reutiliza sólo resultados positivos y conserva el HEAD y no-store', async () => {
  let snapshot;
  let runs = 0;
  let healthy = true;
  const env = Object.fromEntries([
    'FIREBASE_SERVICE_ACCOUNT_KEY', 'RESEND_API_KEY', 'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET',
  ].map(key => [key, 'test']));
  const opts = {
    cacheStorage: { open: async () => ({
      match: async () => snapshot?.clone(),
      put: async (_key, response) => { snapshot = response.clone(); },
    }) },
    readChecks: async () => {
      runs++;
      return { ok: healthy, checks: Object.fromEntries(ADMIN_RUNTIME_CHECK_IDS.map(id => [id, { ok: healthy }])) };
    },
  };
  const send = (method = 'GET') => handlePublicHealth({
    request: new Request('https://shop.test/api/health', { method }), env,
  }, opts);
  const first = await send();
  assert.equal(first.status, 200);
  assert.match(first.headers.get('cache-control'), /no-store/);
  assert.match(snapshot.headers.get('cache-control'), /max-age=30/);
  const head = await send('HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(runs, 1);

  snapshot = undefined;
  healthy = false;
  assert.equal((await send()).status, 503);
  assert.equal(snapshot, undefined);
  healthy = true;
  assert.equal((await send()).status, 200);
  assert.equal(runs, 3);
});
