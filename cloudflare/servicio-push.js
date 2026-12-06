// =============================================================
// TINTIN — Envío de Web Push desde Cloudflare Pages Functions
// =============================================================
// Corre sólo en el runtime de Cloudflare. Usa la API HTTP v1 de Firebase
// Cloud Messaging con un access token OAuth 2.0 de corta duración firmado
// por la cuenta de servicio (cloudflare/firebase-admin-ligero.js, que ya
// hacía exactamente eso para el login por código). No se usa la API
// heredada de FCM ni ninguna server key: sólo HTTP v1 + Web Crypto.
//
// Nada de este archivo llega al navegador y nada de acá se registra con
// tokens, claves ni datos personales adentro.

import { getGoogleAccessToken, parseServiceAccount, firestoreAdminCommit } from './firebase-admin-ligero.js';
import { INITIAL_RECOVERY_PENDING, INITIAL_RECOVERY_MAX_DEVICES, configuredEpoch, initialPushStampAction, runConfiguredInitialOrderPushRecovery } from './initial-order-push-intent.mjs';
import { createInitialOrderPushStore } from './initial-order-push-store.mjs';
import { firestoreAdminBatchCommit } from './firestore-admin-batch.js';
import { SUPERADMIN_EMAIL } from './seguridad-cloudinary.js';
import {
  PUSH_DEVICES_COLLECTION,
  PUSH_EVENTS_COLLECTION,
  buildFcmMessage,
  buildPushContent,
  buildTestPushContent,
  classifyFcmError,
  cleanText,
  normalizePushToneUrl,
  deviceDocumentId,
  eventDocumentId,
  sanitizeError,
  tokenFingerprint
} from './nucleo-push.js';

const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

const PROCESSING_TAKEOVER_MS = 60 * 1000;
const MAX_EVENT_ATTEMPTS = 5;
const ORDER_PUSH_RETRY_WINDOW_MS = 60 * 60 * 1000;
const SCHEDULED_PUSH_RETRY_LIMIT = 3;
const PUSH_REQUEST_TIMEOUT_MS = 8000;
const PUSH_CONCURRENCY = 6;
const PUSH_SETTINGS_PATH = 'pushSettings/global';

export function pushEnabled(env) {
  const flag = cleanText(env?.TINTIN_PUSH_ENABLED, 10).toLowerCase();
  return flag === 'true' || flag === '1' || flag === 'on';
}

function documentsUrl(projectId) {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
}

function pushTimeout(deadline) {
  const own = AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS);
  return deadline ? AbortSignal.any([own, deadline]) : own;
}
async function firestoreFetch(env, path, init = {}, deadline) {
  const sa = parseServiceAccount(env);
  const signal = pushTimeout(deadline);
  const accessToken = await getGoogleAccessToken(env, [FIRESTORE_SCOPE], { signal });
  const response = await fetch(`${documentsUrl(sa.project_id)}${path}`, {
    ...init,
    signal,
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      ...(init.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

// --- Codificación mínima de valores Firestore ------------------------------

const fsString = value => ({ stringValue: String(value) });
const fsBool = value => ({ booleanValue: Boolean(value) });
const fsInt = value => ({ integerValue: String(Math.trunc(Number(value) || 0)) });
const fsTime = date => ({ timestampValue: (date instanceof Date ? date : new Date(date)).toISOString() });

function decodeValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields || {});
  return null;
}

function decodeFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeValue(value)]));
}

// --- Lecturas y escrituras usadas por el sistema de push -------------------

export async function readOrder(env, orderId) {
  const result = await firestoreFetch(env, `/orders/${encodeURIComponent(orderId)}`);
  if (result.status === 404) return null;
  if (!result.ok) throw new Error('No se pudo leer el pedido.');
  return decodeFields(result.data.fields || {});
}

async function patchDocument(env, path, fields, updateTime) {
  const mask = Object.keys(fields)
    .map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`)
    .join('&');
  const result = await firestoreFetch(env, `/${path}?${mask}${updateTime ? `&currentDocument.updateTime=${encodeURIComponent(updateTime)}` : ''}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields })
  });
  if (!result.ok) throw new Error(`No se pudo guardar ${path.split('/')[0]}.`);
  return decodeFields(result.data.fields || {});
}

async function getDocument(env, path) {
  const result = await firestoreFetch(env, `/${path}`);
  if (result.status === 404) return null;
  if (!result.ok) throw new Error(`No se pudo leer ${path.split('/')[0]}.`);
  return decodeFields(result.data.fields || {});
}

/** Crea el documento sólo si todavía no existe (precondición del servidor). */
async function createDocumentIfAbsent(env, path, fields) {
  const sa = parseServiceAccount(env);
  const signal = AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS);
  const accessToken = await getGoogleAccessToken(env, [FIRESTORE_SCOPE], { signal });
  const response = await fetch(`${documentsUrl(sa.project_id)}:commit`, {
    method: 'POST',
    signal,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      writes: [{
        update: { name: `projects/${sa.project_id}/databases/(default)/documents/${path}`, fields },
        currentDocument: { exists: false }
      }]
    })
  });
  if (response.ok) {
    await response.body?.cancel();
    return { created: true };
  }
  const data = await response.json().catch(() => ({}));
  const status = cleanText(data?.error?.status, 40).toUpperCase();
  if (response.status === 409 || status === 'ALREADY_EXISTS' || status === 'FAILED_PRECONDITION') {
    return { created: false };
  }
  throw new Error('No se pudo registrar el evento de notificación.');
}

