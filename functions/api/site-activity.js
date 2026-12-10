import { normalizeActivityContext, normalizeActivityEvent } from '../../js/analytics/contexto-actividad.mjs';
import { jsonResponse, originIsAllowed, preflightResponse, rateLimitErrorResponse } from '../../cloudflare/seguridad-cloudinary.js';
import { decodeFirestoreFields, encodeFirestoreFields, firestoreAdminGet, firestoreAdminCommit } from '../../cloudflare/firebase-admin-ligero.js';
import { limitByIp, reserveSharedRateLimit } from '../../cloudflare/rate-limit-compartido.js';
import { verifyFirebaseIdToken } from '../../cloudflare/firebase-id-token.js';

// La actividad es opcional. Cada evento aceptado puede reservar tres
// contadores compartidos (middleware, IP y presupuesto global) y escribir dos
// documentos. Un tope de 20.000 eventos superaba por sí solo el cupo Spark.
const ACTIVITY_EVENT_LIMIT = 1_000;
const KINDS = new Set(['session', 'presence', 'aggregate', 'authFailure']);
const FAILURE_REASONS = new Set(['handoff-recovery-timeout', 'handoff-restore-error', 'auth-restore-fallback']);
const clean = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
const invalid = () => Object.assign(new Error('Evento inválido.'), { status: 400 });
const safeId = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(value) || /^__.*__$/.test(value)) throw invalid();
  return value;
};

async function readBody(request) {
  if (Number(request.headers.get('content-length')) > 4096) throw invalid();
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) { await reader.cancel(); throw invalid(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw invalid(); }
}

