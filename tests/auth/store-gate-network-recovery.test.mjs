import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
const source = readFileSync(new URL('../../js/core/store-gate/control-tienda.js', import.meta.url), 'utf8');
const runtime = source.replace(/^import \{[\s\S]*?\} from\x20\x27.*?\x27;\n/gm, '').replace(/^export \{[\s\S]*?\};\n/m, '');

function mount({ read, states }) {
  const window = new EventTarget();
  const timers = [];
  window.setTimeout = callback => timers.push(callback);
  window.addEventListener('tintin:store-gate-state', e => states.push(e.detail.state));
  const document = { documentElement: { classList: { add() {} } } };
  const run = new Function('context', 'return (async () => {const { window, document, appCheckReady, db, doc, isAccessAllowed, normalizeStoreAccessConfig, getStoreAccessConfigFromRest, subscribeSession, renderStoreClosedOverlay, removeStoreClosedOverlay, renderStoreConfigUnavailableOverlay } = context;' + runtime + '\n})()');
  void run({ window, document, appCheckReady: new Promise(() => {}), db: {}, doc: () => ({}), subscribeSession() {},
    isAccessAllowed: config => config?.__storeConfigStatus === 'ok' && config.storeOpen,
    normalizeStoreAccessConfig: (_data, status) => ({ __storeConfigStatus: status, storeOpen: false }),
    getStoreAccessConfigFromRest: read,
    renderStoreClosedOverlay() {}, removeStoreClosedOverlay() {}, renderStoreConfigUnavailableOverlay() {} });
  return { window, start: () => timers.shift()() };
}

test('REST confirma la tienda abierta sin esperar a App Check ni mostrar modo degradado', async () => {
  const states = [];
  const h = mount({ states, read: async ({ fresh }) => {
    assert.equal(fresh, false);
    return { __storeConfigStatus: 'ok', storeOpen: true };
  } });
  h.start();
  await new Promise(setImmediate);
  assert.deepEqual(states, ['allowed']);
});

test('dos reintentos concurrentes se unifican y la reconexión conserva un cierre confirmado', async () => {
  const states = [];
  const requests = [];
  const h = mount({ states, read: async ({ fresh }) => {
    requests.push(fresh);
    return fresh ? { __storeConfigStatus: 'ok', storeOpen: false } : null;
  } });
  h.start();
  await new Promise(setImmediate);
  assert.deepEqual(states, ['degraded']);
  h.window.dispatchEvent(new Event('online'));
  const a = h.window.TintinStoreGate.retryConnection();
  assert.equal(a, h.window.TintinStoreGate.retryConnection());
  await a;
  assert.deepEqual(requests, [false, true]);
  assert.deepEqual(states, ['degraded', 'closed']);
});