async function runQuery(env, structuredQuery, { raw = false, deadline } = {}) {
  const sa = parseServiceAccount(env);
  const signal = pushTimeout(deadline);
  const accessToken = await getGoogleAccessToken(env, [FIRESTORE_SCOPE], { signal });
  const response = await fetch(`${documentsUrl(sa.project_id)}:runQuery`, {
    method: 'POST',
    signal,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ structuredQuery })
  });
  if (!response.ok) throw new Error('No se pudieron leer los dispositivos registrados.');
  const rows = await response.json().catch(() => []);
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row?.document)
    .map(row => raw ? row.document : ({
      id: String(row.document.name).split('/').pop(),
      ...decodeFields(row.document.fields || {})
    }));
}

// --- Dispositivos ----------------------------------------------------------

export async function listActiveDevices(env) {
  const devices = await runQuery(env, {
    from: [{ collectionId: PUSH_DEVICES_COLLECTION }],
    where: {
      fieldFilter: { field: { fieldPath: 'enabled' }, op: 'EQUAL', value: { booleanValue: true } }
    }
  });
  return devices.filter(device => cleanText(device.token, 400).length > 20);
}

/** Lectura administrativa: nunca se expone el token completo al navegador. */
export async function listAdminDevices(env) {
  const devices = await runQuery(env, {
    from: [{ collectionId: PUSH_DEVICES_COLLECTION }],
    limit: 100
  });
  return devices
    .map(device => ({
      id: cleanText(device.id, 140),
      deviceId: cleanText(device.deviceId, 64),
      deviceLabel: cleanText(device.deviceLabel, 60) || 'Dispositivo de Tintin',
      platform: cleanText(device.platform, 20) || 'otro',
      email: cleanText(device.email, 160),
      uid: cleanText(device.uid, 160),
      enabled: device.enabled === true,
      tokenPreview: device.token ? `${String(device.token).slice(0, 6)}…${String(device.token).slice(-4)}` : '',
      updatedAt: cleanText(device.updatedAt, 40),
      lastSeenAt: cleanText(device.lastSeenAt, 40),
      disabledReason: cleanText(device.disabledReason, 80)
    }))
    .sort((a, b) => String(b.lastSeenAt || b.updatedAt).localeCompare(String(a.lastSeenAt || a.updatedAt)));
}

export async function readPushSettings(env) {
  const existing = await getDocument(env, PUSH_SETTINGS_PATH);
  return {
    enabled: existing?.enabled !== false,
    foregroundSound: ['default', 'none', 'custom'].includes(existing?.foregroundSound) ? existing.foregroundSound : 'default',
    foregroundSoundUrl: cleanText(existing?.foregroundSoundUrl, 500),
    foregroundSoundOrder: ['default', 'none', 'custom'].includes(existing?.foregroundSoundOrder) ? existing.foregroundSoundOrder : 'default',
    foregroundSoundOrderUrl: cleanText(existing?.foregroundSoundOrderUrl, 500),
    foregroundSoundReview: ['default', 'none', 'custom'].includes(existing?.foregroundSoundReview) ? existing.foregroundSoundReview : 'default',
    foregroundSoundReviewUrl: cleanText(existing?.foregroundSoundReviewUrl, 500),
    foregroundSoundLike: ['default', 'none', 'custom'].includes(existing?.foregroundSoundLike) ? existing.foregroundSoundLike : 'default',
    foregroundSoundLikeUrl: cleanText(existing?.foregroundSoundLikeUrl, 500),
    updatedAt: cleanText(existing?.updatedAt, 40),
    updatedBy: cleanText(existing?.updatedBy, 160)
  };
}

