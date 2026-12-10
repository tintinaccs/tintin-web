import { compactAdminRuntimeChecks, runAdminRuntimeChecks } from '../../cloudflare/admin-runtime-health.js';

const HEALTH_CACHE_NAMESPACE = 'tintin-public-health-v1';
const HEALTH_CACHE_SECONDS = 30;
const REQUIRED_CONFIG = [
  'FIREBASE_SERVICE_ACCOUNT_KEY',
  'RESEND_API_KEY',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET'
];

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store, max-age=0',
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer'
    }
  });
}

function healthResponse(request, payload) {
  const response = json(payload, payload.ok ? 200 : 503);
  return request.method === 'HEAD' ? new Response(null, response) : response;
}

export async function handlePublicHealth({ request, env, waitUntil }, {
  readChecks = runAdminRuntimeChecks,
  cacheStorage = globalThis.caches,
} = {}) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const missingConfig = REQUIRED_CONFIG.filter(name => !String(env?.[name] || '').trim());
  let cache;
  const key = new Request(new URL('/_internal/public-health', request.url));
  if (!missingConfig.length) {
    try {
      cache = await cacheStorage?.open(HEALTH_CACHE_NAMESPACE);
      const cached = await cache?.match(key);
      const snapshot = cached && await cached.json();
      if (snapshot?.ok === true) return healthResponse(request, snapshot);
    } catch {
      // El monitor debe poder probar Firestore si falla la caché.
    }
  }

  let runtimeReport = null;
  if (!missingConfig.includes('FIREBASE_SERVICE_ACCOUNT_KEY')) {
    try {
      runtimeReport = await readChecks(env);
    } catch (error) {
      console.error('[health] Admin runtime no disponible:', error?.message || error);
    }
  }

  const adminChecks = compactAdminRuntimeChecks(runtimeReport);
  const firebaseOk = adminChecks.products === true;
  const visualBuilderOk = adminChecks.siteContent === true && adminChecks.visualBuilder === true;
  const adminRuntimeOk = runtimeReport?.ok === true;
  const ok = missingConfig.length === 0 && firebaseOk && visualBuilderOk && adminRuntimeOk;
  const payload = {
    ok,
    service: 'tintin-pages-functions',
    checks: {
      runtime: true,
      configuration: missingConfig.length === 0,
      firebase: firebaseOk,
      adminRuntime: adminRuntimeOk,
      visualBuilder: visualBuilderOk,
    },
    admin: adminChecks,
    checkedAt: new Date().toISOString()
  };

  if (cache && ok) {
    const write = cache.put(key, Response.json(payload, {
      headers: { 'cache-control': `public, max-age=${HEALTH_CACHE_SECONDS}` },
    })).catch(() => {});
    if (typeof waitUntil === 'function') waitUntil(write);
    else await write;
  }
  return healthResponse(request, payload);
}

export function onRequest(context) {
  return handlePublicHealth(context);
}
