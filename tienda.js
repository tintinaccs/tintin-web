/* ============================================================
   TINTIN ACCESORIOS & RELOJES — Main Script
   Vanilla JS, no frameworks, no external dependencies
   ============================================================ */

'use strict';

/* ──────────────────────────────────────
   UTILITIES
────────────────────────────────────── */

/**
 * Format a number as Guaraní: 210000 → "Gs. 210.000"
 */
function formatPrice(num) {
  return 'Gs. ' + num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Previous price (struck-through) + discount %, only when priceBefore > price. */
function discountInfo(p) {
  const now = Number(p && p.price);
  const before = Number(p && p.priceBefore);
  if (!Number.isFinite(now) || !Number.isFinite(before) || now <= 0 || before <= now) return null;
  return { before, percent: Math.max(1, Math.round((1 - now / before) * 100)) };
}

function selectedProductMoney(product, selection = '') {
  return product?.variantCommerceVersion === 2 && window.TintinCatalogPolicy?.priceFor
    ? window.TintinCatalogPolicy.priceFor(product, selection || productInitialSelectionString(product))
    : product;
}
function productInitialSelectionString(product) {
  const groups = productVariantGroups(product);
  const available = product.variantInventory?.find(entry => entry.active !== false && (entry.stock === null || entry.stock > 0)) || product.variantInventory?.[0];
  return available?.attributes ? groups.map(([key]) => available.attributes[key]).join(' / ') : groups.map(([,values]) => values[0]).join(' / ');
}
// Una sola opción por grupo = una única combinación: la tarjeta la agrega directo.
function singleVariantLabel(product) {
  const groups = productVariantGroups(product);
  return groups.length && groups.every(([, values]) => values.length === 1) ? groups.map(([, values]) => values[0]).join(' / ') : '';
}
function priceMarkup(p) {
  const info = discountInfo(p);
  const current = formatPrice(p.price);
  if (!info) return current;
  return `${current} <s class="tt-product-price-old" style="text-decoration:line-through;font-weight:400;font-size:.85em" aria-label="Precio anterior ${formatPrice(info.before)}">${formatPrice(info.before)}</s> <span class="tt-product-discount-pct" style="color:var(--color-state-discount);font-weight:700;font-size:.8em">-${info.percent}%</span>`;
}

function sanitizePlainText(value, maxLength = 4000) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

const escapeAttribute = escapeHtml;

const CLOUDINARY_IMG_HOST = 'res.cloudinary.com';
const CLOUDINARY_UPLOAD_MARKER = '/upload/';
const CLOUDINARY_TT_TRANSFORM_RE = /^f_auto,q_auto(?::best)?,c_limit,w_\d+,dpr_auto\//;

/**
 * Pide a Cloudinary una copia redimensionada/comprimida de la imagen en vez
 * de la original: mismo archivo subido, sin tocar nada en Cloudinary, solo
 * se reescribe la URL de entrega. c_limit no agranda imagenes que ya sean
 * mas chicas que el ancho pedido. Es idempotente: si la URL ya trae una
 * transformacion puesta por esta misma funcion, la reemplaza en vez de
 * apilarla (permite pedir, por ejemplo, la miniatura de una imagen que ya
 * se pidio grande para la vista principal).
 */
function withCloudinaryWidth(href, width) {
  if (!width) return href;
  try {
    const url = new URL(href);
    if (url.hostname !== CLOUDINARY_IMG_HOST) return href;
    if (/\/s--[^/]+--\//.test(url.pathname)) return href;
    const idx = url.pathname.indexOf(CLOUDINARY_UPLOAD_MARKER);
    if (idx === -1) return href;
    const insertAt = idx + CLOUDINARY_UPLOAD_MARKER.length;
    const before = url.pathname.slice(0, insertAt);
    const after = url.pathname.slice(insertAt).replace(/^(?:(?:f_auto,q_auto(?::best)?(?:,c_limit,w_\d+,dpr_auto)?)\/)+/, '');
    url.pathname = `${before}f_auto,q_auto:best,c_limit,w_${width},dpr_auto/${after}`;
    return url.href;
  } catch {
    return href;
  }
}

function sanitizeClassicImageUrl(value, width) {
  const raw = String(value || '').trim();
  if (!raw || /['"<>\u0000-\u001f\u007f]/.test(raw) || raw.length > 2048) return '';
  try {
    const url = new URL(raw, window.location.href);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    if (location.protocol === 'https:' && url.protocol === 'http:' && url.origin !== location.origin) return '';
    return width ? withCloudinaryWidth(url.href, width) : url.href;
  } catch { return ''; }
}

function normalizeClassicCart(items) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 100).map(raw => {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id == null ? '' : raw.id).replace(/["'<>\\]/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
    if (!id) return null;
    const qtyNumber = Number(raw.qty == null ? 1 : raw.qty);
    const priceNumber = Number(raw.price);
    return {
      ...raw,
      id,
      name: sanitizePlainText(raw.name || raw.title || 'Producto', 180),
      cat: sanitizePlainText(raw.cat || raw.category || '', 120),
      variant: sanitizePlainText(raw.variant || '', 120),
      qty: Number.isFinite(qtyNumber) ? Math.max(1, Math.min(99, Math.floor(qtyNumber))) : 1,
      price: Number.isFinite(priceNumber) && priceNumber >= 0 ? priceNumber : 0,
      imageUrl: sanitizeClassicImageUrl(raw.imageUrl || raw.imgUrl || raw.image || ''),
      imgUrl: sanitizeClassicImageUrl(raw.imgUrl || raw.imageUrl || raw.image || ''),
    };
  }).filter(Boolean);
}

/** Out-of-stock (stock explicitly 0 or negative) products never show in
 *  featured/recommended/look-combinator spots — only in category browsing
 *  and search results (catalogo.html handles that separately). */
function isInStock(p) {
  return window.TintinCatalogMerchandising?.isProductInStock?.(p) ?? !(p.stock != null && Number(p.stock) <= 0);
}

/** Guards against malformed/incomplete product docs (no real name — e.g. a
 *  broken CSV row) leaking into the public storefront. */
function hasValidName(p) {
  return !!(p.name && String(p.name).trim());
}

function isFeaturable(p) {
  if (window.TintinCatalogPolicy?.isPurchasable) return window.TintinCatalogPolicy.isPurchasable(p);
  return p.active !== false && isInStock(p) && hasValidName(p) && Number.isFinite(Number(p.price)) && Number(p.price) > 0;
}

/**
 * Get a product by ID from the real, live Firestore catalog. Returns null
 * until estado-productos.js's listener has resolved at least once — callers
 * must handle that (loading state), not assume a product always exists.
 */
function getProductById(id) {
  const pool = window.PRODUCTS || [];
  return pool.find(p => String(p.id) === String(id)) || null;
}

/* ──────────────────────────────────────
   PRODUCT IMAGES (stored in localStorage)
   Key: tt_product_images → { "1": "https://...", "2": "..." }
   Also checks tt_images for prod_{id} slots (new image management system)
────────────────────────────────────── */
function getProductImages() {
  try { return JSON.parse(localStorage.getItem('tt_product_images') || '{}'); } catch { return {}; }
}
function getImagesCache() {
  try { return JSON.parse(localStorage.getItem('tt_images') || '{}'); } catch { return {}; }
}
function getProductImage(id) {
  // 1. Firebase product imageUrl (highest priority)
  const product = getProductById(id);
  if (product) {
    const firebaseImg =
      product.imageUrl  ||
      product.image     ||
      product.img       ||
      product.photo     ||
      product.imageSrc  ||
      product.image_src ||
      product['Image Src'] ||
      product['Variant Image'];
    if (firebaseImg && String(firebaseImg).trim()) return firebaseImg;
  }
  // 2. Legacy localStorage caches (fallback only)
  const imgCache = getImagesCache();
  if (imgCache[`prod_${id}`]) return imgCache[`prod_${id}`];
  return getProductImages()[String(id)] || null;
}
function setProductImage(id, url) {
  const imgs = getProductImages();
  imgs[String(id)] = url;
  localStorage.setItem('tt_product_images', JSON.stringify(imgs));
}
window.setProductImage = setProductImage;

/**
 * Pick N unique random items from an array
 */
function pickRandom(arr, n) {
  const copy = [...arr];
  const result = [];
  while (result.length < n && copy.length > 0) {
    const i = Math.floor(Math.random() * copy.length);
    result.push(copy.splice(i, 1)[0]);
  }
  return result;
}

function productKey(product) {
  return String(product.id ?? product.slug ?? product.name);
}

/**
 * Selección estable: mientras la selección anterior siga completa dentro del
 * pool (mismo tamaño), se conserva y sólo se refrescan sus datos. Se vuelve a
 * sortear únicamente si cambió el pool o si el usuario lo pidió (`reroll`).
 * Así un refresco de datos/imágenes no cambia las tarjetas que ya se ven.
 */
function pickStable(pool, n, previousKeys, reroll) {
  const size = Math.min(n, pool.length);
  if (!reroll && size > 0 && previousKeys.length === size) {
    const byKey = new Map(pool.map(product => [productKey(product), product]));
    if (previousKeys.every(key => byKey.has(key))) return previousKeys.map(key => byKey.get(key));
  }
  return pickRandom(pool, size);
}

/* ──────────────────────────────────────
   CART — localStorage key: tt_cart
────────────────────────────────────── */
const CART_KEY = 'tt_cart';

function getCart() {
  try {
    const stored = localStorage.getItem(CART_KEY) || '[]';
    const normalized = normalizeClassicCart(JSON.parse(stored));
    const serialized = JSON.stringify(normalized);

    // Leer el carrito no debe emitir una escritura si los datos ya están
    // normalizados. sincronizacion-carrito.js intercepta los setItem('tt_cart') y publica
    // tt_cart_updated; escribir en cada lectura hacía que renderCart() se
    // llamara a sí mismo mediante una cadena infinita de microtareas.
    if (stored !== serialized) localStorage.setItem(CART_KEY, serialized);
    return normalized;
  } catch (e) {
    return [];
  }
}

function saveCart(cart) {
  try {
    localStorage.setItem(CART_KEY, JSON.stringify(normalizeClassicCart(cart)));
  } catch {
    // Una restricción de almacenamiento no debe romper el carrito de esta
    // pantalla; el estado en memoria continúa disponible durante la sesión.
  }
}

function showCartToast(message) {
  if (window.TintinCartSyncV2?.showFeedback) return window.TintinCartSyncV2.showFeedback(message, 'success');
  let toast = document.getElementById('tt-added-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'tt-added-toast';
    toast.style.cssText = 'position:fixed;bottom:90px;left:50%;transform:translateX(-50%);background:#F8AACA;color:#fff;padding:12px 24px;border-radius:50px;font-size:0.82rem;font-weight:600;z-index:9999;opacity:0;transition:opacity .3s;white-space:nowrap;font-family:Montserrat;box-shadow:0 4px 20px rgba(34,34,34,0.35)';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.style.opacity = '1';
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => { toast.style.opacity = '0'; }, 2200);
}

function showAddedToCart(productName) {
  showCartToast(`✓ ${productName} agregado al carrito`);
}

// null/undefined stock means "not tracked" — treat as unlimited
function getStockLimit(productId, variant) {
  const product = getProductById(productId);
  if (!product) return Infinity;
  const total = product.stock == null ? Infinity : Math.max(Number(product.stock), 0);
  const option = window.TintinCatalogPolicy?.variantStockLimit?.(product, variant);
  return Math.min(total, option ?? Infinity);
}

async function addToCart(productId, variant = '') {
  const product = getProductById(productId);
  if (!product) return null;
  const cartSync = await import('./js/components/cart/sincronizacion-carrito.js?v=tintin-20261117-activity-2');
  const result = await cartSync.addToCart({
    id: product.id,
    name: product.name,
    price: variant && product.variantCommerceVersion === 2 ? window.TintinCatalogPolicy.priceFor(product, variant).price : product.price,
    qty: 1,
    stock: product.stock,
    cat: product.cat || product.category || '',
    imageUrl: variant ? cartSync.productVariantImage(product, variant, getProductImage(product.id)) : product.imageUrl || product.image || getProductImage(product.id) || '',
    ...(variant ? { variant } : {})
  });
  return result;
}

function removeFromCart(productId, variant) {
  const sid = String(productId);
  const hasVariant = variant !== undefined;
  const normalizedVariant = String(variant || '');
  let cart = getCart().filter(item =>
    String(item.id) !== sid
    || (hasVariant && String(item.variant || '') !== normalizedVariant)
  );
  saveCart(cart);
  updateCartBadge();
  renderCart();
  window.CartFirestoreSync?.removeItem(sid);
}

function updateQty(productId, delta, variant) {
  const sid = String(productId);
  const cart = getCart();
  const hasVariant = variant !== undefined;
  const normalizedVariant = String(variant || '');
  const item = cart.find(i =>
    String(i.id) === sid
    && (!hasVariant || String(i.variant || '') === normalizedVariant)
  );
  if (!item) return;
  if (delta > 0 && item.qty >= getStockLimit(productId, item.variant)) {
    showCartToast(`Ya tenés el máximo disponible de "${item.name}" en el carrito`);
    return;
  }
  item.qty = Math.max(1, item.qty + delta);
  saveCart(cart);
  updateCartBadge();
  renderCart();
  window.CartFirestoreSync?.saveItem(item);
}

function getCartTotal() {
  return getCart().reduce((sum, item) => sum + item.price * item.qty, 0);
}

function getCartCount() {
  return getCart().reduce((sum, item) => sum + item.qty, 0);
}

function updateCartBadge() {
  const count = getCartCount();
  const text = count > 99 ? '99+' : String(count);
  ['cart-badge', 'cart-badge-tablet', 'cart-badge-mobile'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('hidden', count === 0);
  });
}

// Drop cart items whose product was deleted/deactivated, and refresh price/name/image
// from the live catalog so the cart never shows stale data. No-ops until real
// Firestore products have loaded (window.PRODUCTS unset).
function syncCartWithCatalog() {
  const pool = window.PRODUCTS;
  if (!Array.isArray(pool)) return getCart();
  const path = String(window.location.pathname || '').toLowerCase();
  const hasCompleteCatalog = /(^|\/)(catalogo|collections)(?:\.html)?$/.test(path);
  if (!hasCompleteCatalog) return getCart();
  if (window.TintinCatalogPolicy?.reconcileCart) {
    return window.TintinCatalogPolicy.reconcileCart(pool);
  }
  const cart = getCart();
  const synced = cart
    .map(item => {
      const live = pool.find(p => String(p.id) === String(item.id));
      if (!live || !isFeaturable(live)) return null;
      const max = live.stock == null ? 99 : Math.max(0, Number(live.stock));
      return {
        ...item,
        name: live.name,
        price: live.price,
        qty: Math.max(1, Math.min(max || 1, Number(item.qty) || 1)),
        imageUrl: window.TintinCartRuntime?.productVariantImage?.(live, item.variant, item.imageUrl) ?? (item.variant ? item.imageUrl : live.imageUrl || item.imageUrl)
      };
    })
    .filter(Boolean);
  if (JSON.stringify(synced) !== JSON.stringify(cart)) saveCart(synced);
  return synced;
}

let cartPriceNotice = [];

// Conserva los nodos de las líneas existentes (incluido el control enfocado).
// Una actualización de stock/cantidad no reinicia el panel ni su scroll.
function patchCartNode(current, next) {
  if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
    current.replaceWith(next.cloneNode(true));
    return;
  }
  if (current.nodeType === Node.TEXT_NODE) {
    if (current.textContent !== next.textContent) current.textContent = next.textContent;
    return;
  }
  if (current.nodeType !== Node.ELEMENT_NODE) return;
  for (const attr of [...current.attributes]) if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  for (const attr of next.attributes) if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  const nodes = [...next.childNodes];
  nodes.forEach((node, i) => current.childNodes[i] ? patchCartNode(current.childNodes[i], node) : current.appendChild(node.cloneNode(true)));
  while (current.childNodes.length > nodes.length) current.lastChild.remove();
}

function patchCartBody(body, markup) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const key = row => JSON.stringify([row.dataset.id, row.querySelector('[data-cart-variant]')?.dataset.cartVariant || '']);
  const rows = new Map([...body.querySelectorAll('.tt-cart-item')].map(row => [key(row), row]));
  let position = body.firstChild;
  for (const node of [...template.content.children]) {
    const existing = node.matches('.tt-cart-item') ? rows.get(key(node)) : null;
    const target = existing || node;
    if (existing) patchCartNode(existing, node);
    if (target !== position) body.insertBefore(target, position);
    position = target.nextSibling;
  }
  while (position) { const next = position.nextSibling; position.remove(); position = next; }
}