export async function savePushSettings(env, { enabled, foregroundSound, foregroundSoundUrl, foregroundSoundOrder, foregroundSoundOrderUrl, foregroundSoundReview, foregroundSoundReviewUrl, foregroundSoundLike, foregroundSoundLikeUrl, updatedBy }) {
  const mode = ['default', 'none', 'custom'].includes(foregroundSound) ? foregroundSound : 'default';
  const tone = value => ['default', 'none', 'custom'].includes(value) ? value : 'default';
  const toneUrl = (value, valueUrl) => {
    if (tone(value) !== 'custom') return '';
    const result = normalizePushToneUrl(valueUrl);
    if (!result) throw new Error('El tono personalizado necesita un enlace HTTPS directo a un archivo MP3. Subí el tono con el botón correspondiente.');
    return result;
  };
  // Validar todos los tonos antes de escribir para no guardar parcialmente.
  const url = toneUrl(mode, foregroundSoundUrl);
  const orderUrl = toneUrl(foregroundSoundOrder, foregroundSoundOrderUrl);
  const reviewUrl = toneUrl(foregroundSoundReview, foregroundSoundReviewUrl);
  const likeUrl = toneUrl(foregroundSoundLike, foregroundSoundLikeUrl);
  const now = new Date();
  const fields = {
    enabled: fsBool(enabled !== false),
    foregroundSound: fsString(mode),
    foregroundSoundUrl: fsString(url),
    foregroundSoundOrder: fsString(tone(foregroundSoundOrder)),
    foregroundSoundOrderUrl: fsString(orderUrl),
    foregroundSoundReview: fsString(tone(foregroundSoundReview)),
    foregroundSoundReviewUrl: fsString(reviewUrl),
    foregroundSoundLike: fsString(tone(foregroundSoundLike)),
    foregroundSoundLikeUrl: fsString(likeUrl),
    updatedAt: fsTime(now),
    updatedBy: fsString(cleanText(updatedBy, 160))
  };
  const epoch = configuredEpoch(env);
  if (epoch) {
    const previous = await getRecoveryDocument(env, PUSH_SETTINGS_PATH);
    const old = decodeFields(previous?.fields);
    const action = initialPushStampAction({ epoch, kind: 'policy',
      previous: { enabled: old.enabled, epoch: old.initialPolicyEpoch, enabledSince: old.initialEnabledSince },
      next: { enabled: enabled !== false } });
    fields.initialPolicyEpoch = fsString(action === 'disable' ? '' : epoch);
    await commitRecoveryStamp(env, PUSH_SETTINGS_PATH, fields, previous, { stampPolicy: action === 'stamp' });
  } else {
    await patchDocument(env, PUSH_SETTINGS_PATH, fields);
  }
  return readPushSettings(env);
}

function soundForType(settings, type) {
  if (String(type || '') === 'admin.broadcast') {
    return {
      mode: settings.foregroundSound || 'default',
      url: settings.foregroundSoundUrl || ''
    };
  }
  const prefix = String(type || '').startsWith('social.review') ? 'Review'
    : String(type || '').startsWith('social.like') ? 'Like'
      : String(type || '').startsWith('admin.') ? 'Review' : 'Order';
  const mode = settings[`foregroundSound${prefix}`] || settings.foregroundSound || 'default';
  const url = settings[`foregroundSound${prefix}Url`] || (prefix === 'Order' ? settings.foregroundSoundUrl : '');
  return { mode, url };
}

export async function dispatchSocialPushEvent(env, { type, eventId, title, body, tag = '', url = '/admin.html?section=notificaciones-push' }) {
  if (!pushEnabled(env)) return { ok: true, skipped: 'disabled' };
  const settings = await readPushSettings(env);
  if (!settings.enabled) return { ok: true, skipped: 'paused_by_superadmin' };
  const id = cleanText(eventId, 260) || `${type}:${crypto.randomUUID()}`;
  const claim = await claimEvent(env, { eventId: id, type, orderId: '' });
  if (!claim.claimed) {
    if (claim.exhausted) return { ok: false, error: 'attempts_exhausted' };
    return { ok: true, duplicate: Boolean(claim.duplicate), skipped: claim.inProgress ? 'in_progress' : undefined };
  }

  let deliveryResult;
  try {
    const sound = soundForType(settings, type);
    const notificationTag = cleanText(tag, 120) || id;
    const content = { title: cleanText(title, 100), body: cleanText(body, 220), foregroundSound: sound.mode, data: { type: cleanText(type, 40), orderId: '', shortId: '', url, eventId: id, tag: notificationTag, title: cleanText(title, 100), body: cleanText(body, 220), foregroundSoundUrl: sound.url } };
    const devices = await listActiveDevices(env);
    const result = devices.length ? await sendToDevices(env, devices, content) : { attempted: 0, successCount: 0, failureCount: 0, disabledCount: 0, lastError: '' };
    deliveryResult = result;
    const status = await closeEvent(env, claim.path, result);
    return {
      ok: status === 'sent' || status === 'partial' || status === 'no_devices',
      status,
      attempted: result.attempted,
      successCount: result.successCount,
      failureCount: result.failureCount,
      disabledCount: result.disabledCount,
      lastError: sanitizeError(result.lastError, 120)
    };
  } catch (error) {
    await closeEvent(env, claim.path, {
      ...(deliveryResult || { attempted: 1, successCount: 0, failureCount: 1 }),
      lastError: sanitizeError(error, 200)
    }).catch(() => {});
    throw error;
  }
}

export async function revokeDeviceByDocumentId(env, deviceDocId, reason = 'revocado_por_superadmin') {
  const safeId = cleanText(deviceDocId, 140);
  if (!/^[A-Za-z0-9_-]{16,160}$/.test(safeId)) throw new Error('Identificador de dispositivo inválido.');
  const existing = await getDocument(env, `${PUSH_DEVICES_COLLECTION}/${safeId}`);
  if (!existing) return { found: false };
  await disableDeviceById(env, safeId, reason);
  await patchDocument(env, `${PUSH_DEVICES_COLLECTION}/${safeId}`, { token: fsString('') });
  return { found: true };
}

export async function revokeAllDevices(env, reason = 'revocado_por_superadmin') {
  const devices = await listAdminDevices(env);
  let count = 0;
  for (const device of devices.filter(item => item.enabled)) {
    await revokeDeviceByDocumentId(env, device.id, reason);
    count += 1;
  }
  return { count };
}

