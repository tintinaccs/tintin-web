import {waitForSession,getSessionSnapshot,getSessionUser,subscribeSession} from '../core/auth/coordinador-sesion.js?v=tintin-20261022-avatar-inicial-1';
import {observeActivity} from './observador-actividad.mjs?v=tintin-20261117-activity-2';
/**
 * Analítica propia y mínima para el panel de Super Admin.
 *
 * - Solo arranca después de una elección afirmativa.
 * - Cuenta una sesión por pestaña y día de Paraguay.
 * - Guarda ciudad/región/país aproximados, nunca IP, GPS, coordenadas,
 *   código postal, navegador, nombre, correo ni referidor.
 * - El identificador aleatorio rota cada día. Si hay sesión iniciada, se envía
 *   el ID token y el servidor guarda solo el uid verificado (sin nombre ni correo).
 */
import { appCheckReady } from '../core/firebase/firebase.js?v=tintin-20261017-domain-cutover-1';
import { apiUrl } from '../core/firebase/origen-funciones.js?v=tintin-20261017-domain-cutover-1';
import {
  hasStatisticsConsent,
  onPrivacyConsentChange
} from './consentimiento-privacidad.js?v=tintin-20261117-activity-2';
import { isAdminPage } from '../admin/ruta-admin.js?v=tintin-20260911-auth-cart-final-1';
import {
  activityRetryAt,
  heartbeatDecision,
  MIN_HEARTBEAT_INTERVAL_MS
} from './control-heartbeat.mjs?v=tintin-20261209-firestore-budget-1';

const appCheckAvailable = await appCheckReady;
// RESTORING/UNKNOWN nunca autorizan a reemplazar la identidad o su cola.
await waitForSession();
const sessionKnown=()=>['authenticated','unauthenticated'].includes(getSessionSnapshot().status);
const adminPage = isAdminPage();

if (adminPage || window.TINTIN_ENABLE_PUBLIC_ACTIVITY !== true || !appCheckAvailable) {
  document.documentElement.dataset.ttActivityState = 'disabled-quota-protection';
  window.TintinSiteActivity = Object.freeze({
    status: adminPage ? 'disabled-admin' : (appCheckAvailable ? 'disabled-quota-protection' : 'disabled-app-check')
  });
}