function renderCart() {
  const body = document.getElementById('cart-body');
  const footer = document.getElementById('cart-footer');
  const totalEl = document.getElementById('cart-total');
  if (!body) return;

  const priorPrices = new Map(getCart().map(item => [`${item.id}|${item.variant || ''}`, Number(item.price)]));
  const cart = syncCartWithCatalog();
  const changedPrices = cart.filter(item => {
    const prior = priorPrices.get(`${item.id}|${item.variant || ''}`);
    return Number.isFinite(prior) && Number.isFinite(Number(item.price)) && prior !== Number(item.price);
  }).map(item => ({ name: item.name, from: priorPrices.get(`${item.id}|${item.variant || ''}`), to: Number(item.price) }));
  if (changedPrices.length) cartPriceNotice = changedPrices;
  const priceNoticeHtml = cartPriceNotice.length ? `
    <div class="tt-cart-price-notice" role="status" style="margin:0 0 12px;padding:10px 12px;border-radius:10px;background:#fff4e5;color:#7a4a00;font-size:.8rem;line-height:1.4">
      <strong>Cambió el precio de tu carrito:</strong>
      <ul style="margin:6px 0 0;padding-left:18px">${cartPriceNotice.map(c => `<li>${escapeHtml(c.name)}: ${formatPrice(c.from)} → ${formatPrice(c.to)}</li>`).join('')}</ul>
      <button type="button" data-cart-action="dismiss-price-notice" style="margin-top:8px;background:none;border:0;color:inherit;text-decoration:underline;cursor:pointer;padding:0;font-family:Montserrat;font-size:inherit">Entendido</button>
    </div>` : '';
  if (cart.length === 0) {
    body.innerHTML = `
      <div class="tt-cart-empty">
        <div class="tt-cart-empty-icon">
          <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#F8AACA" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 01-8 0"/></svg>
        </div>
        <div class="tt-cart-empty-text">Tu carrito está vacío.<br>¡Agregá algo hermoso!</div>
        <a href="/catalogo" class="tt-cart-goto-btn">EXPLORAR CATÁLOGO →</a>
      </div>
    `;
    if (footer) footer.style.display = 'none';
    return;
  }

  patchCartBody(body, priceNoticeHtml + cart.map(item => {
    const imgUrl = sanitizeClassicImageUrl(item.imageUrl || getProductImage(item.id), 160);
    const safeId = escapeAttribute(item.id);
    const safeName = escapeHtml(item.name);
    const safeVariant = escapeHtml(item.variant || '');
    const safeVariantAttr = escapeAttribute(item.variant || '');
    const imgHtml = imgUrl
      ? `<img src="${escapeAttribute(imgUrl)}" alt="${escapeAttribute(item.name)}" style="width:100%;height:100%;object-fit:contain;">`
      : `<div style="width:100%;height:100%;background:linear-gradient(135deg,#FDECF2,#F8AACA);display:flex;align-items:center;justify-content:center;"><svg width='32' height='32' viewBox='0 0 24 24' fill='none' stroke='%23e8a0b8' stroke-width='1.5'><path d='M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z'/><circle cx='12' cy='13' r='4'/></svg></div>`;
    return `
    <div class="tt-cart-item" data-id="${safeId}">
      <div class="tt-cart-item-img">${imgHtml}</div>
      <div class="tt-cart-item-info">
        <div class="tt-cart-item-name">${safeName}</div>
        ${item.variant ? `<div style="font-size:0.7rem;color:var(--text-muted);margin-bottom:4px;">${safeVariant}</div>` : ''}
        ${item.purchaseMode === 'preorder' || /bajo pedido/i.test(getProductById(item.id)?.description || getProductById(item.id)?.desc || '') ? '<p class="tt-cart-fulfilment">Bajo pedido · sujeto a confirmación</p>' : ''}
        <div class="tt-cart-item-price">${priceMarkup({ price: item.price, priceBefore: (() => { const p = (window.PRODUCTS || []).find(p => String(p.id) === String(item.id)); return p?.variantCommerceVersion === 2 ? selectedProductMoney(p,item.variant).priceBefore : p?.priceBefore; })() })}</div>
        <div class="tt-cart-qty">
          <button type="button" class="tt-cart-qty-btn" data-cart-action="quantity" data-cart-id="${safeId}" data-cart-variant="${safeVariantAttr}" data-cart-delta="-1" aria-label="Restar">−</button>
          <span class="tt-cart-qty-val">${item.qty}</span>
          <button type="button" class="tt-cart-qty-btn" data-cart-action="quantity" data-cart-id="${safeId}" data-cart-variant="${safeVariantAttr}" data-cart-delta="1" aria-label="Sumar" ${item.qty >= getStockLimit(item.id, item.variant) ? 'disabled' : ''}>+</button>
        </div>
      </div>
      <div class="tt-cart-item-actions">
        <button type="button" class="tt-cart-item-remove" data-cart-action="remove" data-cart-id="${safeId}" data-cart-variant="${safeVariantAttr}" aria-label="Eliminar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
    </div>
  `;
  }).join(''));

  if (footer) {
    footer.style.display = 'block';
    if (!footer.querySelector('.tt-cart-checkout-btn')) footer.innerHTML = `
      <div class="tt-cart-subtotal">
        <span>Subtotal</span>
        <span>${formatPrice(getCartTotal())}</span>
      </div>
      <p id="tt-cart-order-note" hidden>Los productos bajo pedido requieren confirmación de disponibilidad.</p>
      <a href="/checkout" class="tt-cart-checkout-btn" style="margin-top:12px;">
        Finalizar compra →
      </a>
      <button type="button" data-cart-action="close" style="width:100%;min-height:44px;margin-top:8px;padding:10px;background:none;border:1px solid #F8AACA;border-radius:50px;font-size:0.78rem;color:#222222;cursor:pointer;font-family:Montserrat">
        Seguir comprando
      </button>
    `;
    footer.querySelector('.tt-cart-subtotal span:last-child').textContent = formatPrice(getCartTotal());
    footer.querySelector('#tt-cart-order-note').hidden = !cart.some(item => item.purchaseMode === 'preorder' || /bajo pedido/i.test(getProductById(item.id)?.description || getProductById(item.id)?.desc || ''));
  }
  if (totalEl) totalEl.textContent = formatPrice(getCartTotal());
}

/* ──────────────────────────────────────
   SHARED SURFACE CONTROLLER
   One state machine owns shop, search, cart, account, backdrop, focus and
   scroll locking across desktop, tablet and mobile.
────────────────────────────────────── */
let surfaceController = window.TintinSurfaceController;