export async function findDeviceByToken(env, token) {
  const devices = await runQuery(env, {
    from: [{ collectionId: PUSH_DEVICES_COLLECTION }],
    where: {
      fieldFilter: { field: { fieldPath: 'token' }, op: 'EQUAL', value: { stringValue: String(token) } }
    },
    limit: 5
  });
  return devices;
}

export async function registerDevice(env, { uid, email, deviceId, deviceLabel, token, platform, userAgent }) {
  const docId = await deviceDocumentId(uid, deviceId);
  const now = new Date();
  const path = `${PUSH_DEVICES_COLLECTION}/${docId}`;
  const epoch = configuredEpoch(env);
  const previous = epoch ? await getRecoveryDocument(env, path) : null;
  const existing = epoch ? decodeFields(previous?.fields) : await getDocument(env, path);

  // Si Firebase entregó un token nuevo para el mismo dispositivo, cualquier
  // otro documento que todavía guarde ese token queda inactivo: así el mismo
  // celular no recibe dos veces el mismo aviso.
  const duplicates = await findDeviceByToken(env, token);
  for (const duplicate of duplicates) {
    if (duplicate.id === docId) continue;
    await patchDocument(env, `${PUSH_DEVICES_COLLECTION}/${duplicate.id}`, {
      enabled: fsBool(false),
      disabledReason: fsString('token_reasignado'),
      disabledAt: fsTime(now),
      updatedAt: fsTime(now)
    });
  }

  const fields = {
    token: fsString(token),
    uid: fsString(uid),
    email: fsString(email),
    deviceId: fsString(deviceId),
    deviceLabel: fsString(deviceLabel),
    platform: fsString(platform),
    userAgent: fsString(userAgent),
    enabled: fsBool(true),
    disabledReason: fsString(''),
    updatedAt: fsTime(now),
    lastSeenAt: fsTime(now),
    createdAt: fsTime(existing?.createdAt ? new Date(existing.createdAt) : now)
  };
  if (epoch) {
    const key = `${docId}:${await tokenFingerprint(token)}`;
    const action = initialPushStampAction({ epoch, kind: 'device',
      previous: { enabled: existing.enabled, epoch: existing.initialSubscriptionEpoch,
        key: existing.initialSubscriptionKey, uid: existing.uid,
        subscriptionActivatedAt: existing.initialSubscriptionActivatedAt },
      next: { enabled: true, key, uid } });
    fields.initialSubscriptionEpoch = fsString(epoch);
    fields.initialSubscriptionKey = fsString(key);
    await commitRecoveryStamp(env, path, fields, previous, { stampSubscription: action === 'stamp' });
  } else {
    await patchDocument(env, path, fields);
  }
  return { deviceDocId: docId, tokenPreview: await tokenFingerprint(token) };
}

export async function unregisterDevice(env, { uid, deviceId }) {
  const docId = await deviceDocumentId(uid, deviceId);
  const existing = await getDocument(env, `${PUSH_DEVICES_COLLECTION}/${docId}`);
  if (!existing) return { found: false };
  const now = new Date();
  await patchDocument(env, `${PUSH_DEVICES_COLLECTION}/${docId}`, {
    enabled: fsBool(false),
    token: fsString(''),
    disabledReason: fsString('desactivado_por_la_administradora'),
    disabledAt: fsTime(now),
    updatedAt: fsTime(now)
  });
  return { found: true };
}

export async function deviceStatus(env, { uid, deviceId }) {
  const docId = await deviceDocumentId(uid, deviceId);
  const existing = await getDocument(env, `${PUSH_DEVICES_COLLECTION}/${docId}`);
  if (!existing) return { registered: false };
  return {
    registered: existing.enabled === true,
    deviceLabel: cleanText(existing.deviceLabel, 60),
    platform: cleanText(existing.platform, 40),
    updatedAt: cleanText(existing.updatedAt, 40),
    lastSeenAt: cleanText(existing.lastSeenAt, 40)
  };
}

async function disableDeviceById(env, device, reason) {
  try {
    const path = `${PUSH_DEVICES_COLLECTION}/${device.id}`;
    const snapshot = await firestoreFetch(env, `/${path}`);
    if (!snapshot.ok || !snapshot.data.updateTime) return false;
    const current = decodeFields(snapshot.data.fields || {});
    // Si se renovó el token después del envío, la respuesta pertenece a la
    // suscripción anterior. Nunca deshabilitar la nueva por ese resultado.
    if (current.token !== device.token || current.enabled !== true) return false;
    const now = new Date();
    await patchDocument(env, path, {
      enabled: fsBool(false),
      disabledReason: fsString(cleanText(reason, 60)),
      disabledAt: fsTime(now),
      updatedAt: fsTime(now)
    }, snapshot.data.updateTime);
    return true;
  } catch {
    return false;
  }
}

// --- Envío a FCM -----------------------------------------------------------

async function sendToDevice(env, device, content, deadline) {
  const sa = parseServiceAccount(env);
  const signal = pushTimeout(deadline);
  const accessToken = await getGoogleAccessToken(env, [FCM_SCOPE], { signal });
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
    {
      method: 'POST',
      signal,
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(buildFcmMessage({ token: device.token, content }))
    }
  );
  if (response.ok) {
    await response.body?.cancel();
    return { ok: true };
  }
  const payload = await response.json().catch(() => ({}));
  return { ok: false, ...classifyFcmError(response.status, payload) };
}

