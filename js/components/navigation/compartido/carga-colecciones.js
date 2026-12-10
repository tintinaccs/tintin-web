import { interfaceLabel } from '../../../core/store/texto-interfaz.mjs?v=tintin-20261117-texto-interfaz-1';
import { collectionImageUrl } from './iconos.js?v=tintin-20261029-performance-1-p1112';

// Debe empezar en la raíz del sitio: el header vive también en /contact,
// /product, /perfil, etc. Una ruta relativa haría que el navegador busque
// /contact/assets-… y el mismo menú perdería sus imágenes fuera de Inicio.
const COLL_IMG_BASE = '/assets-tintin/images/collections/';
const COLL_PLACEHOLDER = `${COLL_IMG_BASE}col-placeholder.webp`;
const MOBILE_GRADIENT = 'linear-gradient(135deg,#e8c5d0,#c48a9e)';
let started = false;
let lastCollections = null;
let products = Array.isArray(window.PRODUCTS) ? window.PRODUCTS : [];

function text(value) {
  return String(value == null ? '' : value).trim();
}

// La membresía del menú debe ser idéntica en todas las páginas y dispositivos.
// estado-colecciones.js ya entrega únicamente colecciones públicas visibles;
// los productos se usan aquí solo como respaldo visual para imágenes, nunca
// para decidir si una colección aparece o desaparece según la ruta visitada.
function visibleCollections(collections) {
  return collections;
}

// Cuando la colección no tiene imagen propia (o fue eliminada), se usa la
// foto del producto más antiguo de esa categoría como respaldo visual.
// Es puramente de presentación: no se persiste nada en Firestore.
function firstProductImage(slug) {
  const normalized = text(slug).toLowerCase();
  const matches = products.filter(product =>
    text(product?.category || product?.cat).toLowerCase() === normalized &&
    text(product?.name) &&
    product?.active !== false &&
    text(product?.imageUrl)
  );
  if (!matches.length) return '';
  matches.sort((a, b) => (a?.createdAt || 0) - (b?.createdAt || 0));
  return matches[0].imageUrl;
}

function collImgFile(slug) {
  return collectionImageUrl(slug).match(/col-([^/]+)\.webp$/)[1];
}

function safeUrl(value, fallback = '') {
  const candidate = text(value);
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate, window.location.href);
    if (!['https:', 'http:'].includes(parsed.protocol)) return fallback;
    if (location.protocol === 'https:' && parsed.protocol === 'http:' && parsed.origin !== location.origin) return fallback;
    return parsed.href;
  } catch {
    return fallback;
  }
}

function catalogHref(slug) {
  return `/catalogo?cat=${encodeURIComponent(text(slug))}`;
}

function imageCandidates(collection) {
  return [...new Set([
    safeUrl(collection?.image),
    safeUrl(firstProductImage(collection?.slug)),
    safeUrl(collectionImageUrl(collection?.slug)),
    safeUrl(COLL_PLACEHOLDER),
  ].filter(Boolean))];
}

function createCollectionImage(collection, className = '') {
  const image = document.createElement('img');
  const candidates = imageCandidates(collection);
  let index = 0;
  image.className = className;
  image.alt = `Colección ${text(collection?.name) || text(collection?.slug)}`;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.style.width = '100%';
  image.style.height = '100%';
  image.style.objectFit = 'contain';
  image.style.display = 'block';
  image.style.background = 'transparent';

  const next = () => {
    const candidate = candidates[index++];
    if (candidate) image.src = candidate;
    else image.remove();
  };

  image.addEventListener('error', next);
  next();
  return image;
}

function buildDesktopCard(collection) {
  const link = document.createElement('a');
  const icon = document.createElement('div');
  const label = document.createElement('div');
  link.href = catalogHref(collection.slug);
  link.className = 'tt-dropdown-card';
  link.dataset.phase4CollectionNode = '1';
  icon.className = 'tt-dropdown-icon';
  label.className = 'tt-dropdown-label';
  label.textContent = interfaceLabel(text(collection.name) || collection.slug);
  icon.appendChild(createCollectionImage(collection));
  link.append(icon, label);
  return link;
}

