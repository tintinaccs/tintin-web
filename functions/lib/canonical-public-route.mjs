import { PUBLIC_ORIGIN } from '../../js/core/store/seo-catalogo.mjs';

// These two paths already have exact Pages Functions routes. Do not widen the
// middleware to the remaining plain-static trailing-slash alias.
const catalogAliases = new Set(['/catalogo', '/catalogo.html']);
const aboutAliases = new Set(['/nosotros', '/nosotros/', '/nosotros.html']);
const editParameter = /preview|editor|edicion|edit|borrador|draft|workspace/i;

// Remove only the unambiguous, literal first-page alias; other bytes (even
// repeated campaign/filter keys, encoded separators and order) are not touched.
function firstPageQuery(url) {
  const raw = url.search.slice(1);
  if (url.searchParams.getAll('page').length !== 1) return raw;
  return raw.split('&').filter(part => part !== 'page=1').join('&');
}

export function redirectPublicAlias(request) {
  if (!['GET', 'HEAD'].includes(request.method)) return null;
  const url = new URL(request.url);
  if (url.origin !== PUBLIC_ORIGIN) return null;
  if (request.headers.has('Authorization')) return null;
  const destination = request.headers.get('Sec-Fetch-Dest');
  if (destination && destination.toLowerCase() !== 'document') return null;
  if ([...url.searchParams.keys()].some(key => editParameter.test(key))) return null;

  const catalog = catalogAliases.has(url.pathname);
  const path = catalog ? '/catalogo' : aboutAliases.has(url.pathname) ? '/about' : '';
  if (!path) return null;
  const query = catalog ? firstPageQuery(url) : url.search.slice(1);
  const nextSearch = query ? '?' + query : '';
  if (url.pathname === path && url.search === nextSearch) return null;
  return new Response(null, { status: 308, headers: {
    location: PUBLIC_ORIGIN + path + nextSearch,
    // The same URL could load in an embedded editor later.
    'cache-control': 'no-store',
  } });
}

export function aboutAliasRoute(context) {
  return redirectPublicAlias(context.request) ?? context.env.ASSETS.fetch(context.request);
}