/** Envía a una lista de dispositivos y limpia los tokens definitivamente muertos. */
export async function sendToDevices(env, devices, content, { onTransient, onPermanent } = {}) {
  let successCount = 0;
  let failureCount = 0;
  let disabledCount = 0;
  let lastError = '';

  let cursor = 0;
  async function worker() {
    while (cursor < devices.length) {
      const device = devices[cursor++];
      let result;
      try {
        result = await sendToDevice(env, device, content);
      } catch (error) {
        result = { ok: false, permanent: false, reason: sanitizeError(error, 80) };
      }
      if (result.ok) { successCount += 1; continue; }
      failureCount += 1;
      lastError = cleanText(result.reason, 80);
      if (result.permanent) {
        onPermanent?.();
        if (await disableDeviceById(env, device, result.reason)) disabledCount += 1;
      } else {
        await onTransient?.(device);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PUSH_CONCURRENCY, devices.length) }, worker));

  return { attempted: devices.length, successCount, failureCount, disabledCount, lastError };
}

// --- Idempotencia ----------------------------------------------------------

function eventStatusFrom(result) {
  if (!result.attempted) return 'no_devices';
  if (result.successCount && !result.failureCount) return 'sent';
  if (result.successCount && result.failureCount) return 'partial';
  return 'failed';
}

/**
 * Reserva el evento para esta ejecución. Devuelve `{claimed:false}` cuando ya
 * fue enviado (duplicado) o cuando otra ejecución lo tomó hace pocos segundos.
 */
async function claimEvent(env, { eventId, type, orderId }) {
  const docId = await eventDocumentId(eventId);
  const path = `${PUSH_EVENTS_COLLECTION}/${docId}`;
  const now = new Date();
  const baseFields = {
    eventId: fsString(eventId),
    type: fsString(type),
    orderId: fsString(orderId),
    status: fsString('processing'),
    attempts: fsInt(1),
    createdAt: fsTime(now),
    updatedAt: fsTime(now),
    successCount: fsInt(0),
    failureCount: fsInt(0),
    lastError: fsString('')
  };

  const created = await createDocumentIfAbsent(env, path, baseFields);
  if (created.created) return { claimed: true, path, attempts: 1 };

  const snapshot = await firestoreFetch(env, `/${path}`);
  if (!snapshot.ok) throw new Error('No se pudo leer el evento de notificación.');
  const existing = decodeFields(snapshot.data.fields || {});

  if (existing.status === INITIAL_RECOVERY_PENDING || (existing.recoveryMode === 'initial-one-shot' && existing.status !== 'sent')) {
    return { claimed: false, exhausted: true, path };
  }

  // Los eventos viejos no identifican qué equipo recibió el aviso; nunca
  // reenviarlos en bloque cuando ya hubo una aceptación.
  const pending = type === 'order.created' && Array.isArray(existing.pendingDeviceKeys) ? existing.pendingDeviceKeys : null;
  if (existing.status === 'sent' || (Number(existing.successCount) > 0 && !pending?.length)) {
    return { claimed: false, duplicate: true, path };
  }
  if (pending && !pending.length && existing.status !== 'no_devices') return { claimed: false, exhausted: true, path };

  const attempts = Number(existing.attempts) || 0;
  const updatedAtMs = Date.parse(existing.updatedAt || '') || 0;
  const stale = Date.now() - updatedAtMs > PROCESSING_TAKEOVER_MS;
  if (existing.status === 'processing' && !stale) {
    return { claimed: false, inProgress: true, path };
  }
  if (attempts >= MAX_EVENT_ATTEMPTS) {
    return { claimed: false, exhausted: true, path };
  }

  await patchDocument(env, path, {
    status: fsString('processing'),
    attempts: fsInt(attempts + 1),
    ...(pending && attempts + 1 === MAX_EVENT_ATTEMPTS ? { retryOrderPush: fsBool(false) } : {}),
    updatedAt: fsTime(now)
  }, snapshot.data.updateTime);
  return { claimed: true, path, attempts: attempts + 1, pending,
    acceptedCount: Number(existing.successCount) || 0,
    terminalFailureCount: Number(existing.terminalFailureCount) || 0 };
}

async function closeEvent(env, path, result, retry = null) {
  const now = new Date();
  const status = eventStatusFrom(result);
  await patchDocument(env, path, {
    status: fsString(status),
    updatedAt: fsTime(now),
    sentAt: fsTime(now),
    successCount: fsInt(result.successCount),
    failureCount: fsInt(result.failureCount),
    ...(retry ? {
      pendingDeviceKeys: { arrayValue: { values: retry.keys.map(fsString) } },
      terminalFailureCount: fsInt(retry.terminalFailures),
      retryOrderPush: fsBool(retry.automatic && retry.keys.length > 0 && retry.attempts < MAX_EVENT_ATTEMPTS),
    } : {}),
    lastError: fsString(cleanText(result.lastError, 200))
  });
  return status;
}

/**
 * Deja constancia en `pushEvents` de un intento de push que ni siquiera llegó
 * a ejecutar `dispatch*PushEvent` (por ejemplo, porque tiró una excepción
 * antes de eso). Sin esto ese fallo sólo quedaba en el console.warn del
 * llamador y era invisible en el panel de Super Admin.
 */