function buildTabletCard(collection) {
  const link = document.createElement('a');
  const imageWrap = document.createElement('div');
  const label = document.createElement('span');
  link.href = catalogHref(collection.slug);
  link.className = 'tt-tablet-cat-card';
  link.dataset.phase4CollectionNode = '1';
  imageWrap.className = 'tt-tablet-cat-img';
  imageWrap.appendChild(createCollectionImage(collection));
  label.textContent = text(collection.name) || text(collection.slug);
  link.append(imageWrap, label);
  return link;
}

function buildMobileNode(container, collection) {
  const link = document.createElement('a');
  link.href = catalogHref(collection.slug);
  link.dataset.phase4CollectionNode = '1';
  if (container.classList.contains('tt-mobile-cats-grid')) {
    const imageWrap = document.createElement('div');
    const label = document.createElement('span');
    link.className = 'tt-mobile-cat-card';
    imageWrap.className = 'tt-mobile-cat-img';
    imageWrap.style.background = MOBILE_GRADIENT;
    imageWrap.appendChild(createCollectionImage(collection));
    label.textContent = text(collection.name) || text(collection.slug);
    link.append(imageWrap, label);
  } else {
    link.textContent = interfaceLabel(text(collection.name) || collection.slug);
  }
  return link;
}

function buildSheetItem(collection) {
  const link = document.createElement('a');
  const imageWrap = document.createElement('span');
  const label = document.createElement('span');
  link.href = catalogHref(collection.slug);
  link.className = 'tt-sheet-item';
  link.dataset.phase4CollectionNode = '1';
  imageWrap.className = 'tt-sheet-item-img';
  imageWrap.appendChild(createCollectionImage(collection));
  label.textContent = interfaceLabel(text(collection.name) || collection.slug);
  link.append(imageWrap, label);
  return link;
}

function createStateNode(message, kind = 'info') {
  const wrap = document.createElement('div');
  wrap.className = `tt-collections-nav-state tt-collections-nav-state--${kind}`;
  wrap.dataset.phase4CollectionNode = '1';
  wrap.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  wrap.style.cssText = 'grid-column:1/-1;padding:12px 16px;font-size:12px;color:var(--text-muted,#222222);text-align:center;width:100%;box-sizing:border-box;';
  const messageNode = document.createElement('div');
  messageNode.textContent = message;
  wrap.appendChild(messageNode);

  if (kind === 'error') {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Reintentar';
    retry.style.cssText = 'margin-top:8px;border:0;border-radius:999px;padding:7px 14px;background:#F8AACA;color:#222222!important;font:700 11px Montserrat;cursor:pointer;';
    retry.addEventListener('click', () => {
      started = false;
      initNavCollections(true);
    });
    wrap.appendChild(retry);
  }
  return wrap;
}

function hasUsableFallback(container) {
  return Boolean(container?.querySelector('a[href]'));
}

function removeStateNodes(container) {
  container?.querySelectorAll('.tt-collections-nav-state').forEach(node => node.remove());
}

function renderInto(container, collections, buildNode) {
  if (!container) return;
  removeStateNodes(container);
  container.removeAttribute('aria-busy');

  if (!collections.length) {
    container.replaceChildren(createStateNode('No hay colecciones disponibles'));
    container.dataset.collectionsSignature = '[]';
    container.dataset.phase4CollectionsState = 'empty';
    return;
  }

  const signature = JSON.stringify(collections.map(collection => [
    collection.slug, collection.name, imageCandidates(collection),
  ]));
  if (container.dataset.collectionsSignature === signature && hasUsableFallback(container)) return;
  container.dataset.collectionsSignature = signature;
  container.replaceChildren();
  container.dataset.phase4CollectionsState = 'ready';
  collections.forEach(collection => container.appendChild(buildNode(collection)));
}

function renderLoading() {
  document.querySelectorAll('[data-collections-nav]:not([data-collections-nav="footer"])').forEach(container => {
    removeStateNodes(container);
    container.dataset.phase4CollectionsState = 'loading';
    container.setAttribute('aria-busy', 'true');
    if (!hasUsableFallback(container)) {
      container.appendChild(createStateNode('Cargando colecciones…'));
    }
  });
}

