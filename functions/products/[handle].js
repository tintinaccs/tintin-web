import {
  decodeFirestoreFields,
  firestoreAdminFindFirstByFields,
  firestoreAdminGet,
  firestoreAdminListAll
} from '../../cloudflare/firebase-admin-ligero.js';

const LEGACY_INDEX_CACHE = 'tintin-legacy-product-aliases-v1';
const LEGACY_INDEX_TTL_SECONDS = 300;
let legacyFallbackMapPromise = null;
let legacyFallbackMapExpiresAt = 0;
const legacyLookup = {
  get: firestoreAdminGet,
  find: firestoreAdminFindFirstByFields,
  list: firestoreAdminListAll,
};

export function normalizeShopifyHandle(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,179}$/.test(raw)) return '';
  const handle = slugify(raw);
  return /^[a-z0-9][a-z0-9-]{0,179}$/.test(handle) ? handle : '';
}

function slugify(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180);
}

export function legacyProductHandleAliases(data) {
  return [...new Set([
    data?.handle,
    data?.Handle,
    data?.slug,
    data?.shopifyHandle,
    data?.sourceMetadata?.handle,
    data?.source_metadata?.handle,
    data?.name,
    data?.title,
    data?.Title
  ].map(slugify).filter(Boolean))];
}

function documentId(document) {
  return String(document?.name || '').split('/').pop() || '';
}

function legacyFallbackMap(env, list = firestoreAdminListAll) {
  if (!legacyFallbackMapPromise || Date.now() >= legacyFallbackMapExpiresAt) {
    legacyFallbackMapExpiresAt = Infinity;
    legacyFallbackMapPromise = list(env, 'products', 1000)
      .then(documents => {
        const aliases = new Map();
        for (const document of documents) {
          const id = documentId(document);
          if (!id) continue;
          const data = decodeFirestoreFields(document?.fields || {});
          for (const alias of legacyProductHandleAliases(data)) {
            if (!aliases.has(alias)) aliases.set(alias, id);
          }
        }
        legacyFallbackMapExpiresAt = Date.now() + LEGACY_INDEX_TTL_SECONDS * 1000;
        return aliases;
      })
      .catch(error => {
        legacyFallbackMapPromise = null;
        legacyFallbackMapExpiresAt = 0;
        throw error;
      });
  }
  return legacyFallbackMapPromise;
}

async function legacyFallbackId({ request, env, waitUntil }, handle, list, cacheStorage) {
  const key = new Request(new URL('/_internal/legacy-product-aliases', request.url));
  let cache;
  try {
    cache = await cacheStorage?.open(LEGACY_INDEX_CACHE);
    const hit = await cache?.match(key);
    if (hit) {
      const aliases = await hit.json();
      return Object.hasOwn(aliases, handle) ? aliases[handle] : '';
    }
  } catch {
    // Una lectura fallida de caché permite reconstruir el mismo índice.
  }

  const aliases = await legacyFallbackMap(env, list);
  const remainingSeconds = Math.floor((legacyFallbackMapExpiresAt - Date.now()) / 1000);
  if (cache && remainingSeconds > 0) {
    const write = cache.put(key, Response.json(Object.fromEntries(aliases), {
      headers: { 'cache-control': `public, max-age=${remainingSeconds}` },
    })).catch(() => {});
    if (typeof waitUntil === 'function') waitUntil(write);
    else await write;
  }
  return aliases.get(handle) || '';
}

function permanentRedirect(request, path) {
  const target = new URL(path, request.url);
  return new Response(null, {
    status: 301,
    headers: {
      location: target.toString(),
      'cache-control': 'public, max-age=3600, s-maxage=86400',
      'x-tintin-legacy-route': 'shopify-product'
    }
  });
}

export async function handleLegacyProduct(context, {
  lookup = legacyLookup,
  cacheStorage = globalThis.caches,
} = {}) {
  const { request, env, params } = context;
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const handle = normalizeShopifyHandle(params?.handle);
  if (!handle) return new Response('Producto no encontrado', { status: 404, headers: { 'cache-control': 'no-store' } });

  try {
    let document = await lookup.get(env, `products/${handle}`);

    if (!document) {
      document = await lookup.find(
        env,
        'products',
        ['handle', 'Handle', 'slug', 'shopifyHandle'],
        handle
      );
    }

    const id = documentId(document) || await legacyFallbackId(context, handle, lookup.list, cacheStorage);
    if (!id) {
      return new Response('Producto no encontrado', {
        status: 404,
        headers: {
          'cache-control': 'public, max-age=300',
          'x-tintin-legacy-route': 'shopify-product-miss'
        }
      });
    }

    return permanentRedirect(request, `/product?id=${encodeURIComponent(id)}`);
  } catch (error) {
    console.error('[shopify-product-redirect] no se pudo resolver handle:', handle, error?.message || error);
    return new Response('No se pudo resolver temporalmente el producto', {
      status: 503,
      headers: { 'cache-control': 'no-store', 'retry-after': '60' }
    });
  }
}

export function onRequest(context) {
  return handleLegacyProduct(context);
}