export async function recordPushFailure(env, { eventId, type, orderId = '', error }) {
  const id = cleanText(eventId, 260) || `${type}:${crypto.randomUUID()}`;
  const path = `${PUSH_EVENTS_COLLECTION}/${await eventDocumentId(id)}`;
  const now = new Date();
  const fields = {
    eventId: fsString(id),
    type: fsString(type),
    orderId: fsString(orderId),
    status: fsString('failed'),
    updatedAt: fsTime(now),
    successCount: fsInt(0),
    failureCount: fsInt(1),
    lastError: fsString(sanitizeError(error, 200))
  };
  const created = await createDocumentIfAbsent(env, path, { ...fields, attempts: fsInt(1), createdAt: fsTime(now) }).catch(() => ({ created: false }));
  // Si ya existe, dispatch registra su propio fallo; no pisar un envío concurrente.
  return { recorded: created.created };
}

/** Últimos eventos de push, para el panel de diagnóstico del Push Center. */
export async function listRecentEvents(env, limit = 20) {
  const events = await runQuery(env, {
    from: [{ collectionId: PUSH_EVENTS_COLLECTION }],
    orderBy: [{ field: { fieldPath: 'updatedAt' }, direction: 'DESCENDING' }],
    limit: Math.min(Math.max(Number(limit) || 20, 1), 50)
  });
  return events.map(event => ({
    eventId: cleanText(event.eventId, 260),
    type: cleanText(event.type, 40),
    orderId: cleanText(event.orderId, 220),
    status: cleanText(event.status, 20),
    attempts: Number(event.attempts) || 0,
    successCount: Number(event.successCount) || 0,
    failureCount: Number(event.failureCount) || 0,
    retryable: event.type === 'order.created' && event.recoveryMode !== 'initial-one-shot' && Number(event.attempts) < MAX_EVENT_ATTEMPTS && (
      Boolean(event.pendingDeviceKeys?.length) || (!Number(event.successCount) &&
        (!Array.isArray(event.pendingDeviceKeys) || event.status === 'no_devices') &&
        ['failed', 'processing', 'no_devices'].includes(event.status))
    ),
    lastError: cleanText(event.lastError, 200),
    updatedAt: cleanText(event.updatedAt, 40),
    createdAt: cleanText(event.createdAt, 40)
  }));
}

/**
 * Punto de entrada server-side reutilizable. Lo llaman el webhook firmado de
 * Apps Script y, como respaldo, functions/api/order-email.js — siempre con el
 * mismo eventId (`order.created:<orderId>`), así que el segundo camino no
 * genera un segundo aviso.
 *
 * Cuando se agregue PayPal, la verificación server-side de su webhook oficial
 * podrá llamar a esta misma función con type 'payment.completed' y un
 * externalEventId que incluya el capture ID.
 */
export async function dispatchOrderPushEvent(env, type, orderId, externalEventId) {
  if (!pushEnabled(env)) return { ok: true, skipped: 'disabled' };
  const settings = await readPushSettings(env);
  if (!settings.enabled) return { ok: true, skipped: 'paused_by_superadmin' };

  const eventId = cleanText(externalEventId, 260) || `${type}:${orderId}`;
  const order = await readOrder(env, orderId);
  if (!order) return { ok: false, error: 'order_not_found' };

  const claim = await claimEvent(env, { eventId, type, orderId });
  if (!claim.claimed) {
    if (claim.duplicate) return { ok: true, duplicate: true };
    if (claim.inProgress) return { ok: true, skipped: 'in_progress' };
    return { ok: false, error: 'attempts_exhausted' };
  }

  let deliveryResult;
  let retry = null;
  try {
    let devices = await listActiveDevices(env);
    const orderCreated = type === 'order.created';
    let keyByDevice;
    let missing = 0;
    if (orderCreated && devices.length) {
      // No guardar tokens. La huella evita avisar sobre pedidos anteriores a
      // quien acaba de registrarse o reemplazó un token/perfil en ese equipo.
      keyByDevice = new Map(await Promise.all(devices.map(async device =>
        [device, device.id + ':' + await tokenFingerprint(device.token)])));
      if (claim.pending?.length) {
        const eligible = new Set(claim.pending);
        devices = devices.filter(device => eligible.has(keyByDevice.get(device)));
        missing = claim.pending.length - devices.length;
      }
    } else if (orderCreated && claim.pending?.length) {
      missing = claim.pending.length;
    }
    const sound = soundForType(settings, type);
    const content = buildPushContent({ type, orderId, order, eventId, foregroundSound: sound.mode, foregroundSoundUrl: sound.url });
    const pending = [];
    let permanentFailures = 0;
    const result = devices.length
      ? await sendToDevices(env, devices, content, orderCreated ? {
        onTransient: device => pending.push(keyByDevice.get(device)),
        onPermanent: () => { permanentFailures += 1; },
      } : undefined)
      : { attempted: 0, successCount: 0, failureCount: 0, disabledCount: 0, lastError: '' };
    if (orderCreated) {
      retry = { keys: pending, terminalFailures: (claim.terminalFailureCount || 0) + permanentFailures + missing, attempts: claim.attempts, automatic: eventId === `order.created:${orderId}` };
      result.successCount += claim.acceptedCount || 0;
      result.failureCount = retry.terminalFailures + pending.length;
      result.attempted = result.successCount + result.failureCount;
      if (missing && !result.lastError) result.lastError = 'subscription_unavailable';
    }
    deliveryResult = result;
    const status = await closeEvent(env, claim.path, result, retry);
    return {
      ok: status === 'sent' || status === 'partial' || status === 'no_devices',
      duplicate: false,
      status,
      attempted: result.attempted,
      successCount: result.successCount,
      failureCount: result.failureCount,
      disabledCount: result.disabledCount,
      pendingCount: retry?.keys.length || 0,
      lastError: sanitizeError(result.lastError, 120)
    };
  } catch (error) {
    await closeEvent(env, claim.path, {
      ...(deliveryResult || { attempted: 1, successCount: claim.acceptedCount || 0, failureCount: Math.max(1, (claim.terminalFailureCount || 0) + (claim.pending?.length || 0)) }),
      lastError: sanitizeError(error, 200)
    }, retry).catch(() => {});
    throw error;
  }
}