function setActiveTab(btn) {
  document.querySelectorAll('.tt-tabbar .tt-tabbar-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
}

function restoreDefaultActiveTab() {
  setActiveTab(document.querySelector('.tt-tabbar .tt-tabbar-btn[aria-current="page"]'));
}

function initSurfaceController() {
  surfaceController = window.TintinSurfaceController;
  if (!surfaceController) {
    window.addEventListener('tintin:surface-controller-ready', initSurfaceController, { once: true });
    return;
  }
  if (document.documentElement.dataset.ttSurfacesReady === '1') return;
  document.documentElement.dataset.ttSurfacesReady = '1';
  surfaceController.connect({
    backdrop: document.getElementById('tt-shared-backdrop'),
    morphLayer: document.getElementById('tt-shared-morph'),
  });

  const register = (name, id, triggerSelector, initialFocus, hooks = {}) => {
    const element = document.getElementById(id);
    if (!element) return;
    surfaceController.register(name, { element, triggerSelector, initialFocus, ...hooks });
  };
  // No es un modal: es un dropdown de navegacion sobre la pagina. No debe
  // bloquear scroll, ni poner inert el resto del sitio, ni forzar foco en el
  // primer producto cuando se abre con mouse (ver focusFirst en el
  // controlador, que respeta esto mismo).
  register('desktop-shop', 'tt-tienda-dropdown-panel', '#btn-tienda', '.tt-dropdown-card', { modal: false });
  register('tablet-menu', 'tt-tablet-menu', '#btn-menu-tablet', '#btn-tablet-close');
  register('mobile-shop', 'collections-sheet', '#tabbar-tienda', '#btn-close-sheet');
  register('search', 'search-panel', '[data-nav-action="search"],#tabbar-search', '#search-input', {
    afterClose: () => {
      const input = document.getElementById('search-input');
      const results = document.getElementById('search-results');
      if (input) input.value = '';
      if (results) { results.hidden = false; results.style.display = 'none'; results.replaceChildren(); }
    },
  });
  register('cart', 'cart-drawer', '[data-nav-action="cart"],#tabbar-cart', '#btn-cart-close', { beforeOpen: renderCart });
  window.dispatchEvent(new CustomEvent('tintin:cart-surface-ready'));
  register('account', 'account-drawer', '[data-nav-action="account"]', '#btn-account-close');

  addEventListener('tintin:surface-change', event => {
    const surface = event.detail?.surface;
    if (surface === 'mobile-shop') setActiveTab(document.getElementById('tabbar-tienda'));
    else if (surface === 'search') setActiveTab(document.getElementById('tabbar-search'));
    else if (surface === 'cart') setActiveTab(document.getElementById('tabbar-cart'));
    else if (surface === 'account') setActiveTab(document.getElementById('tabbar-cuenta'));
    else if (surface === 'none') restoreDefaultActiveTab();
  });
}

function openCart(trigger = document.activeElement) {
  return surfaceController?.open('cart', trigger);
}

function closeCart() {
  if (surfaceController?.surface === 'cart') return surfaceController.close('cart-api');
  return false;
}

/* ──────────────────────────────────────
   WHATSAPP MESSAGE BUILDER
────────────────────────────────────── */
const WA_NUMBER = '595981299331';

function buildWAMessage() {
  const cart = getCart();
  if (cart.length === 0) return null;

  let msg = '¡Hola Tintin! 💕 Quiero hacer un pedido:\n\n';
  cart.forEach(item => {
    msg += `• ${item.name} × ${item.qty} = ${formatPrice(item.price * item.qty)}\n`;
  });
  msg += `\n*TOTAL: ${formatPrice(getCartTotal())}*\n\n`;
  msg += '¿Me podés confirmar disponibilidad y coordinar el envío? ¡Gracias!';
  return msg;
}

function goToCheckout() {
  const cart = getCart();
  if (!cart.length) {
    alert('Tu carrito está vacío. ¡Agregá productos primero!');
    return;
  }
  window.location.href = '/checkout';
}

function directWAProduct(product, variant = '') {
  if (!product) return;
  const productUrl = new URL('/product', 'https://tintinaccs.com');
  productUrl.search = '';
  productUrl.searchParams.set('id', String(product.id));
  const variantLine = variant ? `\n  Variante: ${variant}` : '';
  const msg = `¡Hola Tintin! 💕 Me interesa este producto:\n\n• ${product.name}\n  Precio: ${formatPrice(selectedProductMoney(product,variant).price)}${variantLine}\n  Enlace: ${productUrl.href}\n\n¿Está disponible? ¡Gracias!`;
  const url = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(msg)}`;
  window.open(url, '_blank', 'noopener');
}

/* ──────────────────────────────────────
   HEADER SCROLL EFFECT
────────────────────────────────────── */
function initHeaderScroll() {
  const headers = document.querySelectorAll('[data-header-device="desktop"],[data-header-device="tablet"]');
  if (!headers.length) return;
  const hasFullBleedHomeHero = document.body?.classList.contains('tt-public-shell-home');

  let frame = 0;
  function onScroll() {
    frame = 0;
    if (!hasFullBleedHomeHero || window.scrollY > 80) {
      headers.forEach(header => header.classList.add('scrolled'));
    } else {
      headers.forEach(header => header.classList.remove('scrolled'));
    }
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(onScroll); };
  window.addEventListener('scroll', schedule, { passive: true });
  onScroll();
}

/* ──────────────────────────────────────
   TIENDA DROPDOWN
────────────────────────────────────── */
/* ──────────────────────────────────────
   SEARCH PANEL
────────────────────────────────────── */
function initSearch() {
  // El shell modular administra también la carga bajo demanda.
  if (window.TintinPublicShellBootstrapStarted) return;
  // El script clásico delega al mismo controlador que monta el shell.
  // Su inicialización es idempotente: no se instalan dos buscadores.
  import('./js/components/navigation/compartido/control-busqueda.js?v=tintin-20261210-catalog-error-state-2')
    .then(module => module.initSearchController())
    .catch(error => {
      console.error('[search] No se pudo iniciar el buscador:', error);
      const results = document.getElementById('search-results');
      if (results) results.innerHTML = '<p class="tt-search-state" role="alert">No pudimos iniciar el buscador. Recargá la página para reintentar.</p>';
    });
}

/* ──────────────────────────────────────
   CART EVENTS
────────────────────────────────────── */
function initCartEvents() {
  // Delegated click for "add to cart" buttons
  document.addEventListener('click', (e) => {
    const cartAction = e.target.closest('[data-cart-action]');
    if (cartAction) {
      const action = cartAction.dataset.cartAction;
      const id = cartAction.dataset.cartId;
      const variant = Object.hasOwn(cartAction.dataset, 'cartVariant')
        ? cartAction.dataset.cartVariant
        : undefined;
      if (action === 'quantity' && id) updateQty(id, Number(cartAction.dataset.cartDelta) || 0, variant);
      if (action === 'remove' && id) removeFromCart(id, variant);
      if (action === 'close') closeCart();
      if (action === 'dismiss-price-notice') { cartPriceNotice = []; renderCart(); }
      return;
    }
    const btn = e.target.closest('.tt-add-to-cart');
    if (btn) {
      const id = btn.dataset.id;
      if (id) addToCart(id, btn.dataset.variant || '');
    }
  });
}

/* ──────────────────────────────────────
   SKELETON LOADING STATE
────────────────────────────────────── */
// Último HTML pintado por contenedor: un refresco con datos idénticos (p. ej.
// el re-publicado de la política de colecciones) no vuelve a pintar, así no se
// reinician imágenes ni se pierde lo que otros módulos agregaron a las tarjetas.
const _lastGridHtml = new WeakMap();
function _paintGrid(container, state, html) {
  if (container.dataset.loadState === state && _lastGridHtml.get(container) === html) return;
  _setGridState(container, state);
  container.innerHTML = html;
  _lastGridHtml.set(container, html);
}

function _setGridState(container, state) {
  container.dataset.loadState = state;
  if (state === 'loading') container.setAttribute('aria-busy', 'true');
  else container.removeAttribute('aria-busy');
}

function _showProductsSkeleton(containerId, count = 4) {
  const container = document.getElementById(containerId);
  if (!container) return;
  _setGridState(container, 'loading');
  _lastGridHtml.delete(container);
  container.innerHTML = Array.from({ length: count }, () => `
    <div class="tt-product-card tt-skeleton-card" aria-hidden="true">
      <div class="tt-product-img tt-skeleton-img"></div>
      <div class="tt-product-info">
        <div class="tt-skeleton-line" style="width:40%;height:10px;margin-bottom:8px;"></div>
        <div class="tt-skeleton-line" style="width:80%;height:14px;margin-bottom:8px;"></div>
        <div class="tt-skeleton-line" style="width:50%;height:12px;margin-bottom:16px;"></div>
        <div class="tt-skeleton-line" style="width:100%;height:32px;border-radius:50px;"></div>
      </div>
    </div>
  `).join('');
}

/** Estado de error real (nunca productos falsos): la API del catálogo falló o
 *  agotó su propio límite de tiempo. El botón reintenta la carga sin recargar
 *  la página (ver retryProductsLoad). */
function _showProductsLoadError(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;
  _setGridState(container, 'error');
  _lastGridHtml.delete(container);
  container.innerHTML = `
    <div style="grid-column:1/-1;text-align:center;padding:40px 20px;color:var(--text-muted)">
      <p style="margin-bottom:14px;font-size:0.95rem">No pudimos cargar los productos. Revisá tu conexión e intentá de nuevo.</p>
      <button type="button" class="tt-btn" data-products-retry>Reintentar</button>
    </div>`;
}

/* ──────────────────────────────────────
   RENDER PRODUCTS GRID
────────────────────────────────────── */
function _onProductImgError(img) {
  img.style.display = 'none';
  img.insertAdjacentHTML('afterend', '<div class="tt-prod-placeholder tt-prod-ph-svg"></div>');
}
window._onProductImgError = _onProductImgError;

const cardColorSelections = new Map();
document.addEventListener('click', event => {
  const button = event.target.closest?.('[data-card-color]');
  if (!button) return;
  if (button.disabled || button.dataset.cardAvailable === 'false') return;
  const card = button.closest('.tt-product-card, .tt-card');
  if (!card) return;
  event.preventDefault();
  if (button.dataset.cardAvailable === 'false') return;
  cardColorSelections.set(card.dataset.id || card.dataset.productId, button.dataset.cardColor);
  if (cardColorSelections.size > 500) cardColorSelections.delete(cardColorSelections.keys().next().value);
  card.querySelectorAll('[data-card-color]').forEach(option => option.setAttribute('aria-pressed', String(option === button)));
  const image = card.querySelector('.tt-product-img-real, .tt-card-img-wrap > img');
  const src = sanitizeClassicImageUrl(button.dataset.cardImage, 480);
  const catalogCard = card.classList.contains('tt-card');
  if (image && src) {
    // El srcset del catálogo pertenece a la foto inicial; sin quitarlo el navegador no cambiaría la imagen.
    if (catalogCard) { image.removeAttribute('srcset'); image.removeAttribute('sizes'); }
    image.src = src; image.alt = `${button.dataset.productName} — ${button.dataset.cardColor}`;
  } else if (catalogCard) {
    // Catálogo: si el color no tiene foto propia se conserva la actual.
  } else if (src) {
    const next = document.createElement('img'); next.className = 'tt-product-img-real'; next.src = src;
    next.alt = `${button.dataset.productName} — ${button.dataset.cardColor}`;
    card.querySelector('.tt-prod-placeholder')?.replaceWith(next);
  } else if (image) {
    const placeholder = document.createElement('div'); placeholder.className = 'tt-prod-placeholder tt-prod-ph-svg'; image.replaceWith(placeholder);
  }
  const unavailable = button.dataset.cardAvailable === 'false';
  card.classList.toggle('tt-stock-unavailable', unavailable);
  const stockLabel = card.querySelector('.tt-stock-label');
  if (stockLabel) stockLabel.hidden = !unavailable;
  if (button.dataset.cardTarget) card.querySelectorAll('a[href*="/product?"], a[href^="product.html?"]').forEach(link => { link.href = button.dataset.cardTarget; });
});

// Fila de colores compartida por todas las tarjetas (tienda, relacionados, catálogo).
function productCardColorsMarkup(p, colorGroup, selectedColor, activeColor) {
  const inStock = isInStock(p);
  return colorGroup ? `<div class="tt-card-colors" role="group" aria-label="Colores de ${escapeAttribute(p.name)}">${colorGroup[1].map(color => {
    const media = productMediaForOption(p, colorGroup[0], color) || (productVariantGroups(p).some(([key]) => window.TintinProductMedia.isColorKey(key)) ? '' : p.imageUrl || p.image || '');
    const index = productVariantGroups(p).findIndex(([key]) => key === colorGroup[0]);
    const available = inStock && (index < 0 || !productOptionUnavailable(p, index, color));
    const targetColor = available ? color : selectedColor;
    const target = `/product?id=${encodeURIComponent(String(p.id))}${targetColor ? `&color=${encodeURIComponent(targetColor)}` : ''}`;
    const label = `${color}${available ? '' : ' — Agotado'}`;
    return `<button type="button" ${available ? '' : 'disabled aria-disabled="true"'} class="tt-card-color${available ? '' : ' tt-stock-unavailable'}" data-card-color="${escapeAttribute(color)}" data-card-image="${escapeAttribute(media)}" data-card-available="${available}" data-card-target="${escapeAttribute(target)}" data-product-name="${escapeAttribute(p.name)}" aria-label="${escapeAttribute(label)}" title="${escapeAttribute(label)}" aria-pressed="${activeColor === color}"><span class="tt-color-swatch" aria-hidden="true" style="background:${productColorSwatch(color, p) || 'repeating-linear-gradient(45deg,#eee 0 4px,#999 4px 8px)'}"></span></button>`;
  }).join('')}</div>` : '';
}

// Catálogo: misma fila; el color activo es el de la foto que muestra la tarjeta.
function renderProductCardColors(p, imageUrl = '') {
  const colorGroup = productCardColorOptions(p);
  if (!colorGroup) return '';
  const shown = productPhotoIdentity(imageUrl);
  const row = shown ? productVariantMediaRows(p).find(item => window.TintinProductMedia.rowImages(item).some(src => productPhotoIdentity(src) === shown)) : null;
  const activeColor = row?.[colorGroup[0]] || (colorGroup[1].length === 1 ? colorGroup[1][0] : '');
  return productCardColorsMarkup(p, colorGroup, '', activeColor);
}

/* ──────────────────────────────────────
   HOJA «AGREGAR AL CARRITO» (tarjetas con opciones)
   Muestra las opciones elegibles (color, tamaño, forma…), preselecciona la
   que ya tiene la tarjeta y pide confirmación antes de agregar al carrito.
   No navega a otra página.
────────────────────────────────────── */
let _addSheet = null;

function _sheetStyles() {
  if (document.getElementById('tt-add-sheet-style')) return;
  const style = document.createElement('style');
  style.id = 'tt-add-sheet-style';
  style.textContent = `
.tt-as-backdrop{position:fixed;inset:0;z-index:10050;display:flex;align-items:flex-end;justify-content:center;background:rgba(34,34,34,.45);opacity:0;transition:opacity .18s ease;font-family:Montserrat,sans-serif}
.tt-as-backdrop.is-open{opacity:1}
.tt-as{box-sizing:border-box;width:100%;max-width:480px;max-height:92vh;max-height:92dvh;overflow:auto;background:#fff;color:#222;border-radius:20px 20px 0 0;padding:20px 20px calc(20px + env(safe-area-inset-bottom));box-shadow:0 -8px 32px rgba(34,34,34,.18);transform:translateY(24px);transition:transform .22s cubic-bezier(.2,.8,.2,1)}
.tt-as-backdrop.is-open .tt-as{transform:none}
.tt-as-head{display:flex;gap:14px;align-items:center;margin-bottom:16px}
.tt-as-img{flex:0 0 72px;width:72px;height:72px;border-radius:14px;object-fit:cover;background:#FDECF2}
.tt-as-title{margin:0 0 2px;font-size:.72rem;font-weight:700;letter-spacing:.08em;color:#222222}
.tt-as-name{margin:0;font-size:1rem;font-weight:700;line-height:1.3;overflow-wrap:anywhere}
.tt-as-price{margin:4px 0 0;font-size:.95rem;font-weight:700}
.tt-as-group{border:0;margin:0 0 14px;padding:0;min-width:0}
.tt-as-legend{padding:0;margin:0 0 8px;font-size:.78rem;font-weight:700;color:#222222}
.tt-as-opts{display:flex;flex-wrap:wrap;gap:8px}
.tt-as-opt{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 16px;border:1.5px solid #F8AACA;border-radius:999px;background:#fff;color:#222;font:600 .85rem Montserrat,sans-serif;cursor:pointer}
.tt-as-opt[aria-pressed="true"]{border-color:#F8AACA;background:#FDECF2;box-shadow:0 0 0 2px #F8AACA}
.tt-as-opt:disabled{opacity:.45;cursor:not-allowed;text-decoration:line-through}
.tt-as-opt:focus-visible,.tt-as-btn:focus-visible{outline:3px solid #222222;outline-offset:2px}
.tt-as-dot{width:16px;height:16px;border-radius:50%;border:1px solid rgba(34,34,34,.25);flex:0 0 16px}
.tt-as-summary{margin:4px 0 14px;padding:12px 14px;border-radius:12px;background:#FDECF2;font-size:.85rem;line-height:1.5}
.tt-as-msg{min-height:1.2em;margin:0 0 10px;font-size:.82rem;font-weight:600;color:#222222}
.tt-as-actions{display:flex;gap:10px}
.tt-as-btn{flex:1;min-height:48px;border-radius:999px;border:1.5px solid #F8AACA;font:700 .9rem Montserrat,sans-serif;cursor:pointer;padding:0 16px}
.tt-as-btn--ok{background:#F8AACA;color:#222}
.tt-as-btn--no{background:#fff;color:#222}
.tt-as-btn:disabled{opacity:.6;cursor:not-allowed}
@media (min-width:640px){.tt-as-backdrop{align-items:center}.tt-as{border-radius:20px;padding-bottom:20px}}
@media (prefers-reduced-motion:reduce){.tt-as-backdrop,.tt-as{transition:none}}`;
  document.head.appendChild(style);
}

// Combinaciones que realmente se pueden comprar (con stock y activas).
function _sheetCombos(p) {
  const groups = productVariantGroups(p);
  if (!groups.length) return [];
  if (p.variantCommerceVersion === 2) {
    return (Array.isArray(p.variantInventory) ? p.variantInventory : [])
      .filter(row => row && row.active !== false && (row.stock === null || row.stock > 0)
        && groups.every(([key, values]) => values.includes(row.attributes?.[key])))
      .map(row => ({ ...row.attributes }));
  }
  if (Array.isArray(p.variantInventory)) {
    return p.variantInventory.filter(row => Number.isInteger(row.stock) && row.stock > 0).map(row => {
      const parts = String(row.variant || '').split('/').map(v => v.trim());
      return Object.fromEntries(groups.map(([key], i) => [key, parts[i]]));
    }).filter(sel => groups.every(([key, values]) => values.includes(sel[key])));
  }
  if (!isInStock(p)) return [];
  return groups.reduce((acc, [key, values]) => acc.flatMap(sel => values.map(v => ({ ...sel, [key]: v }))), [{}]);
}

function _sheetVariantString(p, sel) {
  return productVariantGroups(p).map(([key]) => sel[key]).join(' / ');
}

function closeCardAddSheet() {
  if (!_addSheet) return;
  const { root, trigger, onKey } = _addSheet;
  _addSheet = null;
  document.removeEventListener('keydown', onKey, true);
  root.classList.remove('is-open');
  setTimeout(() => root.remove(), 200);
  document.documentElement.style.overflow = _addSheetPrevOverflow;
  if (trigger && trigger.isConnected) trigger.focus();
}
let _addSheetPrevOverflow = '';

function openCardAddSheet(productId, trigger = document.activeElement) {
  const p = getProductById(productId);
  if (!p || !isInStock(p) || _addSheet) return false;
  const groups = productVariantGroups(p);
  const combos = _sheetCombos(p);
  if (!groups.length || !combos.length) return false;
  _sheetStyles();

  const savedColor = cardColorSelections.get(String(p.id));
  const colorGroup = productCardColorOptions(p);
  const start = productPreferredSelection(p, colorGroup && savedColor ? { [colorGroup[0]]: savedColor } : {});
  let sel = combos.find(c => groups.every(([key]) => c[key] === start[key])) || combos[0];

  const uid = `tt-as-${Date.now().toString(36)}`;
  const root = document.createElement('div');
  root.className = 'tt-as-backdrop';
  root.innerHTML = `
    <div class="tt-as" role="dialog" aria-modal="true" aria-labelledby="${uid}-name" aria-describedby="${uid}-summary">
      <div class="tt-as-head">
        <img class="tt-as-img" alt="" width="72" height="72">
        <div>
          <p class="tt-as-title">Agregar al carrito</p>
          <h2 class="tt-as-name" id="${uid}-name"></h2>
          <p class="tt-as-price"></p>
        </div>
      </div>
      <div class="tt-as-groups"></div>
      <p class="tt-as-summary" id="${uid}-summary"></p>
      <p class="tt-as-msg" role="status" aria-live="polite"></p>
      <div class="tt-as-actions">
        <button type="button" class="tt-as-btn tt-as-btn--no" data-as-cancel>Cancelar</button>
        <button type="button" class="tt-as-btn tt-as-btn--ok" data-as-confirm>Sí, agregar</button>
      </div>
    </div>`;
  const q = selector => root.querySelector(selector);
  q('.tt-as-name').textContent = p.name;

  const render = () => {
    const variant = _sheetVariantString(p, sel);
    const money = selectedProductMoney(p, variant);
    q('.tt-as-price').textContent = formatPrice(Number(money?.price ?? p.price) || 0);
    const photo = sanitizeClassicImageUrl(window.TintinProductMedia.galleryImages(p, sel)[0] || p.imageUrl || p.image || getProductImage(p.id), 240);
    const img = q('.tt-as-img');
    if (photo) { img.src = photo; img.hidden = false; } else img.hidden = true;
    const holder = q('.tt-as-groups');
    holder.textContent = '';
    for (const [key, values] of groups) {
      const field = document.createElement('fieldset');
      field.className = 'tt-as-group';
      const legend = document.createElement('legend');
      legend.className = 'tt-as-legend';
      legend.textContent = key;
      const row = document.createElement('div');
      row.className = 'tt-as-opts';
      for (const value of values) {
        const available = combos.some(c => c[key] === value);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tt-as-opt';
        button.dataset.asKey = key;
        button.dataset.asValue = value;
        button.setAttribute('aria-pressed', String(sel[key] === value));
        if (!available) { button.disabled = true; button.title = `${value} — Agotado`; }
        if (window.TintinProductMedia.isColorKey(key)) {
          const dot = document.createElement('span');
          dot.className = 'tt-as-dot';
          dot.setAttribute('aria-hidden', 'true');
          dot.style.background = productColorSwatch(value, p) || '#eee';
          button.appendChild(dot);
        }
        button.appendChild(document.createTextNode(available ? value : `${value} (agotado)`));
        row.appendChild(button);
      }
      field.append(legend, row);
      holder.appendChild(field);
    }
    q('.tt-as-summary').textContent = `¿Agregar a tu carrito «${p.name}» — ${groups.map(([key]) => `${key}: ${sel[key]}`).join(', ')}?`;
  };

  root.addEventListener('click', async event => {
    if (event.target === root || event.target.closest('[data-as-cancel]')) return closeCardAddSheet();
    const opt = event.target.closest('.tt-as-opt');
    if (opt && !opt.disabled) {
      const { asKey, asValue } = opt.dataset;
      const score = c => groups.reduce((n, [key]) => n + (c[key] === sel[key] ? 1 : 0), 0);
      const candidates = combos.filter(c => c[asKey] === asValue);
      sel = candidates.reduce((best, c) => (score(c) > score(best) ? c : best), candidates[0]);
      q('.tt-as-msg').textContent = '';
      render();
      root.querySelector(`.tt-as-opt[data-as-key="${CSS.escape(asKey)}"][aria-pressed="true"]`)?.focus();
      return;
    }
    const ok = event.target.closest('[data-as-confirm]');
    if (!ok || ok.disabled) return;
    ok.disabled = true;
    ok.setAttribute('aria-busy', 'true');
    q('.tt-as-msg').textContent = '';
    try {
      const result = await addToCart(p.id, _sheetVariantString(p, sel));
      if (result?.changed) return closeCardAddSheet();
      q('.tt-as-msg').textContent = result?.reason === 'already_in_cart'
        ? 'Esta opción ya está en tu carrito.'
        : 'No hay más stock disponible de esta opción.';
    } catch (error) {
      console.error('[tienda] No se pudo agregar al carrito:', error);
      q('.tt-as-msg').textContent = 'No pudimos agregarlo. Intentá de nuevo.';
    } finally {
      ok.disabled = false;
      ok.removeAttribute('aria-busy');
    }
  });

  const onKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); closeCardAddSheet(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [...root.querySelectorAll('button:not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);
  _addSheet = { root, trigger, onKey };
  _addSheetPrevOverflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden';
  render();
  document.body.appendChild(root);
  requestAnimationFrame(() => root.classList.add('is-open'));
  (root.querySelector('.tt-as-opt[aria-pressed="true"]') || q('[data-as-confirm]')).focus();
  return true;
}
window.openCardAddSheet = openCardAddSheet;

document.addEventListener('click', event => {
  const button = event.target.closest?.('[data-card-options]');
  if (!button || button.disabled) return;
  event.preventDefault();
  openCardAddSheet(button.dataset.cardOptions, button);
});

function renderProductCardMarkup(p, options = {}) {
  const inStock = isInStock(p);
  const isNew = Boolean(inStock && window.TintinCatalogMerchandising?.isNewProduct?.(p));
  const displayBadge = !inStock ? 'Agotado' : (isNew ? 'Nuevo' : p.badge);
  const badgeClass = displayBadge === 'Nuevo' ? 'nuevo' : '';
  const badgeHTML = displayBadge && inStock ? `<span class="tt-product-badge ${badgeClass}">${escapeHtml(displayBadge)}</span>` : '';
  const stockLabel = `<span class="tt-stock-label" aria-hidden="true" ${inStock ? 'hidden' : ''}>Agotado</span>`;
  const colorGroup = productCardColorOptions(p);
  const savedColor = cardColorSelections.get(String(p.id));
  const preferred = productPreferredSelection(p, colorGroup && savedColor ? { [colorGroup[0]]: savedColor } : {});
  const selectedColor = colorGroup && preferred[colorGroup[0]] || '';
  const imgUrl = sanitizeClassicImageUrl(Object.keys(preferred).length ? window.TintinProductMedia.galleryImages(p, preferred)[0] || '' : p.imageUrl || p.image || getProductImage(p.id), 480);
  const initialRow = productVariantMediaRows(p).find(row => window.TintinProductMedia.rowImages(row).some(src => productPhotoIdentity(src) === productPhotoIdentity(imgUrl)));
  const activeColor = selectedColor || (colorGroup && initialRow?.[colorGroup[0]]) || (colorGroup?.[1].length === 1 ? colorGroup[1][0] : '');
  const colorsHTML = productCardColorsMarkup(p, colorGroup, selectedColor, activeColor);
  const safeId = escapeAttribute(p.id);
  const safeName = escapeHtml(p.name);
  const productHref = `/product?id=${encodeURIComponent(String(p.id))}${selectedColor ? `&color=${encodeURIComponent(selectedColor)}` : ''}`;
  const imgContent = imgUrl
    ? `<img src="${escapeAttribute(imgUrl)}" alt="${escapeAttribute(p.name)}" class="tt-product-img-real" loading="${options.related ? 'eager' : 'lazy'}" decoding="async" onerror="_onProductImgError(this)">`
    : `<div class="tt-prod-placeholder tt-prod-ph-svg"></div>`;
  // «Ver» abre la ficha; el segundo botón agrega directo si no hay opciones que elegir.
  const hasVariants = productVariantGroups(p).length > 0;
  const singleVariant = hasVariants ? singleVariantLabel(p) : '';
  const secondaryAction = !inStock
    ? `<button type="button" class="tt-btn tt-btn-sm tt-btn-outline" disabled aria-disabled="true">Agotado</button>`
    : hasVariants && !singleVariant
      ? `<button type="button" class="tt-btn tt-btn-sm tt-btn-outline" data-card-options="${safeId}" aria-haspopup="dialog" aria-label="Agregar ${escapeAttribute(p.name)} al carrito: elegir y confirmar opciones">Agregar al carrito</button>`
      : `<button type="button" class="tt-btn tt-btn-sm tt-btn-outline tt-add-to-cart" data-id="${safeId}"${singleVariant ? ` data-variant="${escapeAttribute(singleVariant)}"` : ''} aria-label="Agregar ${escapeAttribute(p.name)} al carrito">Agregar al carrito</button>`;

  return `
    <article class="tt-product-card${inStock ? '' : ' tt-stock-unavailable'}" data-id="${safeId}" data-category="${escapeAttribute(p.category || p.cat || '')}">
      <a href="${productHref}" class="tt-product-img tt-product-card-img-link" aria-label="Ver ${escapeAttribute(p.name)}">
        ${badgeHTML}${stockLabel}
        ${imgContent}
      </a>
      <div class="tt-product-info">
        <div class="tt-product-cat">${escapeHtml(p.category || p.cat || '')}</div>
        <h3 class="tt-product-name"><a href="${productHref}">${safeName}</a></h3>
        <div class="tt-product-price">${priceMarkup(p.variantCommerceVersion === 2 ? selectedProductMoney(p) : p)}</div>
        ${colorsHTML}
        <div data-review-rating hidden style="font-size:12px;color:#222222;font-weight:700;margin-top:4px"></div>
        <div class="tt-product-actions">
          <a href="${productHref}" class="tt-btn tt-btn-sm" aria-label="Ver ${escapeAttribute(p.name)}">Ver</a>
          ${secondaryAction}
        </div>
      </div>
    </article>
  `;
}

function renderProductsGrid(containerId, products) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (!products.length) {
    _paintGrid(container, 'empty', `<div class="tt-products-empty" style="grid-column:1/-1;text-align:center;padding:40px 20px;color:var(--text-muted)">No hay productos disponibles todavía.</div>`);
    return;
  }

  const ordered = [...products.filter(isInStock), ...products.filter(product => !isInStock(product))];
  _paintGrid(container, 'ready', ordered.map(renderProductCardMarkup).join(''));
}

// Home discovery carousel: duplicate-free selection reusing the canonical
// product-card renderer (links and cart). The selection is stable
// across data refreshes; it is re-rolled only when the user asks for it.
let homeSelectionKeys = [];

function renderRandomHomeProducts(options = {}) {
  const grid = document.getElementById('products-grid');
  if (!grid) return;
  // Sin respuesta del catálogo todavía: el esqueleto/error lo gobierna
  // initProductsLoadState; no se pinta "vacío" por datos no resueltos.
  if (!Array.isArray(window.PRODUCTS)) return;
  const seen = new Set();
  const pool = window.PRODUCTS.filter(isFeaturable).filter(product => {
    const key = productKey(product);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const home = window.TintinProductsStore?.homeSelection;
  const selection = home ? home.discovery.map(id => pool.find(product => String(product.id) === id)).filter(Boolean)
    : pickStable(pool, 5, homeSelectionKeys, options.reroll === true);
  homeSelectionKeys = selection.map(productKey);
  renderProductsGrid('products-grid', selection);
  // "Ver otra selección" solo tiene sentido si quedan productos sin mostrar.
  setHomeRefreshVisible((home?.poolSize ?? pool.length) > selection.length);
}
window.renderRandomHomeProducts = renderRandomHomeProducts;

/* ──────────────────────────────────────
   COMPLETÁ TU LOOK COMBINATOR
────────────────────────────────────── */
let currentCombo = [];
let lookSelectionKeys = [];

function setLookSectionVisible(visible) {
  const section = document.getElementById('look-section');
  if (section) section.style.display = visible ? '' : 'none';
  const actions = document.getElementById('look-actions');
  if (actions) actions.style.display = visible ? '' : 'none';
}

function setHomeRefreshVisible(visible) {
  const refresh = document.getElementById('btn-home-random-products');
  if (refresh) refresh.style.display = visible ? '' : 'none';
}

function renderLookCombo(options = {}) {
  const grid = document.getElementById('look-grid');
  if (!grid) return;
  if (!Array.isArray(window.PRODUCTS)) return;

  const productPool = window.PRODUCTS.filter(isFeaturable);
  // Sin productos comprables no hay combinación que ofrecer: la sección se
  // oculta (y vuelve sola cuando llegan datos) en vez de mostrar un hueco.
  if (!productPool.length) {
    currentCombo = [];
    lookSelectionKeys = [];
    _paintGrid(grid, 'empty', '');
    grid.setAttribute('aria-busy', 'false');
    setLookSectionVisible(false);
    return;
  }
  setLookSectionVisible(true);
  const home = window.TintinProductsStore?.homeSelection;
  currentCombo = home ? home.look.map(id => productPool.find(product => String(product.id) === id)).filter(Boolean)
    : pickStable(productPool, 3, lookSelectionKeys, options.reroll === true);
  lookSelectionKeys = currentCombo.map(productKey);
  const otra = document.getElementById('btn-otra-combo');
  if (otra) otra.style.display = (home?.poolSize ?? productPool.length) > currentCombo.length ? '' : 'none';
  const add = document.getElementById('btn-add-combo');
  if (add) add.disabled = false;

  grid.setAttribute('aria-busy', 'false');
  _paintGrid(grid, 'ready', currentCombo.map(p => {
    const imgUrl = sanitizeClassicImageUrl(p.imageUrl || p.image || getProductImage(p.id), 480);
    const safeId = escapeAttribute(p.id);
    const productHref = `/product?id=${encodeURIComponent(String(p.id))}`;
    const imgContent = imgUrl
      ? `<img src="${escapeAttribute(imgUrl)}" alt="${escapeAttribute(p.name)}" style="width:100%;height:100%;object-fit:contain;background:transparent;" loading="lazy" onerror="this.style.display='none';this.parentElement.classList.add('tt-look-card-img-ph')">`
      : '';
    return `
    <div class="tt-look-card">
      <a href="${productHref}" class="tt-look-card-inner">
        <div class="tt-look-card-img${imgUrl ? '' : ' tt-look-card-img-ph'}">${imgContent}</div>
        <div class="tt-look-card-body">
          <div class="tt-look-card-name">${escapeHtml(p.name)}</div>
          <div class="tt-look-card-price">${formatPrice(p.price)}</div>
        </div>
      </a>
      <div class="tt-look-card-foot">
        <button type="button" class="tt-btn tt-btn-sm tt-add-to-cart" data-id="${safeId}" style="width:100%;">+ Agregar al carrito</button>
      </div>
    </div>`;
  }).join(''));
}

async function rerollHome(kind, button) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    if (window.TintinProductsStore?.rerollHome) await window.TintinProductsStore.rerollHome(kind);
    else if (kind === 'look') renderLookCombo({reroll:true});
    else renderRandomHomeProducts({reroll:true});
    button.removeAttribute('title');
    const status = document.getElementById('home-selection-status');
    if (status) status.textContent = '';
  } catch (error) {
    console.warn('[home-selection]', error);
    button.title = 'No pudimos actualizar la selección. Volvé a intentar.';
    let status = document.getElementById('home-selection-status');
    if (!status) {
      status = document.createElement('p');
      status.id = 'home-selection-status';
      status.setAttribute('role', 'status');
      button.after(status);
    }
    status.textContent = button.title;
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

function initLookCombinator() {
  const btnOtra = document.getElementById('btn-otra-combo');
  const btnAdd = document.getElementById('btn-add-combo');

  renderLookCombo();

  // Bind exactly once: initLookCombinator() puede invocarse más de una vez,
  // pero #btn-otra-combo/#btn-add-combo son botones estáticos — sin esta
  // guarda cada invocación apilaba otro handler y un solo clic agregaba la
  // combinación N veces.
  if (btnOtra && !btnOtra.dataset.ttBound) {
    btnOtra.dataset.ttBound = '1';
    btnOtra.addEventListener('click', () => {
      void rerollHome('look', btnOtra);
    });
  }

  if (btnAdd && !btnAdd.dataset.ttBound) {
    btnAdd.dataset.ttBound = '1';
    btnAdd.addEventListener('click', async () => {
      if (currentCombo.length === 0) return;
      btnAdd.disabled = true;
      btnAdd.setAttribute('aria-busy', 'true');
      try {
        const cartSync = await import('./js/components/cart/sincronizacion-carrito.js?v=tintin-20261117-activity-2');
        const results = [];
        for (const p of currentCombo) {
          results.push(await cartSync.addToCart({
            id: p.id,
            name: p.name,
            price: p.price,
            qty: 1,
            stock: p.stock,
            cat: p.cat || p.category || '',
            imageUrl: p.imageUrl || p.image || getProductImage(p.id) || ''
          }));
        }
        const anySkipped = results.some(result => !result?.changed);
        if (anySkipped) showCartToast('Algunos productos de la combinación ya llegaron a su stock máximo');
      } catch (error) {
        console.error('[look-combo] No se pudo agregar la combinación al carrito.', error);
        showCartToast('No pudimos agregar la combinación. Inténtalo nuevamente.');
      } finally {
        btnAdd.disabled = false;
        btnAdd.removeAttribute('aria-busy');
      }
    });
  }
}

/* ──────────────────────────────────────
   PRODUCT DETAIL PAGE
────────────────────────────────────── */
function initProductPage() {
  if (!document.getElementById('product-detail')) return;
  // One-time only: finds the product for the current URL and does the first
  // render. Later Firestore updates for this same product go straight through
  // _renderProductDetail (called directly from estado-productos.js), which is
  // idempotent and safe to call any number of times — it never re-runs this
  // lookup/registration logic, so it can't stack up duplicate listeners.
  if (window._productPageInited) return;
  window._productPageInited = true;

  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  if (!id) { _showProductNotFound(); return; }

  const immediate = getProductById(id);
  if (immediate) {
    _renderProductDetail(immediate);
  } else if (Array.isArray(window.PRODUCTS)) {
    // Firestore already answered and this real ID is not in the public
    // product set (deleted, inactive, nameless or unavailable).
    _showProductNotFound();
  } else {
    // Wait for the first real Firestore response. A connection/rules failure
    // is a load error, not evidence that the product does not exist.
    const deadlineAt = Date.now() + PRODUCT_PAGE_LOAD_DEADLINE_MS;
    function cleanup() {
      window.removeEventListener('tintin:products-loaded', onProductsLoaded);
      window.removeEventListener('tintin:products-error', onProductsError);
      window.clearTimeout(_pdLoadTimer);
    }
    function finishAtDeadline() {
      cleanup();
      if (!_pdProduct) _showProductLoadError();
    }
    function armDeadline() {
      window.clearTimeout(_pdLoadTimer);
      _pdLoadTimer = window.setTimeout(finishAtDeadline, Math.max(0, deadlineAt - Date.now()));
    }
    function onProductsLoaded() {
      cleanup();
      const p = getProductById(id);
      if (p) _renderProductDetail(p);
      else _showProductNotFound();
    }
    function onProductsError() {
      // Un error intermedio puede llegar mientras el respaldo por API sigue
      // vivo. Conservamos la ficha hasta el plazo original, sin reiniciarlo:
      // ningún evento externo puede prolongar el loading indefinidamente.
      if (Date.now() >= deadlineAt) finishAtDeadline();
    }
    window.addEventListener('tintin:products-loaded', onProductsLoaded);
    window.addEventListener('tintin:products-error', onProductsError);
    armDeadline();
  }
}

// Product detail page: state shared across re-renders. Firestore pushes a
// fresh snapshot del documento de este producto y cada entrega vuelve a
// renderizar la ficha para que precio/stock permanezcan en vivo sin descargar
// el catálogo completo. Event listeners on the static buttons below are
// bound exactly once (guarded by dataset.ttBound) and always read the latest
// values from here — never from a particular render's closure — so repeated
// snapshots refresh the displayed data without ever stacking up duplicate
// click handlers (which was the root cause of one click adding N units).
let _pdProduct = null;
let _pdRenderedSignature = '';
let _pdQty = 1;
let _pdMaxQty = 99;
let _pdGalleryIndex = 0;
let _pdGalleryImages = [];
let _pdLoadTimer = 0;
const PRODUCT_PAGE_LOAD_DEADLINE_MS = 12000;

function _pdUpdateQtyUI() {
  if (_pdProduct?.variantCommerceVersion === 2 && window.TintinCatalogPolicy?.priceFor) {
    const moneyNode = document.getElementById('product-price');
    try {
      const resolved = window.TintinCatalogPolicy.priceFor(_pdProduct,_pdGetSelectedVariant());
      if (moneyNode) moneyNode.innerHTML = priceMarkup(resolved);
    } catch { if (moneyNode) moneyNode.textContent = 'Elegí una combinación disponible'; }
  }

  const hasStock = window.TintinCatalogMerchandising?.isProductInStock?.(_pdProduct) ?? !(_pdProduct?.stock != null && Number(_pdProduct.stock) <= 0);
  const total = hasStock ? (_pdProduct?.stock == null || _pdProduct.stock === '' ? 99 : Math.max(0, Number(_pdProduct.stock) || 0)) : 0;
  const selected = _pdGetSelectedVariant();
  const variantLimit = selected ? window.TintinCatalogPolicy?.variantStockLimit?.(_pdProduct, selected) : null;
  _pdMaxQty = Math.min(total, variantLimit ?? 99);
  _pdQty = Math.max(1, Math.min(_pdQty, _pdMaxQty));
  const qtyVal = document.getElementById('qty-val');
  const qtyMinus = document.getElementById('btn-qty-minus');
  const qtyPlus = document.getElementById('btn-qty-plus');
  if (qtyVal) qtyVal.textContent = _pdQty;
  if (qtyMinus) qtyMinus.disabled = _pdQty <= 1;
  if (qtyPlus) qtyPlus.disabled = _pdQty >= _pdMaxQty;
  const qtyStock = document.getElementById('qty-stock');
  if (qtyStock) qtyStock.textContent = variantLimit != null ? (variantLimit === 0 ? 'Esta opción está sin stock' : `Disponibles en esta opción: ${_pdMaxQty}`) : total === 0 ? 'Sin stock' : total <= 10 ? `Solo ${total} disponibles` : '';
  const unavailable = _pdMaxQty <= 0;
  const gallery = document.getElementById('gallery-main');
  gallery?.classList.toggle('tt-stock-unavailable', unavailable);
  if (gallery) {
    let label = gallery.querySelector('.tt-stock-label');
    if (!label) {
      label = document.createElement('span');
      label.className = 'tt-stock-label'; label.textContent = 'AGOTADO';
      label.setAttribute('aria-hidden', 'true'); gallery.appendChild(label);
    }
    label.hidden = !unavailable;
  }
  const status = document.getElementById('product-status');
  if (status) {
    status.textContent = unavailable ? 'Agotado' : /bajo pedido/i.test(_pdProduct?.description || _pdProduct?.desc || '') ? 'Bajo pedido · sujeto a confirmación de stock' : 'Disponible';
    status.dataset.stockState = unavailable ? 'out' : 'available';
  }
  for (const id of ['btn-product-add-cart', 'btn-product-buy-now']) {
    const button = document.getElementById(id);
    if (button && !button.dataset.busy) button.disabled = _pdMaxQty <= 0;
  }
}

function productVariantGroups(product) {
  const groups = new Map();
  const add = (key, raw) => {
    const values = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
    const options = groups.get(key) || [];
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text && !options.includes(text)) options.push(text);
    }
    if (options.length) groups.set(key, options);
  };
  if (Array.isArray(product?.variants)) {
    const metadata = new Set(['price', 'sku', 'imageUrl', 'imageUrls', 'stock', 'active', 'colorHex', 'swatch']);
    for (const row of product.variants) {
      if (!row || typeof row !== 'object') continue;
      for (const key of Object.keys(row)) if (!metadata.has(key)) add(key, row[key]);
    }
  } else {
    for (const [key, values] of Object.entries(product?.variants || {})) add(key, values);
  }
  if(product?.variantCommerceVersion===2) {
    const entries=Array.isArray(product.variantInventory)?product.variantInventory:[];
    return [...groups].map(([key,values])=>[key,values.filter(value=>entries.some(row=>row?.attributes?.[key]===value && row.active!==false))]);
  }
  return [...groups];
}

function productColorSwatch(value, product) {
  const key = window.TintinProductMedia.colorKey(product);
  const row = window.TintinProductMedia.mediaRows(product).find(row => String(row?.[key] || '').trim().toLocaleLowerCase('es') === String(value).trim().toLocaleLowerCase('es'));
  return window.TintinProductColors.swatch(value, row);
}

function productOptionUnavailable(product, groupIndex, option) {
  if (product?.variantCommerceVersion === 2) {
    const key = productVariantGroups(product)[groupIndex]?.[0];
    return !(Array.isArray(product.variantInventory) && product.variantInventory.some(row => row?.attributes?.[key] === option && row.active !== false && (row.stock === null || row.stock > 0)));
  }
  if (product?.stock != null && product.stock !== '' && Number(product.stock) <= 0) return true;
  if (!Array.isArray(product?.variantInventory)) return false;
  const entries = product.variantInventory.filter(row => String(row.variant || '').split('/').map(v => v.trim())[groupIndex] === option);
  return !entries.some(row => Number.isInteger(row.stock) && row.stock > 0);
}

function productVariantMediaRows(product) {
  return window.TintinProductMedia.mediaRows(product);
}

function productPreferredSelection(product, preferred = {}, keepUnavailable = false) {
  const groups = productVariantGroups(product);
  if (!groups.length) return {};
  const media=[...(Array.isArray(product.variantMedia)?product.variantMedia:[]),...(Array.isArray(product.variants)?product.variants:[])];
  const hasSelectionPhoto=selection=>media.some(row=>row && groups.some(([key])=>row[key]!=null) && groups.every(([key])=>row[key]==null || row[key]===selection[key]) && (row.imageUrl || row.imageUrls?.length));
  if (product?.variantCommerceVersion === 2) {
    const rows = Array.isArray(product.variantInventory)?product.variantInventory.filter(row=>row && typeof row==='object'):[];
    const matches = row => groups.every(([key, options]) => options.includes(row.attributes?.[key]) && (preferred[key] == null || row.attributes?.[key] === preferred[key]));
    const available = row => row.active !== false && (row.stock === null || row.stock > 0);
    const hasPhotos=row=>hasSelectionPhoto(row.attributes || {});
    const matching=rows.filter(row=>matches(row) && (keepUnavailable || available(row)));
    const row=matching.find(hasPhotos) || matching[0] || rows.find(row=>available(row) && hasPhotos(row)) || rows.find(available) || rows[0];
    return row ? {...row.attributes} : {};
  }
  const valid = values => groups.every(([key, options]) => options.includes(String(values[key] || '')));
  const variant = values => groups.map(([key]) => values[key]).join(' / ');
  const entries = Array.isArray(product.variantInventory) ? product.variantInventory : null;
  const available = () => isInStock(product);
  if (valid(preferred) && (keepUnavailable || (available(preferred) && (!entries || entries.some(row => row.variant === variant(preferred) && Number.isInteger(row.stock) && row.stock > 0))))) return { ...preferred };
  if (available({}) && entries) {
    const ordered=[...entries].sort((a,b)=>{const selection=row=>Object.fromEntries(groups.map(([key],index)=>[key,String(row.variant).split('/')[index]?.trim()]));const hasPhoto=row=>hasSelectionPhoto(selection(row));return Number(hasPhoto(b))-Number(hasPhoto(a));});
    for (const row of ordered) {
      if (!Number.isInteger(row.stock) || row.stock <= 0) continue;
      const parts = String(row.variant || '').split('/').map(value => value.trim());
      const values = Object.fromEntries(groups.map(([key], index) => [key, parts[index]]));
      if (parts.length === groups.length && valid(values)) return values;
    }
  }
  if(available({}) && !entries){
    for(const row of media){
      const selection=Object.fromEntries(groups.map(([key,options])=>[key,options.includes(row?.[key])?row[key]:options[0]]));
      if(hasSelectionPhoto(selection))return selection;
    }
  }
  const cover = productVariantMediaRows(product).find(row => window.TintinProductMedia.rowImages(row).some(src => productPhotoIdentity(src) === productPhotoIdentity(product.imageUrl || product.image)));
  return Object.fromEntries(groups.map(([key, options]) => [key, !entries && options.includes(cover?.[key]) ? cover[key] : options[0]]));
}

function productMediaForOption(product, key, value) {
  const normalized = text => String(text ?? '').trim().toLocaleLowerCase('es');
  const row = productVariantMediaRows(product).find(row => normalized(row[key]) === normalized(value) && window.TintinProductMedia.rowImages(row).length);
  return window.TintinProductMedia.rowImages(row)[0] || '';
}

// Las asociaciones de fotos admiten cualquier atributo, no sólo Color.
function productSelectionMediaRows(product, selected) {
  const keys = productVariantGroups(product).map(([key]) => key);
  const normalize = value => String(value ?? '').trim().toLocaleLowerCase('es');
  return productVariantMediaRows(product).filter(row => {
    const assigned = keys.filter(key => row?.[key] != null && String(row[key]).trim());
    return assigned.length && assigned.every(key => normalize(row[key]) === normalize(selected[key])) && window.TintinProductMedia.rowImages(row).length;
  }).sort((a, b) => keys.filter(key => b[key] != null).length - keys.filter(key => a[key] != null).length);
}

function productMediaUnavailable(product, row) {
  if (product?.variantCommerceVersion === 2) {
    const keys = productVariantGroups(product).map(([key]) => key).filter(key => row?.[key]);
    return !product.variantInventory?.some(entry => entry.active !== false && (entry.stock === null || entry.stock > 0) && keys.every(key => entry.attributes?.[key] === row[key]));
  }
  if (!isInStock(product)) return true;
  if (!Array.isArray(product?.variantInventory)) return false;
  const groups = productVariantGroups(product);
  const assigned = groups.map(([key], index) => [index, row?.[key]]).filter(([, value]) => value != null && String(value).trim());
  if (!assigned.length) return false;
  return !product.variantInventory.some(entry => {
    const parts = String(entry.variant || '').split('/').map(value => value.trim().toLocaleLowerCase('es'));
    return Number.isInteger(entry.stock) && entry.stock > 0 && assigned.every(([index, value]) => parts[index] === String(value).trim().toLocaleLowerCase('es'));
  });
}

function productGalleryMedia(product) {
  const media = window.TintinProductMedia;
  const groups = productVariantGroups(product);
  const key = media.colorKey(product);
  const order = groups.find(([name]) => name === key)?.[1] || [];
  const groupIndex = groups.findIndex(([name]) => name === key);
  const rows = [...media.mediaRows(product)].sort((a, b) =>
    Number(productOptionUnavailable(product, groupIndex, a[key])) - Number(productOptionUnavailable(product, groupIndex, b[key])) || order.indexOf(a[key]) - order.indexOf(b[key]));
  return { rows, images: media.uniqueImages([...rows.flatMap(media.rowImages), ...media.galleryImages(product)]) };
}

function productPresentationOptions(product, key, values) {
  const media = window.TintinProductMedia;
  if (!media.isColorKey(key)) return values;
  const images = productGalleryMedia(product).images.map(media.imageKey);
  const positions = new Map(values.map(value => {
    const matches = new Set(media.galleryImages(product, { [key]: value }).map(media.imageKey));
    const index = images.findIndex(image => matches.has(image));
    return [value, index < 0 ? Infinity : index];
  }));
  // Orden visual únicamente: no cambia variantes, asociaciones ni claves de stock.
  return [...values].sort((a, b) => positions.get(a) - positions.get(b));
}

function productCardColorOptions(product) {
  const group = productVariantGroups(product).find(([key]) => window.TintinProductMedia.isColorKey(key));
  if (group) return [group[0], productPresentationOptions(product, ...group)];
  const colors = [...new Set(String(product?.colorFinish || '').split(/[,/;·]/).map(value => value.split(':').at(-1).trim()).filter(value => window.TintinProductColors.preset(value)))];
  return colors.length ? ['Color', colors] : null;
}

function productPhotoIdentity(src) {
  const safe = sanitizeClassicImageUrl(src);
  if (!safe) return '';
  const url = new URL(safe, window.location.href);
  if (url.hostname === 'res.cloudinary.com') {
    const versioned = url.pathname.match(/^(.*\/image\/upload\/)?.*\/(v\d+\/.*)$/);
    if (versioned) return `${url.origin}/${url.pathname.split('/')[1]}/${versioned[2]}`;
  }
  return safe;
}

function _pdSyncVariantToImage(src) {
  const rows = productVariantMediaRows(_pdProduct).filter(item => [item.imageUrl, ...(Array.isArray(item.imageUrls) ? item.imageUrls : [])].some(image => productPhotoIdentity(image) === productPhotoIdentity(src)));
  const selected = _pdSelectedValues();
  const row = rows.find(item => Object.entries(selected).every(([key, value]) => item[key] == null || String(item[key]).trim() === value)) || rows[0];
  if (!row) return;
  document.querySelectorAll('#product-variants .tt-product-variants').forEach(group => {
    const value = String(row[group.dataset.variantKey] ?? '').trim();
    if (!value) return;
    group.querySelectorAll('.tt-variant-option').forEach(option => {
      const selected = String(option.dataset.variantValue || option.textContent).trim().toLocaleLowerCase('es') === value.toLocaleLowerCase('es');
      option.classList.toggle('active', selected);
      option.setAttribute('aria-pressed', String(selected));
    });
  });
}

function _pdGetSelectedVariant() {
  const variantsContainer = document.getElementById('product-variants');
  if (!variantsContainer || !_pdProduct?.variants || !Object.keys(_pdProduct.variants).length) return null;
  const parts = [];
  variantsContainer.querySelectorAll('.tt-variant-options').forEach(group => {
    const active = group.querySelector('.tt-variant-option.active');
    if (active) parts.push((active.dataset.variantValue || active.textContent).trim());
  });
  return parts.length ? parts.join(' / ') : null;
}

function _pdValidateVariants() {
  const variantsContainer = document.getElementById('product-variants');
  if (!variantsContainer || !_pdProduct?.variants || !Object.keys(_pdProduct.variants).length) return true;
  let valid = true;
  let firstMissing = null;
  variantsContainer.querySelectorAll('.tt-variant-options').forEach(group => {
    const active = group.querySelector('.tt-variant-option.active');
    if (active) return;
    valid = false;
    if (!firstMissing) firstMissing = group.querySelector('.tt-variant-option');
    if (group.nextElementSibling?.classList.contains('tt-variant-required-msg')) return;
    const message = document.createElement('span');
    message.className = 'tt-variant-required-msg';
    message.textContent = 'Por favor seleccioná una opción';
    group.classList.add('tt-variant-required');
    group.parentNode.insertBefore(message, group.nextSibling);
    window.setTimeout(() => {
      group.classList.remove('tt-variant-required');
      message.remove();
    }, 2500);
  });
  if (!valid) firstMissing?.focus();
  return valid;
}

function _showProductNotFound() {
  const loading = document.getElementById('product-loading');
  const notFound = document.getElementById('product-not-found');
  const loadError = document.getElementById('product-load-error');
  const grid = document.getElementById('product-grid');
  _pdProduct = null;
  window.clearTimeout(_pdLoadTimer);
  if (loading) loading.style.display = 'none';
  if (grid) grid.style.display = 'none';
  if (loadError) loadError.hidden = true;
  if (notFound) notFound.style.display = '';
  window.dispatchEvent(new CustomEvent('tintin:product-unavailable'));
  window.ttPageReady && window.ttPageReady();
}

function _showProductLoadError() {
  const loading = document.getElementById('product-loading');
  const notFound = document.getElementById('product-not-found');
  const loadError = document.getElementById('product-load-error');
  const grid = document.getElementById('product-grid');
  if (loading) loading.style.display = 'none';
  if (notFound) notFound.style.display = 'none';
  if (grid) grid.style.display = 'none';
  if (loadError) loadError.hidden = false;
  const retry = document.getElementById('btn-product-retry');
  if (retry && !retry.dataset.ttBound) {
    retry.dataset.ttBound = '1';
    retry.addEventListener('click', () => window.location.reload());
  }
  window.ttPageReady && window.ttPageReady();
}

// JSON-LD structured data (Schema.org Product) for search engines. Rebuilt on
// every render — not just the first one — since Firestore can push a fresh
// price/stock snapshot at any time and the markup must never advertise a
// stale price or an out-of-stock item as available (or vice versa).
function _injectProductJsonLd(product, mainImgUrl, extraImages, stock) {
  let tag = document.getElementById('tt-product-jsonld');
  if (!tag) {
    tag = document.createElement('script');
    tag.type = 'application/ld+json';
    tag.id = 'tt-product-jsonld';
    document.head.appendChild(tag);
  }
  const images = mainImgUrl ? [mainImgUrl, ...extraImages] : extraImages;
  const description = (product.desc || product.description)
    ? String(product.desc || product.description).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    : undefined;
  const data = window.TintinCatalogPolicy?.productStructuredData?.(product, {images});
  if (!data) return;
  document.getElementById('tt-product-jsonld-server')?.remove();
  tag.textContent = JSON.stringify(data);
}

// Canonical/OG/Twitter tags usan la URL pública limpia /product?id= y
// the sitewide cover image — without this, every product self-canonicalizes
// to the same bare URL and shares with the same generic preview, so Google
// treats every product as a duplicate and WhatsApp/social previews never
// show the actual item. Rebuilt on every render for the same live-price/
// stock reason as the JSON-LD above.
function _updateProductMeta(product, mainImgUrl) {
  const setMeta = (id, attr, value) => {
    const el = document.getElementById(id);
    if (el && value) el.setAttribute(attr, value);
  };
  const title = `${product.name} | TINTIN Accesorios & Relojes`;
  const description = (product.desc || product.description)
    ? String(product.desc || product.description).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
    : `${product.name} — Tintin Accesorios & Relojes, tu boutique femenina en Paraguay.`;
  const productUrl = new URL('/product', window.location.origin);
  productUrl.search = '';
  productUrl.searchParams.set('id', String(product.id));
  const url = productUrl.href;
  const image = mainImgUrl || 'https://tintinaccs.com/assets/og-cover.jpg';

  document.title = title;
  setMeta('meta-description', 'content', description);
  setMeta('meta-og-title', 'content', title);
  setMeta('meta-og-description', 'content', description);
  setMeta('meta-og-image', 'content', image);
  setMeta('meta-og-url', 'content', url);
  setMeta('meta-twitter-title', 'content', title);
  setMeta('meta-twitter-description', 'content', description);
  setMeta('meta-twitter-image', 'content', image);
  setMeta('link-canonical', 'href', url);
}

function productSpecDisplayValue(label, value) {
  const text = sanitizePlainText(value, 500).trim();
  // Acabados cargados en minúscula ("dorado") se presentan capitalizados.
  if (label === 'Color / acabado' && text && text === text.toLowerCase()) {
    const readable = text.replace(/[-_]+/g, ' ');
    return readable.charAt(0).toUpperCase() + readable.slice(1);
  }
  if (label !== 'Material' || !text) return text;
  const materialKey = text.toLowerCase().replace(/\s+/g, '-').replace(/_/g, '-');
  const knownMaterials = {
    'acero-inoxidable': 'Acero inoxidable',
    'acero-quirurgico': 'Acero quirúrgico',
    'plata-925': 'Plata 925',
    'enchapado-en-oro': 'Enchapado en oro',
  };
  if (knownMaterials[materialKey]) return knownMaterials[materialKey];
  if (/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(text)) {
    const readable = text.replace(/[-_]+/g, ' ').toLowerCase();
    return readable.charAt(0).toUpperCase() + readable.slice(1);
  }
  return text;
}

async function _copyProductLink(url) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    return;
  }
  const input = document.createElement('textarea');
  input.value = url;
  input.setAttribute('readonly', '');
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  input.select();
  try {
    if (!document.execCommand('copy')) throw new Error('clipboard_unavailable');
  } finally { input.remove(); }
}

function _pdSelectedValues() {
  return Object.fromEntries([...document.querySelectorAll('#product-variants .tt-product-variants')].flatMap(group => {
    const option = group.querySelector('.tt-variant-option.active');
    return option ? [[group.dataset.variantKey, (option.dataset.variantValue || option.textContent).trim()]] : [];
  }));
}

function _pdUpdateSelectionLabels() {
  document.querySelectorAll('#product-variants .tt-product-variants').forEach(group => {
    const option = group.querySelector('.tt-variant-option.active');
    const label = group.querySelector('.tt-variant-current');
    const value = option?.dataset.variantValue || '';
    if (label && label.textContent !== value) label.textContent = value;
  });
}

function _renderProductGallery(product, selected = {}, resetIndex = false) {
  const mainImgUrl = sanitizeClassicImageUrl(product.imageUrl || product.image || getProductImage(product.id) || '', 900);
  const media = window.TintinProductMedia;
  const galleryProduct = { ...product, imageUrl: mainImgUrl };
  const { rows, images } = productGalleryMedia(galleryProduct);
  // Todas las fotos permanecen visibles; las asociaciones agrupan las de
  // cada color. Seleccionar un círculo cambia la foto, no recorta la galería.
  const allImages = media.uniqueImages(images.map(url => sanitizeClassicImageUrl(url, 900)).filter(Boolean));
  const previousImage = _pdGalleryImages[_pdGalleryIndex];
  _pdGalleryImages = allImages;
  if (!resetIndex) _pdGalleryIndex = allImages.findIndex(url => productPhotoIdentity(url) === productPhotoIdentity(previousImage));
  if (resetIndex || _pdGalleryIndex < 0) {
    const assigned = productSelectionMediaRows(product, selected);
    const assignedPhotos = new Set(rows.flatMap(media.rowImages).map(productPhotoIdentity));
    const general = [mainImgUrl, ...(Array.isArray(product.imagesExtra) ? product.imagesExtra : [])].find(url => url && !assignedPhotos.has(productPhotoIdentity(url)));
    const target = assigned.flatMap(media.rowImages)[0] || general || (!Object.keys(selected).length ? mainImgUrl || allImages[0] : '');
    _pdGalleryIndex = target ? allImages.findIndex(url => media.imageKey(url) === media.imageKey(sanitizeClassicImageUrl(target, 900))) : -1;
  }
  if (_pdGalleryIndex >= allImages.length) _pdGalleryIndex = 0;

  const galleryMain = document.getElementById('gallery-main');
  if (galleryMain) {
    const selectedImage = allImages[_pdGalleryIndex] || '';
    galleryMain.style.display = '';
    galleryMain.style.removeProperty('align-items');
    galleryMain.style.removeProperty('justify-content');
    galleryMain.disabled = !selectedImage;
    if (selectedImage) {
      const serverImage = galleryMain.querySelector('img');
      const serverImageMatches = serverImage && (
        serverImage.getAttribute('src') === selectedImage || serverImage.currentSrc === selectedImage
      );
      if (serverImageMatches) {
        serverImage.alt = product.name || '';
        serverImage.loading = 'eager';
        serverImage.fetchPriority = 'high';
        serverImage.decoding = 'async';
      } else {
        galleryMain.innerHTML = `<img src="${escapeAttribute(selectedImage)}" alt="${escapeAttribute(product.name)}" srcset="${escapeAttribute(withCloudinaryWidth(selectedImage, 480))} 480w, ${escapeAttribute(withCloudinaryWidth(selectedImage, 900))} 900w, ${escapeAttribute(withCloudinaryWidth(selectedImage, 1440))} 1440w" sizes="(max-width:767px) calc(100vw - 32px), (max-width:1024px) 45vw, 560px" loading="eager" fetchpriority="high" decoding="async" style="width:100%;height:100%;object-fit:contain;background:transparent;display:block;">`;
      }
    } else {
      galleryMain.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="#F8AACA" stroke-width="1.5"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`;
      galleryMain.style.display = 'flex';
      galleryMain.style.alignItems = 'center';
      galleryMain.style.justifyContent = 'center';
    }
  }

  // La miniatura conserva su lugar incluso si un color tiene una sola foto.
  const thumbsEl = document.getElementById('gallery-thumbs');
  if (thumbsEl) {
    thumbsEl.style.display = allImages.length ? '' : 'none';
    thumbsEl.innerHTML = allImages.length ? allImages.map((url, i) => `
      <button type="button" class="tt-gallery-thumb${i === _pdGalleryIndex ? ' active' : ''}" data-src="${escapeAttribute(url)}" data-gallery-index="${i}" aria-label="Ver imagen ${i + 1}" aria-pressed="${i === _pdGalleryIndex}">
        <img src="${escapeAttribute(withCloudinaryWidth(url, 200))}" alt="" class="tt-gallery-thumb-img" loading="lazy" decoding="async" fetchpriority="low" style="object-fit:contain;background:transparent;width:100%;height:100%;">
        ${rows.filter(row => media.rowImages(row).some(image => productPhotoIdentity(image) === productPhotoIdentity(url))).every(row => productMediaUnavailable(product, row)) && rows.some(row => media.rowImages(row).some(image => productPhotoIdentity(image) === productPhotoIdentity(url))) ? '<span class="tt-stock-label" aria-hidden="true">Agotado</span>' : ''}
      </button>
    `).join('') : '';
    if (!thumbsEl.dataset.ttBound) {
      thumbsEl.dataset.ttBound = '1';
      thumbsEl.addEventListener('click', event => {
        const thumb = event.target.closest('.tt-gallery-thumb');
        if (!thumb) return;
        const image = thumb.dataset.src;
        const colorKey = window.TintinProductMedia.colorKey(_pdProduct);
        const colorValues = productVariantGroups(_pdProduct).find(([key]) => key === colorKey)?.[1] || [];
        const matchingColors = colorValues.filter(value => window.TintinProductMedia.galleryImages(_pdProduct, { [colorKey]: value }).some(url => window.TintinProductMedia.imageKey(url) === window.TintinProductMedia.imageKey(image)));
        if (matchingColors.length === 1) {
          const group = [...document.querySelectorAll('#product-variants .tt-product-variants')].find(group => group.dataset.variantKey === colorKey);
          const option = [...(group?.querySelectorAll('.tt-variant-option') || [])].find(option => String(option.dataset.variantValue).trim().toLocaleLowerCase('es') === String(matchingColors[0]).trim().toLocaleLowerCase('es'));
          if (option && !option.classList.contains('active')) selectVariant(option);
        }
        _pdGalleryIndex = Math.max(0, _pdGalleryImages.findIndex(url => window.TintinProductMedia.imageKey(url) === window.TintinProductMedia.imageKey(image)));
        const currentThumb = thumbsEl.querySelector(`[data-gallery-index="${_pdGalleryIndex}"]`);
        if (currentThumb) {
          _galleryThumbClick(currentThumb);
          currentThumb.focus({ preventScroll: true });
        }
      });
    }
  }

  _injectProductJsonLd(product, mainImgUrl, allImages.filter(url => window.TintinProductMedia.imageKey(url) !== window.TintinProductMedia.imageKey(mainImgUrl)), product.stock);
  _updateProductMeta(product, mainImgUrl);

}

function _renderProductDetail(product) {
  const catalogPolicy = window.TintinCatalogPolicy;
  const isVisible = catalogPolicy?.isCatalogVisible
    ? catalogPolicy.isCatalogVisible(product)
    : !(catalogPolicy?.isPurchasable && !catalogPolicy.isPurchasable(product));
  if (!isVisible) {
    _showProductNotFound();
    return;
  }
  const signature = JSON.stringify(product);
  if (_pdProduct && _pdRenderedSignature === signature && document.getElementById('product-grid')?.style.display !== 'none') return;
  const isSameProduct = _pdProduct && String(_pdProduct.id) === String(product.id);
  const colorKey = window.TintinProductMedia.colorKey(product);
  const requestedColor = new URLSearchParams(window.location.search).get('color');
  const initialSelection = productPreferredSelection(product, isSameProduct ? _pdSelectedValues() : requestedColor && colorKey ? { [colorKey]: requestedColor } : {}, Boolean(isSameProduct));
  _pdProduct = product;
  if (!isSameProduct) _pdQty = 1; // fresh quantity only when it's actually a different product

  const loading = document.getElementById('product-loading');
  const notFound = document.getElementById('product-not-found');
  const loadError = document.getElementById('product-load-error');
  const grid = document.getElementById('product-grid');
  if(grid)grid.dataset.productTemplate=_pdProduct?.productTemplate==='gallery'?'gallery':'default';
  if (loading) loading.style.display = 'none';
  window.ttPageReady && window.ttPageReady();
  if (notFound) notFound.style.display = 'none';
  if (loadError) loadError.hidden = true;
  if (grid) grid.style.display = '';
  document.body?.removeAttribute('data-tt-product-server-preview');
  grid?.removeAttribute('data-tt-server-preview');

  const bc = document.getElementById('breadcrumb-product');
  if (bc) bc.textContent = product.name;

  // Basic info
  const nameEl = document.getElementById('product-name');
  const priceEl = document.getElementById('product-price');
  const catEl = document.getElementById('product-cat');
  const descEl = document.getElementById('product-desc');
  const badgeEl = document.getElementById('product-badge-label');
  const statusEl = document.getElementById('product-status');

  if (nameEl) nameEl.textContent = product.name;
  if (priceEl) priceEl.innerHTML = priceMarkup(product.variantCommerceVersion === 2 ? selectedProductMoney(product) : product);
  if (catEl) catEl.textContent = (product.category || product.cat || '').replace(/^./, letter => letter.toLocaleUpperCase('es'));
  // Conditional rendering: an empty/missing description has no place in the DOM at all
  if (descEl) {
    const hasDesc = String(product.desc || product.description || '').trim();
    if (hasDesc) {
      // Las descripciones importadas se muestran como texto plano. Nunca se
      // ejecuta HTML almacenado en Firestore o proveniente de un CSV.
      descEl.textContent = sanitizePlainText(hasDesc, 4000);
      descEl.style.display = '';
    } else {
      descEl.textContent = '';
      descEl.style.display = 'none';
    }
  }
  const specsEl = document.getElementById('product-specifications');
  if (specsEl) {
    const specs = [
      ['Material', product.material],
      ['Medidas', product.measurements],
      ['Color / acabado', product.colorFinish],
      ['Cuidados', product.care],
      ['Resistencia al agua', product.waterResistance],
      ['Garantía', product.warranty],
      ['Talle / ajuste', product.sizeFit],
      ['Contenido del paquete', product.packageContents],
    ].filter(([label, value]) => productSpecDisplayValue(label, value));
    specsEl.hidden = specs.length === 0;
    specsEl.innerHTML = specs.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(productSpecDisplayValue(label, value))}</dd></div>`).join('');
    const specsTrigger = document.getElementById('specs-trigger');
    if (specsTrigger) specsTrigger.hidden = specs.length === 0;
  }
  if (badgeEl) {
    if (product.badge) { badgeEl.textContent = product.badge; badgeEl.style.display = 'inline-block'; }
    else badgeEl.style.display = 'none';
  }

  // Stock status
  const stock = (product.stock !== null && product.stock !== undefined) ? Number(product.stock) : null;
  if (statusEl) {
    if (!isInStock(product)) {
      statusEl.textContent = 'Sin stock';
      statusEl.style.background = '#fce4ec';
      statusEl.style.color = '#b84c72';
      statusEl.style.setProperty('--dot-color', '#b84c72');
    } else {
      statusEl.textContent = /bajo pedido/i.test(product.description || product.desc || '') ? 'Bajo pedido · sujeto a confirmación de stock' : 'Disponible';
      statusEl.style.background = '';
      statusEl.style.color = '';
      statusEl.style.removeProperty('--dot-color');
    }
  }

  _renderProductGallery(product, initialSelection, !isSameProduct);

  // Variants
  const variantsContainer = document.getElementById('product-variants');
  if (variantsContainer) {
    const selectedVariants = new Map(Object.entries(initialSelection));
    const variantGroups = productVariantGroups(product);
    if (variantGroups.length) {
      variantsContainer.innerHTML = variantGroups.map(([key, values], groupIndex) => `
        <div class="tt-product-variants${window.TintinProductMedia.isColorKey(key) ? ' tt-variant-color-group' : ''}" data-variant-key="${escapeAttribute(key)}" role="group" aria-label="${escapeAttribute(key)}">
          <div class="tt-variant-heading"><div class="tt-variant-label">${escapeHtml(window.TintinProductMedia.isColorKey(key) ? 'Color' : key.charAt(0).toUpperCase() + key.slice(1))}</div><span class="tt-variant-current" aria-live="polite" aria-atomic="true"></span></div>
          <div class="tt-variant-options">
            ${Array.isArray(values) ? productPresentationOptions(product, key, values).map(v => `
              <button type="button" data-variant-value="${escapeAttribute(v)}" class="tt-variant-option${window.TintinProductMedia.isColorKey(key) ? ' tt-color-option' : ''}${selectedVariants.get(key) === String(v) ? ' active' : ''}${productOptionUnavailable(product, groupIndex, String(v)) ? ' tt-stock-unavailable' : ''}" aria-pressed="${selectedVariants.get(key) === String(v)}" aria-label="${escapeAttribute(v)}${productOptionUnavailable(product, groupIndex, String(v)) ? ' — Agotado, podés verlo' : ''}">${window.TintinProductMedia.isColorKey(key) ? `<span class="tt-color-swatch" aria-hidden="true" style="background:${productColorSwatch(v, product)}"></span>` : ''}<span class="tt-variant-name">${escapeHtml(v)}</span></button>
            `).join('') : ''}
          </div>
        </div>
      `).join('');
    } else {
      variantsContainer.innerHTML = '';
    }
    if (!variantsContainer.dataset.ttBound) {
      variantsContainer.dataset.ttBound = '1';
      variantsContainer.addEventListener('click', event => {
        const option = event.target.closest('.tt-variant-option');
        if (option) selectVariant(option);
      });
    }
  }

  _pdUpdateSelectionLabels();

  // Quantity selector — _pdQty/_pdMaxQty are shared across re-renders (see
  // definition above _showProductNotFound) so the +/- buttons stay correct
  // even after a live stock/price update re-renders this same product.
  _pdMaxQty = stock !== null ? Math.max(stock, 0) : 99;
  if (_pdQty > _pdMaxQty) _pdQty = Math.max(1, _pdMaxQty);
  const qtyMinus = document.getElementById('btn-qty-minus');
  const qtyPlus = document.getElementById('btn-qty-plus');
  const qtyStock = document.getElementById('qty-stock');

  if (qtyStock) {
    if (stock !== null && stock <= 10 && stock > 0) qtyStock.textContent = `Solo ${stock} disponibles`;
    else if (stock !== null && stock <= 0) qtyStock.textContent = 'Sin stock';
    else qtyStock.textContent = '';
  }
  _pdUpdateQtyUI();

  // Bind exactly once: these buttons are static/persistent in the page HTML,
  // so re-running this render on every Firestore snapshot must never attach
  // a second listener on top of the first.
  if (qtyMinus && !qtyMinus.dataset.ttBound) {
    qtyMinus.dataset.ttBound = '1';
    qtyMinus.addEventListener('click', () => { if (_pdQty > 1) { _pdQty--; _pdUpdateQtyUI(); } });
  }
  if (qtyPlus && !qtyPlus.dataset.ttBound) {
    qtyPlus.dataset.ttBound = '1';
    qtyPlus.addEventListener('click', () => { if (_pdQty < _pdMaxQty) { _pdQty++; _pdUpdateQtyUI(); } });
  }

  // Trust badges
  const trustEl = document.getElementById('product-trust-badges');
  if (trustEl) {
    const cat = (product.category || product.cat || '').toLowerCase();
    const isWatch = cat.includes('reloj') || cat.includes('watch');
    // El envío a todo el país ya lo dice "Beneficios rápidos" más abajo en
    // esta misma página, y la atención por WhatsApp ya tiene su propio botón
    // funcional en las acciones de arriba — repetirlos acá como texto suelto,
    // sin acción, solo saturaba la pantalla sin sumar nada nuevo. Se dejan
    // solo los dos datos que no aparecen en ningún otro lado de la página.
    const iconCheck = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12l3 3 5-6"/></svg>';
    const iconWatch = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2"/><path d="M9 3h6l1 4H8l1-4z"/><path d="M9 21h6l1-4H8l1 4z"/></svg>';
    const iconGift = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12c-3-3-3-7 0-7s3 4 0 7z"/><path d="M12 12c3-3 3-7 0-7s-3 4 0 7z"/><path d="M12 12v9"/><path d="M8 21h8"/></svg>';
    const badges = [
      { icon: iconCheck, text: 'Productos originales garantizados' },
      ...(!isWatch ? [{ icon: iconGift, text: 'Empaque especial de regalo' }] : []),
    ];
    trustEl.innerHTML = badges.map(b => `
      <div class="tt-trust-badge-item">
        <span class="tt-trust-badge-icon">${b.icon}</span>
        <span class="tt-trust-badge-text">${b.text}</span>
      </div>
    `).join('') + (isWatch ? `<details class="tt-wrist-guide"><summary class="tt-trust-badge-item"><span class="tt-trust-badge-icon" aria-hidden="true">${iconWatch}</span><span class="tt-trust-badge-text">¿Cómo medir tu muñeca?</span></summary><ol><li>Rodeá tu muñeca con una cinta métrica flexible.</li><li>Si no tenés cinta, usá un cordón, hilo o cable flexible, incluso el de un cargador.</li><li>Marcá el punto donde se encuentran ambos extremos.</li><li>Extendé el objeto sobre una regla.</li><li>Medí la longitud en centímetros.</li><li>Indicá esa medida al comprar cuando corresponda.</li></ol></details>` : '');
  }

  // WA button
  const btnWA = document.getElementById('btn-product-wa');
  if (btnWA && !btnWA.dataset.ttBound) {
    btnWA.dataset.ttBound = '1';
    btnWA.addEventListener('click', () => directWAProduct(_pdProduct, _pdGetSelectedVariant()));
  }

  // Share buttons
  const shareEl = document.getElementById('product-share');
  if (shareEl) {
    const shareUrl = window.location.href;
    const shareText = `¡Mirá este accesorio de TINTIN! ${product.name} — ${formatPrice(selectedProductMoney(product).price)}`;
    const waHref = `https://wa.me/?text=${encodeURIComponent(shareText + ' ' + shareUrl)}`;
    let html = `<span class="tt-share-label">Compartir</span>`;
    if (navigator.share) {
      html += `<button type="button" class="tt-share-btn" data-share-action="native" aria-label="Compartir">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
        <span class="tt-share-btn-label">Compartir</span>
      </button>`;
    }
    html += `<a href="${waHref}" target="_blank" rel="noopener" class="tt-share-btn tt-share-btn-wa" aria-label="WhatsApp">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/><path d="M12 0C5.373 0 0 5.373 0 12c0 2.096.543 4.09 1.5 5.828L0 24l6.343-1.475A11.94 11.94 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 22c-1.868 0-3.636-.498-5.17-1.37l-.371-.21-3.768.877.895-3.669-.231-.389C2.51 15.583 2 13.84 2 12 2 6.477 6.477 2 12 2s10 4.477 10 10-4.477 10-10 10z"/></svg>
      <span class="tt-share-btn-label">WhatsApp</span>
    </a>`;
    html += `<button type="button" class="tt-share-btn" data-share-action="copy" aria-label="Copiar enlace">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg>
      <span class="tt-share-btn-label">Copiar enlace</span>
    </button>`;
    shareEl.innerHTML = html;
    if (!shareEl.dataset.ttBound) {
      shareEl.dataset.ttBound = '1';
      shareEl.addEventListener('click', async event => {
        const button = event.target.closest('[data-share-action]');
        if (!button || !_pdProduct) return;
        const currentUrl = window.location.href;
        const currentText = `¡Mirá este accesorio de TINTIN! ${_pdProduct.name} — ${formatPrice(selectedProductMoney(_pdProduct,_pdGetSelectedVariant()).price)}`;
        if (button.dataset.shareAction === 'native' && navigator.share) {
          await navigator.share({ title: _pdProduct.name, text: currentText, url: currentUrl }).catch(() => {});
          return;
        }
        if (button.dataset.shareAction === 'copy') {
          const original = button.innerHTML;
          try {
            await _copyProductLink(currentUrl);
            button.textContent = '✓ ¡Copiado!';
            window.setTimeout(() => { if (button.isConnected) button.innerHTML = original; }, 2000);
          } catch {
            button.textContent = 'No se pudo copiar';
            window.setTimeout(() => { if (button.isConnected) button.innerHTML = original; }, 2000);
          }
        }
      });
    }
  }

  const galleryMain = document.getElementById('gallery-main');
  // Gallery: click to open lightbox. Bound once; reads the current image
  // list fresh from _pdProduct at click time instead of a closure snapshot,
  // so it never goes stale across re-renders.
  if (galleryMain && !galleryMain.dataset.ttBound) {
    galleryMain.dataset.ttBound = '1';
    galleryMain.addEventListener('click', () => {
      const p = _pdProduct;
      if (!p) return;
      const images = _pdGalleryImages
        .map(url => sanitizeClassicImageUrl(url, 1600))
        .filter(Boolean);
      if (images.length > 0) _openLightbox(images, Math.min(_pdGalleryIndex, images.length - 1));
    });
  }

  // Add to cart. Stock-driven enable/disable state is safe to re-run on every
  // render; the click listener itself is bound exactly once and reads
  // _pdProduct/_pdQty fresh at click time, so it always acts on the latest
  // price/stock even though it was attached during an earlier render.
  const btnAdd = document.getElementById('btn-product-add-cart');
  if (btnAdd) {
    if (stock !== null && stock <= 0) {
      btnAdd.disabled = true;
      btnAdd.textContent = 'Sin stock';
      btnAdd.style.opacity = '0.5';
    } else {
      btnAdd.disabled = false;
      btnAdd.textContent = 'Agregar al carrito';
      btnAdd.style.opacity = '';
    }
    if (!btnAdd.dataset.ttBound) {
      btnAdd.dataset.ttBound = '1';
      btnAdd.addEventListener('click', async () => {
        if (btnAdd.dataset.busy || !_pdValidateVariants()) return;
        btnAdd.dataset.busy = '1';
        btnAdd.disabled = true;
        try {
          const variantStr = _pdGetSelectedVariant();
          await _addToCartWithQty(_pdProduct, _pdQty, variantStr);
        } catch (error) {
          _showProductCartError(error);
        } finally {
          delete btnAdd.dataset.busy;
          _pdUpdateQtyUI();
        }
      });
    }
  }

  // Buy now
  const btnBuyNow = document.getElementById('btn-product-buy-now');
  if (btnBuyNow) {
    if (stock !== null && stock <= 0) {
      btnBuyNow.disabled = true;
      btnBuyNow.style.opacity = '0.5';
    } else {
      btnBuyNow.disabled = false;
      btnBuyNow.style.opacity = '';
    }
    if (!btnBuyNow.dataset.ttBound) {
      btnBuyNow.dataset.ttBound = '1';
      btnBuyNow.addEventListener('click', async () => {
        if (btnBuyNow.dataset.busy || !_pdValidateVariants()) return;
        btnBuyNow.dataset.busy = '1';
        btnBuyNow.disabled = true;
        try {
          const variantStr = _pdGetSelectedVariant();
          const result = await _addToCartWithQty(_pdProduct, _pdQty, variantStr);
          if (result?.item) window.location.assign('/checkout');
        } catch (error) {
          _showProductCartError(error);
        } finally {
          delete btnBuyNow.dataset.busy;
          _pdUpdateQtyUI();
        }
      });
    }
  }
  _pdUpdateQtyUI();
  _pdRenderedSignature = signature;
  window.dispatchEvent(new CustomEvent('tintin:product-rendered', { detail: { product } }));
}

function _galleryThumbClick(thumb) {
  const thumbsEl = document.getElementById('gallery-thumbs');
  const galleryMain = document.getElementById('gallery-main');
  if (thumbsEl) thumbsEl.querySelectorAll('.tt-gallery-thumb').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-pressed', 'false'); });
  thumb.classList.add('active');
  thumb.setAttribute('aria-pressed', 'true');
  const src = sanitizeClassicImageUrl(thumb.dataset.src);
  _pdGalleryIndex = Number(thumb.dataset.galleryIndex) || 0;
  _pdSyncVariantToImage(src);
  _pdUpdateSelectionLabels();
  _pdUpdateQtyUI();
  if (galleryMain && src) {
    const img = galleryMain.querySelector('img');
    if (img) {
      img.src = src;
      img.srcset = `${withCloudinaryWidth(src, 480)} 480w, ${withCloudinaryWidth(src, 900)} 900w, ${withCloudinaryWidth(src, 1440)} 1440w`;
    }
    else {
      const created = document.createElement('img');
      created.src = src;
      created.alt = '';
      created.style.cssText = 'width:100%;height:100%;object-fit:contain;background:transparent;display:block;';
      galleryMain.replaceChildren(created);
    }
  }
  // Precarga acotada: la siguiente fotografía, sin bajar toda la galería.
  const nextUrl = _pdGalleryImages[(Number(thumb.dataset.galleryIndex) + 1) % _pdGalleryImages.length];
  if (nextUrl && nextUrl !== src) { const next = new Image(); next.decoding = 'async'; next.src = nextUrl; }
  _pdUpdateQtyUI();
}
window._galleryThumbClick = _galleryThumbClick;

async function _addToCartWithQty(product, qty, variantStr) {
  const cartSync = await import('./js/components/cart/sincronizacion-carrito.js?v=tintin-20261117-activity-2');
  return cartSync.addToCart({
    id: product.id,
    name: product.name,
    price: product.variantCommerceVersion === 2 ? window.TintinCatalogPolicy.priceFor(product, variantStr).price : product.price,
    qty,
    stock: product.stock,
    cat: product.category || product.cat || '',
    imageUrl: cartSync.productVariantImage(product, variantStr, getProductImage(product.id)),
    ...(variantStr ? { variant: variantStr } : {}),
  });
}
window._addToCartWithQty = _addToCartWithQty;

// La ficha abierta ya se repintó con el documento nuevo (precio, stock, fotos).
// Sólo la ficha de ese producto recibe la señal; otras páginas no escuchan.
window.addEventListener('tintin:product-live-updated', event => {
  if (!document.getElementById('product-detail') || !_pdProduct) return;
  if (String(event.detail?.id) !== String(_pdProduct.id)) return;
  _showProductFeedback('Esta ficha se actualizó con los últimos cambios de precio, stock o fotos.', 'info');
});

// En dos columnas la galería acompaña el scroll (sticky en CSS). Si es más alta
// que la pantalla, su tope pasa a ser negativo: primero se desplaza hasta mostrar
// su borde inferior (miniaturas y colores) y recién ahí queda fija.
(function _initProductGallerySticky() {
  const gallery = document.querySelector('#product-detail .tt-product-gallery');
  if (!gallery) return;
  const gap = 16;
  let frame = 0;
  const update = () => {
    frame = 0;
    const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 72;
    const preferred = header + gap;
    const fit = window.innerHeight - gallery.offsetHeight - gap;
    gallery.style.setProperty('--tt-product-gallery-sticky-top', `${Math.round(Math.min(preferred, fit))}px`);
  };
  const request = () => { if (!frame) frame = requestAnimationFrame(update); };
  window.addEventListener('resize', request);
  if (typeof ResizeObserver === 'function') new ResizeObserver(request).observe(gallery);
  request();
})();

// Si el módulo del carrito no carga (red caída, SDK bloqueado), el cliente debe
// ver el fallo en lugar de un botón que vuelve a su estado sin explicación.
function _showProductCartError(error) {
  console.error('[product] No se pudo agregar al carrito:', error);
  _showProductFeedback('No pudimos agregar el producto al carrito. Revisá tu conexión e intentá de nuevo.', 'warning');
}

function _showProductFeedback(message, state) {
  let node = document.getElementById('tt-cart-feedback');
  if (!node) {
    node = document.createElement('div');
    node.id = 'tt-cart-feedback';
    node.className = 'tt-cart-feedback';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.setAttribute('aria-atomic', 'true');
    document.body.appendChild(node);
  }
  node.textContent = message;
  node.dataset.state = state;
  node.classList.add('is-visible');
  window.clearTimeout(node._hideTimer);
  node._hideTimer = window.setTimeout(() => node.classList.remove('is-visible'), 4200);
}

function _showProductToast(productName) {
  if (window.TintinCartSyncV2?.showFeedback) return window.TintinCartSyncV2.showFeedback(`✓ ${productName} agregado al carrito`, 'success');
  const toast = document.getElementById('tt-added-toast');
  const toastText = document.getElementById('tt-added-toast-text');
  if (!toast) return;
  const continueButton = document.getElementById('tt-added-toast-continue');
  if (continueButton && !continueButton.dataset.ttBound) {
    continueButton.dataset.ttBound = '1';
    continueButton.addEventListener('click', () => {
      toast.style.display = 'none';
      window.clearTimeout(toast._hideTimer);
    });
  }
  if (toastText) toastText.textContent = `${productName} agregado al carrito`;
  toast.style.display = '';
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => { toast.style.display = 'none'; }, 5000);
}
window._showProductToast = _showProductToast;

function selectVariant(btn) {
  const group = btn.closest('.tt-variant-options');
  if (!group) return;
  group.querySelectorAll('.tt-variant-option').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
  btn.classList.add('active');
  btn.setAttribute('aria-pressed', 'true');
  _renderProductGallery(_pdProduct, _pdSelectedValues(), true);
  _pdUpdateSelectionLabels();
  _pdUpdateQtyUI();
  group.classList.remove('tt-variant-required');
  if (group.nextElementSibling?.classList.contains('tt-variant-required-msg')) {
    group.nextElementSibling.remove();
  }
}

/* ──────────────────────────────────────
   LIGHTBOX
────────────────────────────────────── */
let _lbImages = [], _lbCur = 0, _lbReturnFocus = null;

function _openLightbox(images, startIdx) {
  _lbImages = images.filter(Boolean);
  if (!_lbImages.length) return;
  _lbCur = startIdx || 0;
  _lbReturnFocus = document.activeElement;

  let lb = document.getElementById('tt-lightbox');
  if (!lb) {
    lb = document.createElement('div');
    lb.id = 'tt-lightbox';
    lb.className = 'tt-lightbox';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.setAttribute('aria-label', 'Imagen ampliada');
    lb.innerHTML = `
      <div class="tt-lightbox-zoom" aria-label="Controles de zoom"><button type="button" id="lb-zoom-out" aria-label="Alejar">−</button><button type="button" id="lb-reset" aria-label="Restablecer imagen completa">100%</button><button type="button" id="lb-zoom-in" aria-label="Acercar">+</button></div>
      <button type="button" class="tt-lightbox-close" id="lb-close" aria-label="Cerrar">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <button type="button" class="tt-lightbox-nav tt-lightbox-prev" id="lb-prev" aria-label="Anterior">‹</button>
      <div class="tt-lightbox-stage"><img class="tt-lightbox-img" id="lb-img" src="" alt="Vista de producto" draggable="false"></div>
      <button type="button" class="tt-lightbox-nav tt-lightbox-next" id="lb-next" aria-label="Siguiente">›</button>
      <div class="tt-lightbox-counter" id="lb-counter"></div><p class="tt-lightbox-help">Arrastrá para explorar · 100% para volver</p>
    `;
    document.body.appendChild(lb);

    document.getElementById('lb-close').addEventListener('click', _closeLightbox);
    lb.addEventListener('click', (e) => { if (e.target === lb) _closeLightbox(); });
    document.getElementById('lb-prev').addEventListener('click', (e) => { e.stopPropagation(); _lbNav(-1); });
    document.getElementById('lb-next').addEventListener('click', (e) => { e.stopPropagation(); _lbNav(1); });
    document.getElementById('lb-zoom-in').addEventListener('click', () => _lbZoom(.25));
    document.getElementById('lb-zoom-out').addEventListener('click', () => _lbZoom(-.25));
    document.getElementById('lb-reset').addEventListener('click', () => _lbZoom(1 - _lbScale));
    const stage = lb.querySelector('.tt-lightbox-stage');
    stage.addEventListener('dblclick', () => _lbZoom(_lbScale > 1 ? 1 - _lbScale : 1));
    stage.addEventListener('wheel', event => { event.preventDefault(); _lbZoom(event.deltaY < 0 ? .15 : -.15); }, { passive: false });
    window.addEventListener('resize', () => { if (lb.classList.contains('open')) _lbApplyTransform(); });


    document.addEventListener('keydown', (e) => {
      if (!lb.classList.contains('open')) return;
      if (e.key === 'Escape') _closeLightbox();
      if (e.key === 'ArrowLeft') _lbNav(-1);
      if (e.key === 'ArrowRight') _lbNav(1);
      if (e.key === 'Tab') {
        const focusable = [...lb.querySelectorAll('button')].filter(node => !node.disabled);
        if (focusable.length) { e.preventDefault(); focusable[(focusable.indexOf(document.activeElement) + (e.shiftKey ? focusable.length - 1 : 1)) % focusable.length].focus(); }
      }
    });

    const pointers = new Map();
    let panStart = null, pinchDistance = 0;
    const distance = () => { const [a,b] = [...pointers.values()]; return Math.hypot(a.x-b.x,a.y-b.y); };
    stage.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      pointers.set(event.pointerId, { x:event.clientX, y:event.clientY });
      stage.setPointerCapture(event.pointerId);
      panStart = { x:event.clientX, y:event.clientY, tx:_lbTranslateX, ty:_lbTranslateY };
      if (pointers.size === 2) pinchDistance = distance();
      document.getElementById('lb-img').classList.add('is-panning');
    });
    stage.addEventListener('pointermove', event => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x:event.clientX, y:event.clientY });
      if (pointers.size === 2) {
        const next = distance();
        if (pinchDistance > 0) _lbZoom(_lbScale * (next / pinchDistance - 1));
        pinchDistance = next;
      } else if (panStart && _lbScale > 1) {
        _lbTranslateX = panStart.tx + event.clientX - panStart.x;
        _lbTranslateY = panStart.ty + event.clientY - panStart.y;
        _lbApplyTransform();
      }
    });
    const endPan = event => {
      pointers.delete(event.pointerId);
      pinchDistance = 0;
      const remaining = [...pointers.values()][0];
      panStart = remaining ? { ...remaining, tx:_lbTranslateX, ty:_lbTranslateY } : null;
      if (!remaining) document.getElementById('lb-img').classList.remove('is-panning');
    };
    stage.addEventListener('pointerup', endPan);
    stage.addEventListener('pointercancel', endPan);
    stage.addEventListener('lostpointercapture', endPan);
  }

  _lbUpdate();
  requestAnimationFrame(() => {
    lb.inert = false;
    lb.classList.add('open');
    document.getElementById('lb-close')?.focus();
  });
  window.TintinSurfaceController?.lockScroll?.();
  document.documentElement.classList.add('tt-lightbox-open');
}

let _lbScale = 1;
let _lbTranslateX = 0, _lbTranslateY = 0;
function _lbApplyTransform() {
  const img = document.getElementById('lb-img');
  if (!img) return;
  const stage = img.parentElement;
  const maxX = Math.max(0, (img.offsetWidth * _lbScale - stage.clientWidth) / 2);
  const maxY = Math.max(0, (img.offsetHeight * _lbScale - stage.clientHeight) / 2);
  _lbTranslateX = Math.max(-maxX, Math.min(maxX, _lbTranslateX));
  _lbTranslateY = Math.max(-maxY, Math.min(maxY, _lbTranslateY));
  img.style.transform = `translate3d(${_lbTranslateX}px,${_lbTranslateY}px,0) scale(${_lbScale})`;
  document.getElementById('lb-reset').textContent = `${Math.round(_lbScale * 100)}%`;
  document.getElementById('lb-zoom-out').disabled = _lbScale <= 1;
  document.getElementById('lb-zoom-in').disabled = _lbScale >= 4;
}
function _lbZoom(delta) {
  _lbScale = Math.max(1, Math.min(4, _lbScale + delta));
  if (_lbScale === 1) { _lbTranslateX = 0; _lbTranslateY = 0; }
  _lbApplyTransform();
}

function _lbUpdate() {
  const img = document.getElementById('lb-img');
  const counter = document.getElementById('lb-counter');
  const prev = document.getElementById('lb-prev');
  const next = document.getElementById('lb-next');
  if (img) { img.onload = _lbApplyTransform; img.src = _lbImages[_lbCur]; _lbScale = 1; _lbTranslateX = 0; _lbTranslateY = 0; _lbApplyTransform(); }
  if (counter) counter.textContent = _lbImages.length > 1 ? `${_lbCur + 1} / ${_lbImages.length}` : '';
  if (prev) prev.style.display = _lbImages.length > 1 ? '' : 'none';
  if (next) next.style.display = _lbImages.length > 1 ? '' : 'none';
}

function _lbNav(dir) {
  _lbCur = (_lbCur + dir + _lbImages.length) % _lbImages.length;
  _lbUpdate();
}

function _closeLightbox() {
  const lb = document.getElementById('tt-lightbox');
  if (lb) { lb.classList.remove('open'); lb.inert = true; }
  document.documentElement.classList.remove('tt-lightbox-open');
  window.TintinSurfaceController?.unlockScroll?.();
  const returnFocus = _lbReturnFocus;
  requestAnimationFrame(() => { if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus({ preventScroll:true }); });
  _lbReturnFocus = null;
}

/* ──────────────────────────────────────
   BACK TO TOP
────────────────────────────────────── */
function initBackToTop() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tt-back-to-top';
  btn.setAttribute('aria-label', 'Volver al inicio');
  btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;
  document.body.appendChild(btn);
  let frame = 0;
  const update = () => {
    frame = 0;
    const visible = window.scrollY > 320;
    btn.classList.toggle('visible', visible);
    // Oculto (opacity 0) no debe recibir foco ni clics invisibles (WCAG 2.4.7).
    btn.inert = !visible;
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  window.addEventListener('scroll', schedule, { passive: true });
  update();
  btn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
}

/* ──────────────────────────────────────
   WHATSAPP FLOAT — ocultar si tapa contenido real
────────────────────────────────────── */
function initWaFloatVisibility() {
  const wa = document.getElementById('wa-float');
  if (!wa) return;
  const EXCLUDE = '.tt-wa-float,.tt-tabbar,.tt-search-panel,.tt-cart-drawer,.tt-collections-sheet,.tt-header';
  // El contenido que pasa debajo al hacer scroll no alterna el flotante.
  // Solo un aviso superpuesto puede ocupar temporalmente su zona fija.
  const collisionSelector = '.tt-cart-feedback.is-visible,.tt-privacy-consent:not([hidden])';
  const overlapsRect = (a, b, t = 2) => a.left < b.right - t && a.right > b.left + t && a.top < b.bottom - t && a.bottom > b.top + t;
  let ticking = false;
  // Sólo los avisos superpuestos pueden ocultarlo; el catálogo que cambia
  // debajo no requiere medir de nuevo un control fijo.
  const UNHIDE_AFTER_MS = 350;
  let clearSince = 0;
  let unhideTimer = null;
  // Introspección liviana para depurar en entornos donde no hay consola
  // (auditorías CI, un teléfono real): expone cuántas veces corrió el chequeo
  // y qué decidió, sin afectar el comportamiento.
  const stats = { checks: 0, hides: 0, unhides: 0, zeroRect: 0 };
  window.__ttWaFloatStats = stats;
  const check = () => {
    ticking = false;
    stats.checks++;
    const candidates = [...document.querySelectorAll(collisionSelector)];
    const hidden = wa.classList.contains('tt-wa-float-hidden');
    if (!candidates.length && !hidden) return;
    const r = wa.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) { stats.zeroRect++; return; }
    const collided = candidates.some(node => {
      if (node === wa || node.closest(EXCLUDE)) return false;
      // Geometría primero: descarta casi todo sin calcular estilos.
      const nr = node.getBoundingClientRect();
      if (nr.width <= 0 || nr.height <= 0 || nr.bottom <= 0 || nr.top >= innerHeight) return false;
      if (!overlapsRect(r, nr)) return false;
      const style = getComputedStyle(node);
      // Un aviso activo reserva su espacio también durante el fade de entrada.
      return !(style.display === 'none' || style.visibility === 'hidden');
    });
    if (collided) {
      clearSince = 0;
      clearTimeout(unhideTimer);
      unhideTimer = null;
      if (!hidden) {
        stats.hides++;
        wa.classList.add('tt-wa-float-hidden');
        wa.setAttribute('tabindex', '-1');
      }
      return;
    }
    if (!hidden) return;
    if (!clearSince) clearSince = performance.now();
    const remaining = UNHIDE_AFTER_MS - (performance.now() - clearSince);
    clearTimeout(unhideTimer);
    if (remaining > 0) {
      unhideTimer = setTimeout(requestCheck, Math.ceil(remaining) + 1);
      return;
    }
    clearSince = 0;
    unhideTimer = null;
    stats.unhides++;
    wa.classList.remove('tt-wa-float-hidden');
    wa.removeAttribute('tabindex');
  };
  // Scroll y resize disparan en ráfaga — ahí sí conviene coalescer con rAF.
  const requestCheck = () => { if (!ticking) { ticking = true; requestAnimationFrame(check); } };
  window.addEventListener('scroll', requestCheck, { passive: true });
  window.addEventListener('resize', requestCheck);
  const overlaySelector = '.tt-cart-feedback,.tt-privacy-consent';
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(requestCheck) : null;
  const watched = new WeakSet();
  const watch = node => {
    if (!watched.has(node)) { watched.add(node); resize?.observe(node); }
  };
  const overlaysIn = node => node.nodeType === 1
    ? [...(node.matches(overlaySelector) ? [node] : []), ...node.querySelectorAll(overlaySelector)]
    : [];
  const isStylesheet = node => node.nodeType === 1 && node.matches('style,link[rel~="stylesheet"]');
  watch(wa);
  document.querySelectorAll(overlaySelector).forEach(watch);
  if (typeof MutationObserver === 'function') {
    new MutationObserver(records => {
      let changed = false;
      for (const record of records) {
        if (record.target.nodeType === 1 && record.target.closest(overlaySelector)) changed = true;
        if (record.type === 'childList') {
          // CSS tardío puede mover un aviso sin cambiar su tamaño: no dispara
          // ResizeObserver ni modifica atributos del propio aviso.
          if (isStylesheet(record.target) || [...record.addedNodes, ...record.removedNodes].some(isStylesheet)) changed = true;
          for (const node of [...record.addedNodes, ...record.removedNodes]) {
            const overlays = overlaysIn(node);
            if (overlays.length) changed = true;
            overlays.forEach(node => {
              if (node.isConnected) watch(node);
              else { resize?.unobserve(node); watched.delete(node); }
            });
          }
        } else if (record.target !== wa && record.target.querySelector(overlaySelector)) {
          changed = true;
        }
      }
      if (changed) requestCheck();
    // El loader y el tema también revelan avisos cambiando clases en <html>.
    // Su visibilidad puede variar sin resize ni mutaciones dentro de <body>.
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  }
  document.addEventListener('load', event => {
    if (event.target instanceof Element && isStylesheet(event.target)) requestCheck();
  }, true);
  for (const name of ['transitionend', 'animationend']) {
    document.addEventListener(name, event => {
      if (event.target.closest?.(overlaySelector)) requestCheck();
    });
  }
  document.fonts?.ready?.then(requestCheck).catch(() => {});
  check();

}

/* ──────────────────────────────────────
   FAQ ACCORDION
────────────────────────────────────── */
function initFaqAccordion() {
  document.querySelectorAll('.tt-faq-item').forEach((item, index) => {
    const q = item.querySelector('.tt-faq-q');
    const answer = item.querySelector('.tt-faq-a');
    if (!q) return;
    q.setAttribute('role', 'button');
    q.setAttribute('tabindex', '0');
    q.setAttribute('aria-expanded', 'false');
    if (answer) {
      if (!answer.id) answer.id = `tt-faq-answer-${index + 1}`;
      q.setAttribute('aria-controls', answer.id);
      answer.setAttribute('aria-hidden', 'true');
    }
    const toggle = () => {
      const isOpen = item.classList.contains('tt-faq-open');
      document.querySelectorAll('.tt-faq-item').forEach(i => {
        i.classList.remove('tt-faq-open');
        i.querySelector('.tt-faq-q')?.setAttribute('aria-expanded', 'false');
        i.querySelector('.tt-faq-a')?.setAttribute('aria-hidden', 'true');
      });
      if (!isOpen) {
        item.classList.add('tt-faq-open');
        q.setAttribute('aria-expanded', 'true');
        answer?.setAttribute('aria-hidden', 'false');
      }
    };
    q.addEventListener('click', toggle);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  });
}

/* ──────────────────────────────────────
   CONTACT FORM
────────────────────────────────────── */
function initContactForm() {
  const form = document.getElementById('contact-form');
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const nombre = form.querySelector('#f-nombre').value.trim();
    const emailInput = form.querySelector('#f-email');
    const email = emailInput.value.trim();
    const tel = form.querySelector('#f-tel').value.trim();
    const msg = form.querySelector('#f-msg').value.trim();

    if (!nombre || !msg) {
      alert('Por favor completá al menos tu nombre y tu mensaje.');
      return;
    }
    if (email && !emailInput.checkValidity()) {
      alert('Ingresá un email válido.');
      emailInput.focus();
      return;
    }

    const waMsg = `¡Hola Tintin! 💕 Me contacto desde el formulario del sitio:\n\n*Nombre:* ${nombre}\n*Email:* ${email || 'No indicado'}\n*Teléfono:* ${tel || 'No indicado'}\n\n*Mensaje:*\n${msg}`;
    const url = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(waMsg)}`;
    window.open(url, '_blank', 'noopener');

    form.reset();
    const success = document.getElementById('form-success');
    if (success) {
      success.style.display = 'block';
      setTimeout(() => { success.style.display = 'none'; }, 5000);
    }
  });
}

/* ──────────────────────────────────────
   MAIN INIT
────────────────────────────────────── */
// El carrito real vive en tt_cart_guest/tt_cart_user_<uid> (ver
// sincronizacion-carrito.js); activeCartKey arranca en la clave de invitado
// y sólo cambia a la del usuario cuando auth.authStateReady() resuelve. Si
// pintamos el badge/drawer antes de eso, un usuario con sesión ve su
// carrito como vacío por un instante. CartFirestoreSync.ready() resuelve
// recién cuando esa identidad quedó resuelta (para invitados, casi
// inmediato); si el módulo no cargó en esta página, se pinta igual.
function renderCartWhenReady() {
  // Pintar el estado local de inmediato evita que el arranque del módulo de
  // identidad cambie el layout de las páginas públicas. El drawer está oculto
  // mientras tanto y vuelve a pintarse de forma completa justo antes de abrirse
  // (ver beforeOpen de la superficie cart), así que no puede quedar con datos
  // viejos para el usuario.
  updateCartBadge();
  renderCart();

  const ready = window.CartFirestoreSync?.ready?.();
  if (!ready) return;

  Promise.resolve(ready).catch(() => {}).then(() => {
    updateCartBadge();
    const drawer = document.getElementById('cart-drawer');
    const isOpen = drawer?.classList.contains('open') && drawer.getAttribute('aria-hidden') === 'false';
    if (isOpen) renderCart();
  });
}

/* ──────────────────────────────────────
   HOME: estados de carga (esqueleto → datos | vacío | error) y reintento
   Sin temporizadores: el límite de tiempo real es el AbortController de 8 s
   de catalogo-publico-api.js, que termina en `tintin:products-error`.
────────────────────────────────────── */
function _showLookSkeleton() {
  const grid = document.getElementById('look-grid');
  if (!grid) return;
  grid.setAttribute('aria-busy', 'true');
  _setGridState(grid, 'loading');
  _lastGridHtml.delete(grid);
  grid.innerHTML = Array.from({ length: 3 }, () => `
    <div class="tt-look-card tt-skeleton-card" aria-hidden="true">
      <div class="tt-look-card-inner">
        <div class="tt-look-card-img tt-skeleton-img"></div>
        <div class="tt-look-card-body">
          <div class="tt-skeleton-line" style="width:80%;height:14px;margin-bottom:8px;"></div>
          <div class="tt-skeleton-line" style="width:40%;height:12px;"></div>
        </div>
      </div>
    </div>
  `).join('');
}

function _showHomeLoading() {
  _showProductsSkeleton('products-grid');
  setHomeRefreshVisible(false);
  _showLookSkeleton();
}

function _showHomeError() {
  _showProductsLoadError('products-grid');
  setHomeRefreshVisible(false);
  // Sin catálogo no hay combinación que ofrecer; no se deja un esqueleto colgado.
  const look = document.getElementById('look-grid');
  if (look) {
    _paintGrid(look, 'error', '');
    look.setAttribute('aria-busy', 'false');
  }
  setLookSectionVisible(false);
}

function retryProductsLoad() {
  const store = window.TintinProductsStore;
  // El módulo del catálogo nunca llegó a cargar: sólo una recarga lo recupera.
  if (typeof store?.ensureCurrentPage !== 'function') {
    location.reload();
    return;
  }
  _showHomeLoading();
  // Un fallo vuelve a emitir `tintin:products-error`, que repinta el error.
  store.ensureCurrentPage({ force: true }).catch(() => {});
}

function initProductsLoadState() {
  const grid = document.getElementById('products-grid');
  if (!grid) return;
  // window.PRODUCTS puede estar ya poblado: el módulo del catálogo pudo
  // responder antes de este DOMContentLoaded. Array.isArray (no el largo)
  // distingue "respondió con 0 productos" de "todavía no respondió".
  if (Array.isArray(window.PRODUCTS)) renderRandomHomeProducts();
  else _showHomeLoading();
  // Enlaza los botones del look (una sola vez) y pinta si ya hay datos.
  initLookCombinator();

  window.addEventListener('tintin:products-error', () => {
    if (grid.dataset.loadState === 'loading') _showHomeError();
  });
  grid.addEventListener('click', event => {
    if (event.target.closest('[data-products-retry]')) retryProductsLoad();
  });
  // Reintento automático al volver la conexión o al restaurar la página
  // desde bfcache, sólo si quedó en error.
  window.addEventListener('online', () => {
    if (grid.dataset.loadState === 'error') retryProductsLoad();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && grid.dataset.loadState === 'error') retryProductsLoad();
  });
  document.getElementById('btn-home-random-products')
    ?.addEventListener('click', event => void rerollHome('discovery', event.currentTarget));
}

document.addEventListener('DOMContentLoaded', () => {
  // Core functionality on all pages
  initHeaderScroll();
  initSurfaceController();
  initSearch();
  initCartEvents();
  renderCartWhenReady();

  // Homepage: esqueleto mientras responde el catálogo, error real con
  // reintento si la API falla, y selección estable (ver initProductsLoadState).
  initProductsLoadState();

  // Contact page
  if (document.getElementById('contact-form')) {
    initContactForm();
  }

  // Product page
  if (document.getElementById('product-detail')) {
    initProductPage();
  }

  // Back to top
  initBackToTop();
  // FAQ accordion
  initFaqAccordion();
  // WhatsApp float — ocultar cerca del footer
  initWaFloatVisibility();
});

/* Re-render cuando llegan datos del catálogo (la selección visible se
   conserva: sólo se refrescan sus datos/imágenes). */
window.addEventListener('tintin:products-loaded', () => {
  renderCartWhenReady();
  if (document.getElementById('products-grid')) {
    renderRandomHomeProducts();
  }

  if (document.getElementById('look-grid')) {
    renderLookCombo();
  }

  if (document.getElementById('product-detail')) {
    initProductPage();
  }
});

/* expose for inline onclick usage and module re-render */
window.addToCart = addToCart;
window.removeFromCart = removeFromCart;
window.updateQty = updateQty;
window.getCart = getCart;
window.getCartTotal = getCartTotal;
window.getCartCount = getCartCount;
window.syncCartWithCatalog = syncCartWithCatalog;
window.openCart = openCart;
window.closeCart = closeCart;
window.goToCheckout = goToCheckout;
window.initProductPage = initProductPage;
window._renderProductDetail = _renderProductDetail;
window._showProductNotFound = _showProductNotFound;
window.selectVariant = selectVariant;
window.formatPrice = formatPrice;
window.directWAProduct = directWAProduct;
window.renderProductsGrid = renderProductsGrid;
window.renderProductCardMarkup = renderProductCardMarkup;
window.renderProductCardColors = renderProductCardColors;
window.isFeaturable = isFeaturable;
window.renderCart = renderCart;
window.updateCartBadge = updateCartBadge;
window.initLookCombinator = initLookCombinator;
// NOTE: do NOT seed window.PRODUCTS with the hardcoded fallback array here.
// window.PRODUCTS must only ever hold real Firestore data (set by estado-productos.js)
// so pages that check `if (window.PRODUCTS && window.PRODUCTS.length)` don't mistake
// the offline sample data for a real, loaded catalog.

// Re-render badge and drawer on external cart changes (sincronizacion-carrito.js events)
window.addEventListener('tt_cart_updated', () => {
  updateCartBadge();
  renderCart();
});

// El reveal-al-scrollear de esta página ahora lo maneja js/quality/revelado-desplazamiento-global.js
// (cargado global vía js/cargador-pagina.js) — tenerlo acá duplicado hacía que
// estos mismos elementos se animaran dos veces al entrar en pantalla.

// La ficha pública no espera DOMContentLoaded ni los SDK de scripts secundarios.
if (document.getElementById('product-detail')) initProductPage();