function renderError() {
  document.querySelectorAll('[data-collections-nav]:not([data-collections-nav="footer"])').forEach(container => {
    removeStateNodes(container);
    container.removeAttribute('aria-busy');
    container.dataset.phase4CollectionsState = 'error';
    container.appendChild(createStateNode('No pudimos actualizar las colecciones. Podés seguir usando las opciones disponibles.', 'error'));
  });
}

function renderFooter(container, collections) {
  const signature = JSON.stringify(collections.map(({ slug, name }) => [slug, name]));
  if (container.dataset.collectionsSignature === signature) return;
  const catalog = container.querySelector('[data-footer-catalog]');
  const items = collections.map(collection => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = catalogHref(collection.slug);
    link.textContent = text(collection.name) || text(collection.slug);
    item.appendChild(link);
    return item;
  });
  container.replaceChildren(...(catalog ? [catalog] : []), ...items);
  container.dataset.collectionsSignature = signature;
  container.dataset.phase4CollectionsState = 'ready';
}

function renderAll(collections) {
  const visible = visibleCollections(collections);
  document.querySelectorAll('[data-collections-nav="footer"]').forEach(container => renderFooter(container, visible));
  document.querySelectorAll('[data-collections-nav="desktop"]').forEach(container => renderInto(container, visible, buildDesktopCard));
  document.querySelectorAll('[data-collections-nav="tablet"]').forEach(container => renderInto(container, visible, buildTabletCard));
  document.querySelectorAll('[data-collections-nav="mobile"]').forEach(container => renderInto(container, visible, collection => buildMobileNode(container, collection)));
  document.querySelectorAll('[data-collections-nav="sheet"]').forEach(container => renderInto(container, visible, buildSheetItem));
}

export function needsProductImages() {
  return Boolean(lastCollections?.some(collection =>
    !safeUrl(collection.image) && !firstProductImage(collection.slug)
  ));
}

let loading = null;

export function initNavCollections(force = false) {
  // El shell público se desmonta y vuelve a montar al navegar sin recargar la
  // página. Este módulo permanece cacheado, por lo que `started` puede seguir
  // siendo true mientras el nuevo header todavía está vacío. Rehidratar aquí
  // con el último snapshot evita que las imágenes/categorías desaparezcan en
  // Nosotros, Contacto, Producto o cualquier otra ruta.
  if (started && !force) {
    if (lastCollections) renderAll(lastCollections);
    return loading || Promise.resolve();
  }
  started = true;
  renderLoading();

  // Metadata pública canónica: el menú no espera Firebase/Auth para responder.
  loading = import('../../../pages/collections/datos-publicos-colecciones.js?v=tintin-20261116-discovery-2')
    .then(({ loadCollections }) => loadCollections({
      force,
      onData(collections) {
        lastCollections = collections;
        renderAll(collections);
      },
    }))
    .catch(error => {
      started = false;
      console.error('[nav-collections] No se pudo iniciar la carga:', error);
      renderError();
    }).finally(() => { loading = null; });
  return loading;
}

window.addEventListener('tintin:products-loaded', event => {
  products = Array.isArray(event.detail?.products) ? event.detail.products : [];
  if (lastCollections) renderAll(lastCollections);
});

function isCollectionPage() {
  const path = location.pathname.toLowerCase();
  return /(^|\/)(?:index|catalogo|collections)(?:\.html)?$/.test(path) || path.endsWith('/');
}

function attachDemandLoading() {
  ['btn-tienda', 'btn-tablet-tienda', 'tabbar-tienda'].forEach(id => {
    const control = document.getElementById(id);
    if (!control) return;
    control.addEventListener('click', () => initNavCollections(), { once: true });
  });
}

if (isCollectionPage()) initNavCollections();
else attachDemandLoading();

function slugFromHref(href) {
  try {
    return new URL(href || '', location.href).searchParams.get('cat');
  } catch {
    return null;
  }
}

function sheetImg(collection) {
  return createCollectionImage(collection);
}

export {
  slugFromHref,
  sheetImg,
  COLL_IMG_BASE,
  COLL_PLACEHOLDER,
  collImgFile,
  catalogHref,
  safeUrl,
  createCollectionImage,
};