if (
  !window.TintinSiteActivityBooted &&
  !adminPage &&
  window.TINTIN_ENABLE_PUBLIC_ACTIVITY === true &&
  appCheckAvailable
) {
  window.TintinSiteActivityBooted = true;

  const VISITOR_KEY = 'tt_activity_visitor_v2';
  const SESSION_KEY = 'tt_activity_session_v2';
  const GEO_KEY = 'tt_activity_geo_v1';
  const LAST_HEARTBEAT_KEY = 'tt_activity_heartbeat_v1';
  const SESSION_RECORDED_PREFIX = 'tt_activity_recorded_';
  const AGGREGATE_RECORDED_PREFIX = 'tt_aggregate_recorded_';
  const HEARTBEAT_MS = 60000;
  const PERMANENT_WRITE_ERROR_CODES = new Set([
    'permission-denied',
    'unauthenticated',
    'failed-precondition'
  ]);
  let heartbeatTimer = 0;
  let activityRetryAfter = 0;
  const inActivityCooldown = () => Date.now() < activityRetryAfter;
  let activityEnabled = false;
  let analyticsWritable = false;
  let listenersBound = false;
  let identityDay = '';
  let visitorId = '';
  let sessionId = '';
  let permanentWriteErrorCode = '';
  let heartbeatInFlight = false;
  let lastHeartbeatWriteAt = 0;
  let activityObserver = null, transitionTimer = 0, pendingEvents = [], identityUid;
  // Identifica esta carga de página: el servidor solo acepta su aviso de salida
  // si fue la última en registrar presencia (otra pestaña sigue en línea).
  const pageId = randomId('p_');
  const EVENTS_KEY = 'tt_activity_pending_v1';
  function savePending() { storageSet(window.sessionStorage, EVENTS_KEY, JSON.stringify({sessionId,events:pendingEvents})); }
  function recordTransition(action,context) {
    if(!activityEnabled || !hasConsent())return;
    refreshIdentity();
    pendingEvents.push({id:randomId('e_'),at:Date.now(),action,context});
    pendingEvents=pendingEvents.slice(-200);savePending();
    window.clearTimeout(transitionTimer);
    transitionTimer=window.setTimeout(sendHeartbeat,Math.max(150,MIN_HEARTBEAT_INTERVAL_MS-(Date.now()-lastHeartbeatWriteAt)+100));
  }

  function recordActivityDiagnostic(code, detail = {}) {
    const event = Object.freeze({
      code: String(code),
      at: new Date().toISOString(),
      epochMs: Date.now(),
      route: safePage(),
      ...detail
    });
    const previous = Array.isArray(window.__TINTIN_SITE_ACTIVITY_DIAGNOSTICS__)
      ? window.__TINTIN_SITE_ACTIVITY_DIAGNOSTICS__
      : [];
    window.__TINTIN_SITE_ACTIVITY_DIAGNOSTICS__ = [...previous, event].slice(-60);
    try { console.info(`[SiteActivity] ${event.code}`, event); } catch {}
    return event;
  }

  function firestoreErrorCode(error) {
    return String(error?.code || '').replace(/^firestore\//, '');
  }

  function stopAfterPermanentWriteError(error, operation) {
    const code = firestoreErrorCode(error);
    if (!PERMANENT_WRITE_ERROR_CODES.has(code)) return false;
    if (permanentWriteErrorCode) return true;
    permanentWriteErrorCode = code;
    analyticsWritable = false;
    stopActivity();
    document.documentElement.dataset.ttActivityState = `blocked-${code}`;
    window.TintinSiteActivity = Object.freeze({ status: `blocked-${code}` });
    recordActivityDiagnostic('PERMISSION_DENIED', {
      operation,
      firestoreCode: code,
      appCheckAvailable: true,
      heartbeatInFlight,
      lastHeartbeatAgeMs: lastHeartbeatWriteAt ? Date.now() - lastHeartbeatWriteAt : null,
      ruleMinimumIntervalMs: MIN_HEARTBEAT_INTERVAL_MS,
      visibility: document.visibilityState
    });
    console.warn(`[SiteActivity] Analítica desactivada: Firestore rechazó ${operation} (${code}).`);
    return true;
  }

  function randomId(prefix) {
    try {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return prefix + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 14);
    }
  }

  function storageGet(storage, key) {
    try {
      return storage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  function storageSet(storage, key, value) {
    try {
      storage.setItem(key, value);
    } catch {}
  }

  function storageRemove(storage, key) {
    try {
      storage.removeItem(key);
    } catch {}
  }

  function paraguayDayKey() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Asuncion',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function dailyId(storage, key, prefix, dayKey) {
    try {
      const saved = JSON.parse(storageGet(storage, key) || '{}');
      if (saved.day === dayKey && /^[a-z0-9_-]{8,80}$/i.test(saved.id || '')) return saved.id;
    } catch {}
    const id = randomId(prefix);
    storageSet(storage, key, JSON.stringify({ day: dayKey, id }));
    return id;
  }

  function readLastHeartbeatWriteAt(dayKey, vId) {
    try {
      const saved = JSON.parse(storageGet(window.localStorage, LAST_HEARTBEAT_KEY) || '{}');
      if (saved.day === dayKey && saved.visitorId === vId && Number.isFinite(saved.ts)) return saved.ts;
    } catch {}
    return 0;
  }

  function writeLastHeartbeatWriteAt(dayKey, vId, ts) {
    storageSet(window.localStorage, LAST_HEARTBEAT_KEY, JSON.stringify({ day: dayKey, visitorId: vId, ts }));
  }

  function refreshIdentity() {
    const dayKey = paraguayDayKey();
    if(!sessionKnown())return dayKey;
    const uid=getSessionUser()?.uid || '';
    if (identityDay === dayKey && identityUid === uid && visitorId && sessionId) return dayKey;
    const changedAccount=identityUid !== undefined && identityUid !== uid;
    identityUid=uid;
    identityDay = dayKey;
    visitorId = dailyId(window.localStorage, VISITOR_KEY, 'v_', dayKey);
    sessionId = dailyId(window.sessionStorage, SESSION_KEY, 's_', dayKey+'_'+uid);
    try {const saved=JSON.parse(storageGet(window.sessionStorage,EVENTS_KEY)||'{}');pendingEvents=!changedAccount && saved.sessionId===sessionId && Array.isArray(saved.events) ? saved.events.slice(-200) : [];}catch {pendingEvents=[];}
    // El documento sitePresence/{visitorId} es compartido por día/navegador (no por
    // pestaña ni por carga de página). Restaurar aquí el último envío evita que una
    // navegación completa "olvide" el throttle de 20s que la regla de Firestore sí
    // recuerda, lo que antes producía permission-denied al cambiar de página.
    lastHeartbeatWriteAt = readLastHeartbeatWriteAt(dayKey, visitorId);
    return dayKey;
  }

  function safePage() {
    const page = (window.location.pathname || '/').replace(/[^a-z0-9/_\-.]/gi, '').slice(0, 160);
    return page || '/';
  }

  function hasConsent() {
    return hasStatisticsConsent() && sessionKnown();
  }

  async function recordSessionOnce() {
    if (inActivityCooldown() || !analyticsWritable || !activityEnabled || !hasConsent()) return;
    const dayKey = refreshIdentity();
    const recordedKey = SESSION_RECORDED_PREFIX + dayKey;
    if (storageGet(window.sessionStorage, recordedKey) === sessionId) return;

    try {
      if (!analyticsWritable || !activityEnabled || !hasConsent()) return;
      await postActivity('session', { sessionId, visitorId, route: safePage(), context:activityObserver?.context(), consent: true });
      storageSet(window.sessionStorage, recordedKey, sessionId);
    } catch (error) {
      if (!stopAfterPermanentWriteError(error, 'registrar la sesión')) {
        console.warn('[SiteActivity] No se pudo registrar la sesión:', error?.code || error);
      }
    }
  }

  async function sendHeartbeat() {
    if (inActivityCooldown() || !analyticsWritable || !activityEnabled || !hasConsent() || document.visibilityState === 'hidden') return;
    const decision = heartbeatDecision({
      inFlight: heartbeatInFlight,
      lastWriteAt: lastHeartbeatWriteAt
    });
    if (!decision.allowed) {
      recordActivityDiagnostic('HEARTBEAT_SUPPRESSED', {
        reason: decision.reason,
        lastHeartbeatAgeMs: lastHeartbeatWriteAt ? Date.now() - lastHeartbeatWriteAt : null,
        ruleMinimumIntervalMs: MIN_HEARTBEAT_INTERVAL_MS,
        visibility: document.visibilityState
      });
      return;
    }
    refreshIdentity();
    heartbeatInFlight = true;
    recordActivityDiagnostic('HEARTBEAT_WRITE_START', {
      ruleMinimumIntervalMs: MIN_HEARTBEAT_INTERVAL_MS,
      visibility: document.visibilityState
    });
    try {
      if (!analyticsWritable || !activityEnabled || !hasConsent()) return;
      lastHeartbeatWriteAt = Date.now();
      writeLastHeartbeatWriteAt(identityDay, visitorId, lastHeartbeatWriteAt);
      const batch=pendingEvents.slice(0,12);
      while(batch.length && new TextEncoder().encode(JSON.stringify(batch)).length>2800)batch.pop();
      const result=await postActivity('presence', { visitorId, sessionId, pageId, route: safePage(), context:activityObserver?.context(), events:batch, consent: true });
      if(result.recorded===true){const sent=new Set(batch.map(event=>event.id));pendingEvents=pendingEvents.filter(event=>!sent.has(event.id));savePending();}
      recordActivityDiagnostic('HEARTBEAT_WRITE_SUCCESS', {
        ruleMinimumIntervalMs: MIN_HEARTBEAT_INTERVAL_MS,
        visibility: document.visibilityState
      });
    } catch (error) {
      if (!stopAfterPermanentWriteError(error, 'actualizar la presencia')) {
        console.warn('[SiteActivity] No se pudo actualizar la presencia:', error?.code || error);
      }
    } finally {
      heartbeatInFlight = false;
      if(pendingEvents.length && activityEnabled){window.clearTimeout(transitionTimer);transitionTimer=window.setTimeout(sendHeartbeat,MIN_HEARTBEAT_INTERVAL_MS+100);}
    }
  }

  function scheduleHeartbeat() {
    window.clearInterval(heartbeatTimer);
    if (!analyticsWritable || !activityEnabled || !hasConsent()) return;
    recordActivityDiagnostic('HEARTBEAT_SCHEDULED', {
      intervalMs: HEARTBEAT_MS,
      ruleMinimumIntervalMs: MIN_HEARTBEAT_INTERVAL_MS
    });
    sendHeartbeat();
    heartbeatTimer = window.setInterval(sendHeartbeat, HEARTBEAT_MS);
  }

  // Aviso de salida al cerrar u ocultar la pestaña: sin él, el panel seguía
  // mostrando "en línea" hasta ~2 minutos después de que la persona se fue.
  // keepalive permite que el envío sobreviva al cierre de la página.
  function sendLeave() {
    window.clearInterval(heartbeatTimer);
    if (inActivityCooldown() || !analyticsWritable || !activityEnabled || !lastHeartbeatWriteAt || !visitorId || !sessionId || !hasConsent()) return;
    // Libera el throttle compartido: la página siguiente (o esta al volver)
    // avisa presencia enseguida; el servidor solo acepta esa escritura tras una
    // salida o desde otra carga de página.
    lastHeartbeatWriteAt = 0;
    writeLastHeartbeatWriteAt(identityDay, visitorId, 0);
    try {
      fetch(apiUrl('site-activity'), {
        method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'presence', leaving: true, visitorId, sessionId, pageId, consent: true }),
      }).catch(() => {});
    } catch { /* La telemetría nunca bloquea la navegación. */ }
  }

  function stopActivity() {
    activityEnabled = false;
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = 0;
    window.clearTimeout(transitionTimer);
    activityObserver?.stop(); activityObserver=null;
  }

  function bindLifecycleOnce() {
    if (listenersBound) return;
    listenersBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && activityEnabled && analyticsWritable) scheduleHeartbeat();
      else sendLeave();
    });
    window.addEventListener('pagehide', () => { window.clearInterval(heartbeatTimer); sendLeave(); });
    // Volver con "atrás" desde la caché del navegador reanuda la presencia.
    window.addEventListener('pageshow', event => {
      if (event.persisted && document.visibilityState === 'visible' && activityEnabled && analyticsWritable) scheduleHeartbeat();
    });
  }

  function startActivity() {
    if (!analyticsWritable || permanentWriteErrorCode || !sessionKnown()) return;
    activityEnabled = true;
    refreshIdentity();
    bindLifecycleOnce();
    if(!activityObserver)activityObserver=observeActivity({window,document,onChange:recordTransition});
    window.TintinSiteActivity=Object.freeze({status:'active',record(action,code){try{activityObserver?.record(action,code);}catch{ /* La telemetría nunca bloquea una compra. */ }}});
    recordSessionOnce();
    scheduleHeartbeat();
  }

  // Conteo agregado de visitas del día (estilo Shopify "Live view"): un solo
  // número compartido por día, sin visitorId, sin geografía, sin página
  // visitada — no arma un historial de nadie, así que cuenta a TODAS las
  // visitas sin pedir consentimiento (a diferencia de recordSessionOnce()/
  // sendHeartbeat(), que sí identifican a la persona y quedan detrás del
  // banner). Sigue respetando el interruptor general de la Fase de cuota y
  // los mismos entornos excluidos (admin, localhost, previews).
  async function recordAggregateVisitOnce() {
    if (inActivityCooldown() || !analyticsWritable || permanentWriteErrorCode) return;
    const dayKey = paraguayDayKey();
    const recordedKey = AGGREGATE_RECORDED_PREFIX + dayKey;
    if (storageGet(window.sessionStorage, recordedKey) === '1') return;
    try {
      await postActivity('aggregate');
      storageSet(window.sessionStorage, recordedKey, '1');
    } catch (error) {
      if (!stopAfterPermanentWriteError(error, 'registrar la visita agregada')) {
        console.warn('[SiteActivity] No se pudo registrar la visita agregada:', error?.code || error);
      }
    }
  }

  async function accountAuthHeader(kind) {
    if (kind !== 'session' && kind !== 'presence') return {};
    try {
      const account=getSessionUser();
      const token = await account?.getIdToken();
      if(account?.uid!==getSessionUser()?.uid)throw new Error('session_changed');
      return token ? { authorization: `Bearer ${token}` } : {};
    } catch(error) {if(error.message==='session_changed')throw error; return {}; }
  }

  async function postActivity(kind, fields = {}) {
    if(fields.sessionId && identityUid!==(getSessionUser()?.uid||'')){refreshIdentity();throw new Error('session_changed');}
    const headers=await accountAuthHeader(kind);
    if(fields.sessionId && identityUid!==(getSessionUser()?.uid||'')){refreshIdentity();throw new Error('session_changed');}
    const response = await fetch(apiUrl('site-activity'), {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ kind, ...fields }), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      activityRetryAfter = Math.max(activityRetryAfter, activityRetryAt(response.status, response.headers.get('retry-after')));
      throw Object.assign(new Error('Activity unavailable'), { code: response.status === 403 ? 'permission-denied' : 'activity-unavailable' });
    }
    return response.json();
  }

  function clearLocalAnalyticsIds() {
    const dayKey = paraguayDayKey();
    storageRemove(window.localStorage, VISITOR_KEY);
    storageRemove(window.sessionStorage, SESSION_KEY);
    storageRemove(window.sessionStorage, GEO_KEY);
    storageRemove(window.sessionStorage, SESSION_RECORDED_PREFIX + dayKey);
    storageRemove(window.sessionStorage, EVENTS_KEY);pendingEvents=[];
    identityDay = '';
    visitorId = '';
    sessionId = '';
  }

  const hostname = String(window.location.hostname || '').toLowerCase();
  const localHost = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(hostname);
  const netlifyPreview = /^deploy-preview-/i.test(hostname);
  // La raíz del proyecto es producción. Sólo los subdominios de Pages son
  // despliegues de vista previa; incluir la raíz aquí desactivaba toda la
  // actividad pública precisamente en el sitio que debe contabilizarla.
  const cloudflarePreview = /.+\.tintinaccesorios\.pages\.dev$/i.test(hostname);
  const trackablePage = !isAdminPage();
  analyticsWritable = !localHost && !netlifyPreview && !cloudflarePreview;

  if (trackablePage && analyticsWritable) recordAggregateVisitOnce();

  if (trackablePage) {
    subscribeSession(()=>{if(!sessionKnown()){stopActivity();return;}if(hasConsent() && analyticsWritable && !permanentWriteErrorCode)startActivity();});
    if (hasConsent() && analyticsWritable) startActivity();
    onPrivacyConsentChange(preferences => {
      if (preferences.statistics && analyticsWritable && !permanentWriteErrorCode) startActivity();
      else {
        stopActivity();
        clearLocalAnalyticsIds();
      }
    });
  }
}