/** Recuperación explícita de un pedido fallido, conservando su clave de evento. */
export async function retryOrderPushEvent(env, eventId) {
  const id = cleanText(eventId, 260);
  const event = await getDocument(env, `${PUSH_EVENTS_COLLECTION}/${await eventDocumentId(id)}`);
  if (!event || event.type !== 'order.created' || id !== `order.created:${event.orderId}`) {
    throw new Error('Evento de pedido inválido.');
  }
  return dispatchOrderPushEvent(env, event.type, event.orderId, id);
}

/** Reintentos acotados de pedidos recientes desde el scheduler autenticado existente. */
export async function drainOrderPushRetries(env) {
  const summary = { checked: 0, noLongerPending: 0, errors: 0 };
  if (!pushEnabled(env) || !(await readPushSettings(env)).enabled) return summary;
  const events = await runQuery(env, {
    from: [{ collectionId: PUSH_EVENTS_COLLECTION }],
    where: { fieldFilter: { field: { fieldPath: 'retryOrderPush' }, op: 'EQUAL', value: fsBool(true) } },
    limit: SCHEDULED_PUSH_RETRY_LIMIT,
  });
  for (const event of events) {
    summary.checked += 1;
    if (event.type !== 'order.created' || event.eventId !== `order.created:${event.orderId}`) continue;
    const created = Date.parse(event.createdAt || '');
    if (!Number.isFinite(created) || Date.now() - created > ORDER_PUSH_RETRY_WINDOW_MS) {
      // Caducidad del job; no altera la posibilidad de recuperación manual.
      await patchDocument(env, `${PUSH_EVENTS_COLLECTION}/${event.id}`, { retryOrderPush: fsBool(false) });
      summary.noLongerPending += 1;
      continue;
    }
    try {
      const result = await retryOrderPushEvent(env, event.eventId);
      if (result.duplicate || (result.status && result.pendingCount === 0)) {
        summary.noLongerPending += 1;
      }
    } catch {
      summary.errors += 1;
    }
  }
  return summary;
}

async function getRecoveryDocument(env, path, deadline) {
  const result = await firestoreFetch(env, `/${path}`, {}, deadline);
  if (result.status === 404) return null;
  if (!result.ok) throw new Error('initial_recovery_read_failed');
  return result.data;
}

function commitRecoveryStamp(env, path, fields, previous, stamps) {
  if (previous && !previous.updateTime) throw new Error('initial_recovery_stamp_conflict');
  return firestoreAdminBatchCommit(env, [{
    path, fields, mergeFields: Object.keys(fields), ...stamps,
    currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false },
  }], { fetchImpl: (url, init) => fetch(url, { ...init, signal: pushTimeout() }) });
}

