/**
 * TINTIN — Control automático para todas las páginas públicas.
 *
 * Antes de habilitar la página espera:
 * 1) la sesión real de Firebase;
 * 2) settings/storeGate, el documento público mínimo.
 *
 * Ante cualquier error queda bloqueada. Nunca supone que la tienda está abierta.
 */
import { onAppCheckSnapshot as onSnapshot } from '../firebase/suscripcion-app-check.js?v=tintin-20261017-domain-cutover-1';
import { auth, db, appCheckReady } from '../firebase/firebase.js?v=tintin-20261017-domain-cutover-1';
import { AUTH_STATES, subscribeSession } from '../auth/coordinador-sesion.js?v=tintin-20261022-avatar-inicial-1';
import {
  doc} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { getUserRole } from '../auth/roles.js?v=tintin-20261017-domain-cutover-1';
import {
  isAccessAllowed,
  renderStoreClosedOverlay,
  renderStoreConfigUnavailableOverlay,
  removeStoreClosedOverlay,
  getStoreAccessConfig,
  getStoreAccessConfigFromRest,
  normalizeStoreAccessConfig
} from './nucleo-control-tienda.js?v=tintin-20261205-store-connection-1';

export {
  isAccessAllowed,
  renderStoreClosedOverlay,
  renderStoreConfigUnavailableOverlay,
  removeStoreClosedOverlay,
  getStoreAccessConfig
};

if (!window.TintinStoreGateRuntimeBooted) {
  window.TintinStoreGateRuntimeBooted = true;
  document.documentElement.classList.add('tt-store-gate-pending');

  const storeGateRef = doc(db, 'settings', 'storeGate');
  const legacyGeneralRef = doc(db, 'settings', 'general');
  let role = '__unresolved__';
  let email = '';
  let config = null;
  let lastPublishedState = '';
  let legacyUnsubscribe = null;
  let restConfigResolved = false;
  let restFlight = null;

  function publishState(state) {
    if (state === lastPublishedState) return;
    lastPublishedState = state;

    window.dispatchEvent(
      new CustomEvent('tintin:store-gate-state', {
        detail: { state, role, email, config }
      })
    );
  }

  function evaluate() {
    if (role === null || config === null) return;

    // isAccessAllowed reconoce primero el correo oficial. Por eso Super Admin
    // sigue entrando incluso si el documento de control falta temporalmente.
    if (isAccessAllowed(config, role, email)) {
      removeStoreClosedOverlay();
      publishState('allowed');
      return;
    }

    if (config.__storeConfigStatus !== 'ok') {
      renderStoreConfigUnavailableOverlay(config);
      publishState('degraded');
      return;
    }

    renderStoreClosedOverlay(config);
    publishState('closed');
  }

  function retryConnection({ fresh = true } = {}) {
    if (restFlight) return restFlight;
    const before = config;
    restFlight = Promise.resolve()
      .then(() => getStoreAccessConfigFromRest({ fresh }))
      .catch(() => null)
      .then(next => {
        // Si llegó una lectura válida del SDK durante el pedido REST, es la más reciente.
        if (config !== before && config?.__storeConfigStatus === 'ok') return config;
        if (next?.__storeConfigStatus === 'ok') {
          restConfigResolved = true;
          stopLegacyFallback();
          config = next;
        } else if (config?.__storeConfigStatus !== 'ok') {
          config = next || normalizeStoreAccessConfig({}, 'error');
        }
        evaluate();
        return config;
      })
      .finally(() => { restFlight = null; });
    return restFlight;
  }

  // La lectura pública no depende de cuánto tarde App Check.
  window.setTimeout(() => {
    if (config?.__storeConfigStatus !== 'ok') void retryConnection({ fresh: false });
  }, 350);
  window.addEventListener('online', () => {
    if (config?.__storeConfigStatus !== 'ok') void retryConnection();
  });
  window.TintinStoreGate = { refresh, retryConnection, getState: () => ({ role, email, config }) };

  const appCheckAvailable = await Promise.resolve(appCheckReady).catch(() => false);

  subscribeSession(async snapshot => {
    if (snapshot.status === AUTH_STATES.RESTORING || snapshot.status === AUTH_STATES.UNKNOWN) {
      role = '__unresolved__';
      evaluate();
      return;
    }
    const user = snapshot.user;
    if (!user) {
      role = 'guest';
      email = '';
      evaluate();
      return;
    }

    email = user.email || '';
    if (!appCheckAvailable) {
      role = '__unresolved__';
      evaluate();
      return;
    }
    try {
      role = await getUserRole(user.uid, user.email);
    } catch (error) {
      // No se reemplaza por client: con la tienda cerrada eso podría conceder
      // una excepción que no fue comprobada.
      console.error('[store-gate] No se pudo comprobar el rol:', error);
      role = '__unresolved__';
    }
    evaluate();
  });

  function stopLegacyFallback() {
    legacyUnsubscribe?.();
    legacyUnsubscribe = null;
  }

  function startLegacyFallback(reason) {
    if (restConfigResolved) return;
    if (legacyUnsubscribe) return;

    console.warn(
      `[store-gate] Se usa settings/general temporalmente durante la migración (${reason}).`
    );

    legacyUnsubscribe = onSnapshot(
      legacyGeneralRef,
      { includeMetadataChanges: true },
      snapshot => {
        if (snapshot.metadata?.fromCache || restConfigResolved) return;
        if (!snapshot.exists()) {
          if (config?.__storeConfigStatus !== 'ok') void retryConnection({ fresh: false });
          return;
        }
        config = snapshot.exists()
          ? {
              ...normalizeStoreAccessConfig(snapshot.data(), 'ok'),
              __storeConfigSource: 'legacy-general'
            }
          : normalizeStoreAccessConfig({}, 'missing');
        evaluate();
      },
      error => {
        console.error(
          '[store-gate] No se pudo leer ni storeGate ni la configuración anterior:',
          error
        );
        if (config?.__storeConfigStatus !== 'ok') void retryConnection({ fresh: false });
      }
    );
  }

  if (appCheckAvailable || window.TintinAppCheckStatus === 'checking') {
    onSnapshot(
      storeGateRef,
      { includeMetadataChanges: true },
      snapshot => {
        if (snapshot.metadata?.fromCache) return;
        if (!snapshot.exists()) {
          startLegacyFallback('documento todavía no creado');
          return;
        }

        stopLegacyFallback();
        config = normalizeStoreAccessConfig(snapshot.data(), 'ok');
        evaluate();
      },
      error => {
        console.warn('[store-gate] settings/storeGate todavía no se puede leer:', error);
        startLegacyFallback('reglas anteriores');
      }
    );

  }

  async function refresh() {
    document.documentElement.classList.add('tt-store-gate-pending');
    config = await getStoreAccessConfig();
    lastPublishedState = '';
    evaluate();
    return config;
  }

  // Al volver mediante el botón Atrás, algunos navegadores restauran una copia
  // congelada de la página. Se vuelve a comprobar antes de mostrarla.
  window.addEventListener('pageshow', event => {
    if (event.persisted) refresh();
  });

}