export async function handleSiteActivity({ request, env }, {
  get = firestoreAdminGet, commit = firestoreAdminCommit,
  ipLimit = limitByIp, reserve = reserveSharedRateLimit, now = () => new Date(),
  verifyToken = verifyFirebaseIdToken,
} = {}) {
  const origin = request.headers.get('origin') || '';
  if (!origin || !originIsAllowed(origin, request.url)) return jsonResponse({ ok: false }, 403, origin, request.url);
  if (request.method === 'OPTIONS') return preflightResponse(origin, request.url);
  if (request.method !== 'POST') return jsonResponse({ ok: false }, 405, origin, request.url);
  try {
    const input = await readBody(request);
    if (!KINDS.has(input?.kind)) throw invalid();
    const kind = input.kind;
    const date = now();
    const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    let route = new URL(clean(input.route, 500) || '/', new URL(request.url).origin).pathname.slice(0, 220);
    if (kind === 'authFailure' && !FAILURE_REASONS.has(input.reason)) throw invalid();
    if (['session', 'presence'].includes(kind)) {
      if (input.consent !== true) throw invalid();
      safeId(input.visitorId); safeId(input.sessionId);
      if (input.pageId !== undefined) safeId(input.pageId);
    }
    const leaving = kind === 'presence' && input.leaving === true;
    const pageId = typeof input.pageId === 'string' ? input.pageId : '';
    // Cuotas compartidas: cambiar los IDs del navegador o reiniciar un isolate
    // no reinicia el límite por IP ni el presupuesto global de eventos.
    await ipLimit(request, env, { id: 'site-activity', limit: 60, windowMs: 60_000 });
    await reserve(env, { id: 'site-activity-budget', identity: 'all-visitors', limit: ACTIVITY_EVENT_LIMIT, windowMs: 86_400_000 });
    if (kind === 'authFailure') {
      await ipLimit(request, env, { id: 'auth-diagnostic', limit: 6, windowMs: 3_600_000 });
      await commit(env, [{ path: `authDiagnosticFailures/${crypto.randomUUID()}`, fields: encodeFirestoreFields({
        code: 'REDIRECT_LOOP_BROKEN', reason: input.reason, source: 'admin-guard', route, createdAt: date,
      }), currentDocument: { exists: false } }]);
    } else {
      const gate = await get(env, 'settings/storeGate');
      if (gate && decodeFirestoreFields(gate.fields).storeOpen !== true) return jsonResponse({ ok: false }, 403, origin, request.url);
      if (kind === 'aggregate') {
        // CAS protege el contador frente a peticiones concurrentes; no se acepta
        // un importe ni una operación de incremento aportados por el cliente.
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const previous = await get(env, `siteAggregate/${dayKey}`);
          const count = previous ? decodeFirestoreFields(previous.fields).totalVisits : 0;
          if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid aggregate');
          try {
            await commit(env, [{ path: `siteAggregate/${dayKey}`, fields: encodeFirestoreFields({ dayKey, totalVisits: count + 1, updatedAt: date }),
              currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false } }]);
            break;
          } catch (error) { if (error.status !== 409 || attempt === 4) throw error; }
        }
      } else {
        const path = kind === 'session' ? `siteTraffic/${dayKey}/sessions/${input.sessionId}` : `sitePresence/${input.visitorId}`;
        const previous = await get(env, path);
        const prior = previous ? decodeFirestoreFields(previous.fields) : null;
        if (leaving) {
          // Salida explícita (pestaña cerrada u oculta): solo la misma carga de
          // página que escribió el último latido la marca, así una pestaña o
          // página nueva que ya avisó presencia no queda como desconectada.
          if (!prior || prior.leftAt || prior.sessionId !== input.sessionId || (prior.pageId || '') !== pageId) {
            return jsonResponse({ ok: true, duplicate: true }, 202, origin, request.url);
          }
          try {
            await commit(env, [{ path, fields: { ...previous.fields, ...encodeFirestoreFields({ leftAt: date }) }, currentDocument: { updateTime: previous.updateTime } }]);
          } catch (error) { if (error.status !== 409) throw error;
            return jsonResponse({ ok: true, duplicate: true }, 202, origin, request.url);
          }
          return jsonResponse({ ok: true, recorded: true }, 202, origin, request.url);
        }
        // Sesión duplicada y heartbeat adelantado de la misma página son no-ops,
        // sin escrituras. Tras una salida o desde otra página se registra enseguida.
        if (previous && (kind === 'session' || date.getTime() - Date.parse(prior.lastSeen) < 20_000 && !prior.leftAt && (prior.pageId || '') === pageId)) {
          return jsonResponse({ ok: true, duplicate: true }, 202, origin, request.url);
        }
        const cf = request.cf || {};
        const countryCode = /^[A-Z]{2}$/.test(cf.country || '') ? cf.country : '';
        // La cuenta sale solo de un ID token verificado en el servidor; nunca de un
        // uid enviado por el navegador. Token ausente o inválido: visita anónima.
        const bearer = /^Bearer\s+(\S{1,4096})$/i.exec(request.headers.get('authorization') || '')?.[1];
        const userId = bearer ? await verifyToken(bearer, { requireVerifiedEmail: false }).then(user => user.uid, () => '') : '';
        const context = normalizeActivityContext(input.context || { page: route.replace(/^\/+|\/+$/g, '').replace(/\.html$/, '') || 'index' });
        route = context.page === 'other' ? '/' : context.page === 'index' ? '/' : '/'+context.page;
        const events = (Array.isArray(input.events) ? input.events.slice(0, 12) : []).map(event => normalizeActivityEvent(event, date.getTime())).filter(Boolean);
        const locationFields={city: clean(cf.city, 80), region: clean(cf.region, 80), country: countryCode, countryCode,
          geoSource: countryCode || cf.city ? 'cloudflare' : 'unavailable'};
        const fields = encodeFirestoreFields({
          visitorId: input.visitorId, sessionId: input.sessionId, userId,...locationFields,
          ...(kind === 'session' ? { dayKey, landingPage: route, landingContext:context, startedAt: date } : { page: route, context, lastSeen: date, pageId, contextSince:previous && JSON.stringify(normalizeActivityContext(decodeFirestoreFields(previous.fields).context))===JSON.stringify(context) ? decodeFirestoreFields(previous.fields).contextSince || date : date }),
        });
        const writes = [{ path, fields, currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false } }];
        if (kind === 'presence') {
          const sessionPath = `siteTraffic/${dayKey}/sessions/${input.sessionId}`;
          const session = await get(env, sessionPath);
          const saved = session ? decodeFirestoreFields(session.fields) : {};
          // Una sesión de otra cuenta no puede atribuirse al usuario actual.
          if (saved.userId && saved.userId !== userId) throw invalid();
          const old = Array.isArray(saved.timeline) ? saved.timeline : [];
          const known = new Set(old.map(event => event.id));
          const additions = events.filter(event => {if(known.has(event.id))return false;known.add(event.id);return true;});
          const timeline = old.concat(additions);
          const data = { ...locationFields,...saved, visitorId: input.visitorId, sessionId: input.sessionId, userId,
            dayKey, landingPage: saved.landingPage || route, startedAt: saved.startedAt || date,
            context, landingContext:saved.landingContext || context, lastSeen: date, timeline: timeline.slice(-200),
            historyTruncated: saved.historyTruncated === true || timeline.length > 200 };
          // Al iniciar sesión no se atribuye la navegación anónima previa.
          if (saved.userId !== userId) { data.timeline = additions; data.startedAt = date; data.landingPage=route;data.landingContext=context; }
          writes.push({path:sessionPath,fields:encodeFirestoreFields(data),currentDocument:session ? {updateTime:session.updateTime} : {exists:false}});
        }
        try {
          await commit(env, writes);
        } catch (error) { if (error.status !== 409) throw error;
          return jsonResponse({ ok: true, duplicate: true }, 202, origin, request.url);
        }
      }
    }
    return jsonResponse({ ok: true, recorded: true }, 202, origin, request.url);
  } catch (error) {
    return rateLimitErrorResponse(error, origin, request.url) || jsonResponse({ ok: false, error: error.status === 400 ? 'Evento inválido.' : 'No se pudo registrar el evento.' }, error.status === 400 ? 400 : 503, origin, request.url);
  }
}

export function onRequest(context) { return handleSiteActivity(context); }