export async function drainInitialOrderPush(env) {
  const epoch = configuredEpoch(env);
  if (!epoch) return { enabled: false };
  const deadline = AbortSignal.timeout(25_000);
  const store = createInitialOrderPushStore({ projectId: parseServiceAccount(env).project_id, epoch }, {
    get: path => getRecoveryDocument(env, path, deadline),
    query: query => runQuery(env, query, { raw: true, deadline }),
    commit: writes => firestoreAdminCommit(env, writes, { signal: pushTimeout(deadline) }),
  });
  const get = storePath => getRecoveryDocument(env, storePath, deadline);
  const lastSnapshots = new Map();
  const summary = await runConfiguredInitialOrderPushRecovery(env, {
    ...store,
    readDeliverySnapshot: async (orderId, onlyKey) => {
      deadline.throwIfAborted();
      const documents = onlyKey
        ? [await get(`${PUSH_DEVICES_COLLECTION}/${onlyKey.split(':')[0]}`)].filter(Boolean)
        : await runQuery(env, {
          from: [{ collectionId: PUSH_DEVICES_COLLECTION }],
          where: { compositeFilter: { op: 'AND', filters: [
            { fieldFilter: { field: { fieldPath: 'enabled' }, op: 'EQUAL', value: fsBool(true) } },
            { fieldFilter: { field: { fieldPath: 'initialSubscriptionEpoch' }, op: 'EQUAL', value: fsString(epoch) } },
          ] } },
          limit: INITIAL_RECOVERY_MAX_DEVICES + 1,
        }, { raw: true, deadline });
      const [orderDoc, settingsDoc] = await Promise.all([get(`orders/${orderId}`), get(PUSH_SETTINGS_PATH)]);
      const order = decodeFields(orderDoc?.fields);
      const settings = decodeFields(settingsDoc?.fields);
      const policy = { enabled: settings.enabled === true, epoch: settings.initialPolicyEpoch, enabledSince: settings.initialEnabledSince };
      const devices = [];
      // Si se supera el presupuesto no tomar arbitrariamente una fracción.
      if (!onlyKey && documents.length > INITIAL_RECOVERY_MAX_DEVICES) {
        return { overBudget: true };
      }
      for (const doc of documents) {
        const item = decodeFields(doc.fields);
        const id = String(doc.name || '').split('/').pop();
        if (!/^[a-f0-9]{40}$/.test(id) || !item.token || item.email !== SUPERADMIN_EMAIL ||
            id !== await deviceDocumentId(item.uid, item.deviceId)) continue;
        const key = `${id}:${await tokenFingerprint(item.token)}`;
        if (key !== item.initialSubscriptionKey ||
            Date.parse(item.disabledAt || '') >= Date.parse(item.initialSubscriptionActivatedAt || '')) continue;
        const device = { key, enabled: item.enabled === true, epoch: item.initialSubscriptionEpoch,
          subscriptionActivatedAt: item.initialSubscriptionActivatedAt, operatorAuthorized: true };
        devices.push(device);
        if (onlyKey && onlyKey === key) lastSnapshots.set(key, { device, item, order, orderId, settings });
      }
      return { canonicalCheckout: order.source === 'public-checkout-v1', policy, devices };
    },
    deliverOnce: async ({ eventId, orderId, key, committedAt }) => {
      deadline.throwIfAborted();
      const checked = lastSnapshots.get(key);
      lastSnapshots.delete(key);
      if (checked?.orderId !== orderId || Date.now() - Date.parse(committedAt) >= 60 * 60 * 1000) return 'ambiguous';
      const sound = soundForType(checked.settings, 'order.created');
      const content = buildPushContent({ type: 'order.created', orderId, eventId, order: checked.order,
        foregroundSound: sound.mode, foregroundSoundUrl: sound.url });
      const result = await sendToDevice(env, checked.item, content, deadline);
      return result.ok ? 'accepted' : 'rejected';
    },
  });
  return { enabled: true, ...summary };
}

/** Notificación de prueba: contenido fijo del servidor y eventId siempre único. */
export async function sendTestPush(env, { onlyToken }) {
  if (!pushEnabled(env)) return { ok: false, error: 'push_disabled' };
  const settings = await readPushSettings(env);
  if (!settings.enabled) return { ok: false, error: 'push_paused_by_superadmin' };
  const eventId = `push.test:${crypto.randomUUID()}`;
  const sound = soundForType(settings, 'order.created');
  const content = buildTestPushContent(eventId, sound.mode, sound.url);
  const active = await listActiveDevices(env);
  const devices = onlyToken ? active.filter(device => device.token === onlyToken) : active;
  if (!devices.length) return { ok: false, error: 'no_devices', attempted: 0 };
  const result = await sendToDevices(env, devices, content);
  // Una prueba sólo se considera exitosa si FCM llegó a por lo menos un
  // dispositivo activo.
  return { ok: result.successCount > 0, ...result, lastError: sanitizeError(result.lastError, 120) };
}

/** Mensaje administrativo explícito para todos los dispositivos activos. */
export async function dispatchAdminBroadcast(env, { title, body, updatedBy = '' }) {
  if (!pushEnabled(env)) return { ok: false, error: 'push_disabled' };
  const settings = await readPushSettings(env);
  if (!settings.enabled) return { ok: false, error: 'push_paused_by_superadmin' };

  const eventId = `admin.broadcast:${crypto.randomUUID()}`;
  const claim = await claimEvent(env, { eventId, type: 'admin.broadcast', orderId: '' });
  const sound = soundForType(settings, 'admin.broadcast');
  const safeTitle = cleanText(title, 90) || 'Mensaje de Tintin';
  const safeBody = cleanText(body, 220);
  const content = {
    title: safeTitle,
    body: safeBody,
    foregroundSound: sound.mode,
    data: {
      type: 'admin.broadcast',
      orderId: '',
      shortId: '',
      url: '/admin.html?section=notificaciones-push',
      eventId,
      tag: eventId,
      title: safeTitle,
      body: safeBody,
      foregroundSound: sound.mode,
      foregroundSoundUrl: sound.url
    }
  };
  const devices = await listActiveDevices(env);
  const result = devices.length
    ? await sendToDevices(env, devices, content)
    : { attempted: 0, successCount: 0, failureCount: 0, disabledCount: 0, lastError: '' };
  const status = await closeEvent(env, claim.path, result);
  return {
    ok: status === 'sent' || status === 'partial' || status === 'no_devices',
    status,
    attempted: result.attempted,
    successCount: result.successCount,
    failureCount: result.failureCount,
    disabledCount: result.disabledCount,
    lastError: sanitizeError(result.lastError, 120),
    updatedBy: cleanText(updatedBy, 160)
  };
}
