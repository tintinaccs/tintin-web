import {productIsPublished} from '../js/core/store/estado-editorial-producto.mjs';
import {
  decodeFirestoreFields,
  encodeFirestoreFields,
  firestoreAdminGet,
  firestoreAdminBatchGet,
  firestoreAdminFindFirstByFields,
  firestoreAdminMaxNumberField,
} from './firebase-admin-ligero.js';
import { firestoreAdminBatchCommit } from './firestore-admin-batch.js';
import {
  computeInventoryDeltas,
  orderConfirmsInventory,
  inventoryStateForStatus,
  statusReservesInventory,
  orderReservesInventory,
  orderNeedsCancellationStockChoice,
} from '../js/core/store/modelo-inventario.mjs';
import { variantInventoryEntries, normalizeVariantInventoryItems, applyVariantInventoryDeltas, variantInventoryDeltas, productVariantPrice, productStockTotal, variantInventoryTotal, resolveProductVariant, stableVariantSelection, inventorySelection, variantSelectionLabel } from '../js/core/store/inventario-variantes.mjs';
import { couponDocPath, evaluateCoupon, normalizeCouponCode, redemptionDocPath } from './cupones.js';
import { productVariantImage } from '../js/components/images/foto-variante.mjs';
import { ORDER_LIFECYCLE_STATUSES, assertOrderTransition, lifecycleStatus } from '../js/orders/ciclo-pedido.mjs';
import { parseDepositAmount, parseEstimatedDelivery, assertDepositWithinProducts } from '../js/orders/caja-pedido.mjs';
import { orderAmounts } from '../js/orders/importes-pedido.mjs';
import { orderCustomerNotice, customerOrderChanges } from './notificaciones-pedido.mjs';
import { buildUserNotificationWrite } from './notificaciones-sociales.js';
import { buildInitialOrderPushIntent } from './initial-order-push-intent.mjs';

export const ORDER_ADMIN_STATUSES = ORDER_LIFECYCLE_STATUSES;
export const ORDER_ADMIN_PAYMENT_STATUSES = Object.freeze([
  'pendiente', 'parcial', 'pagado', 'rechazado', 'cancelado', 'reembolsado',
]);
export const ORDER_ADMIN_PAYMENT_METHODS = Object.freeze(['efectivo', 'transferencia', 'paypal']);
export const ORDER_ADMIN_SHIPPING_METHODS = Object.freeze(['delivery', 'encomienda', 'retiro']);

const STATUS_SET = new Set(ORDER_ADMIN_STATUSES);
const PAYMENT_STATUS_SET = new Set(ORDER_ADMIN_PAYMENT_STATUSES);
const PAYMENT_METHOD_SET = new Set(ORDER_ADMIN_PAYMENT_METHODS);
const SHIPPING_METHOD_SET = new Set(ORDER_ADMIN_SHIPPING_METHODS);
const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{6,220}$/;
const MAX_ADMIN_DISTINCT_PRODUCTS = 100;
const MAX_CREATE_ATTEMPTS = 3;

function clean(value, max = 500) {
  return String(value == null ? '' : value).replace(/[<>]/g, '').trim().slice(0, max);
}

function money(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${label} inválido.`);
  return Math.round(parsed);
}

function creationError(message, code, details = {}) {
  // 422: el reintento de createOrderAdmin sólo aplica a 409 (concurrencia).
  return Object.assign(new Error(message), { code, status: 422, ...details });
}

function makeChangeId(prefix = 'admin') {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
}

function precondition(document) {
  return document?.updateTime ? { updateTime: document.updateTime } : { exists: true };
}

function createPrecondition(document) {
  return document ? precondition(document) : { exists: false };
}

function sanitizeItems(items, { canonicalPrices = false } = {}) {
  if (!Array.isArray(items) || !items.length) throw new Error('El pedido debe tener al menos un producto.');
  if (items.length > 250) throw new Error('El pedido tiene demasiadas líneas.');
  return items.map(raw => {
    const id = clean(raw?.id, 180);
    const qty = Number(raw?.qty ?? raw?.quantity ?? 0);
    if (raw?.variantKey != null && (typeof raw.variantKey !== 'string' || !raw.variantKey.trim() || raw.variantKey.length > 120)) throw new Error('Identidad de variante inválida.');
    const price = canonicalPrices ? 0 : Number(raw?.price);
    if (!id || !Number.isInteger(qty) || qty < 1 || qty > 99 || (!canonicalPrices && (!Number.isFinite(price) || price < 0))) {
      throw new Error('El pedido contiene una línea inválida.');
    }
    return {
      id,
      name: clean(raw?.name, 180) || 'Producto',
      cat: clean(raw?.cat, 120),
      price: canonicalPrices ? 0 : Math.round(price),
      qty,
      variant: clean(raw?.variant, 120),
      ...(raw?.variantKey ? {variantKey:clean(raw.variantKey,120)} : {}),
      imageUrl: clean(raw?.imageUrl, 900),
    };
  });
}

function normalizedStatus(value, fallback = 'pendiente') {
  const status = clean(value || fallback, 40).toLowerCase();
  if (!STATUS_SET.has(status)) throw new Error('Estado de pedido no permitido.');
  return status;
}

function normalizedPaymentStatus(value, fallback = 'pendiente') {
  const status = clean(value || fallback, 40).toLowerCase();
  if (!PAYMENT_STATUS_SET.has(status)) throw new Error('Estado de pago no permitido.');
  return status;
}

function normalizedPaymentMethod(value, fallback = 'efectivo') {
  const method = clean(value || fallback, 40).toLowerCase();
  if (!PAYMENT_METHOD_SET.has(method)) throw new Error('Método de pago no permitido.');
  return method;
}

function normalizedShippingMethod(value, fallback = 'delivery') {
  const method = clean(value || fallback, 40).toLowerCase();
  if (!SHIPPING_METHOD_SET.has(method)) throw new Error('Método de entrega no permitido.');
  return method;
}

function buildPatch(input, beforeOrder, { allowEmpty = false } = {}) {
  const patch = {};
  const has = key => Object.prototype.hasOwnProperty.call(input, key);

  if (has('status')) patch.status = normalizedStatus(input.status);

  const currentPayment = beforeOrder?.payment && typeof beforeOrder.payment === 'object' ? beforeOrder.payment : {};
  if (has('paymentStatus') || has('paymentMethod')) {
    const paymentStatus = has('paymentStatus')
      ? normalizedPaymentStatus(input.paymentStatus)
      : normalizedPaymentStatus(currentPayment.status || beforeOrder?.paymentStatus || 'pendiente');
    const paymentMethod = has('paymentMethod')
      ? normalizedPaymentMethod(input.paymentMethod)
      : normalizedPaymentMethod(currentPayment.method || beforeOrder?.paymentMethod || 'efectivo');
    patch.payment = { ...currentPayment, status: paymentStatus, method: paymentMethod };
    patch.paymentStatus = paymentStatus;
    patch.paymentMethod = paymentMethod;
  }

  if (has('depositAmount')) {
    const base = patch.payment || { ...currentPayment };
    const deposit = parseDepositAmount(input.depositAmount);
    patch.payment = { ...base, depositAmount: deposit };
    if (!patch.payment.status) patch.payment.status = normalizedPaymentStatus(beforeOrder?.paymentStatus || 'pendiente');
    if (!patch.payment.method) patch.payment.method = normalizedPaymentMethod(beforeOrder?.paymentMethod || 'efectivo');
  }
  if (has('estimatedDeliveryAt')) patch.estimatedDeliveryAt = parseEstimatedDelivery(input.estimatedDeliveryAt);

  if (has('userName')) patch.userName = clean(input.userName, 120);
  if (has('userPhone')) patch.userPhone = clean(input.userPhone, 40);
  if (has('contactEmail')) {
    const email = clean(input.contactEmail, 254).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Correo de contacto inválido.');
    patch.contactEmail = email;
  }
  if (has('notes')) patch.notes = clean(input.notes, 1000);
  if (has('ci')) patch.ci = clean(input.ci, 30);

  const shippingKeys = ['shippingMethod', 'shippingCity', 'departamento', 'address', 'reference'];
  if (shippingKeys.some(has)) {
    const currentShipping = beforeOrder?.shipping && typeof beforeOrder.shipping === 'object' ? beforeOrder.shipping : {};
    const method = has('shippingMethod')
      ? normalizedShippingMethod(input.shippingMethod)
      : normalizedShippingMethod(currentShipping.method || beforeOrder?.shippingMethod || 'delivery');
    patch.shipping = {
      ...currentShipping,
      method,
      city: has('shippingCity') ? clean(input.shippingCity, 120) : clean(currentShipping.city || beforeOrder?.shippingCity, 120),
      departamento: has('departamento') ? clean(input.departamento, 120) : clean(currentShipping.departamento || beforeOrder?.departamento, 120),
      address: has('address') ? clean(input.address, 300) : clean(currentShipping.address || beforeOrder?.address, 300),
      referencia: has('reference') ? clean(input.reference, 300) : clean(currentShipping.referencia || currentShipping.reference, 300),
    };
    patch.shippingMethod = method;
    patch.shippingCity = patch.shipping.city;
    patch.departamento = patch.shipping.departamento;
    patch.address = patch.shipping.address;
  }

  if (has('items')) {
    patch.items = sanitizeItems(input.items);
    patch.subtotal = patch.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  }
  if (has('shippingCost')) patch.shippingCost = money(input.shippingCost, 'Costo de envío');

  if (has('orderNumber')) {
    const number = clean(input.orderNumber, 80);
    patch.orderNumber = number;
    patch.shortId = number;
  }

  if (has('items') || has('shippingCost')) {
    const subtotal = has('items') ? patch.subtotal : money(beforeOrder?.subtotal ?? 0, 'Subtotal');
    const shippingCost = has('shippingCost') ? patch.shippingCost : money(beforeOrder?.shippingCost ?? 0, 'Costo de envío');
    patch.subtotal = subtotal;
    patch.shippingCost = shippingCost;
    patch.total = subtotal + shippingCost;
  }

  if (has('depositAmount') || has('items') || has('shippingCost')) {
    const merged = { ...beforeOrder, ...patch, payment: patch.payment || beforeOrder?.payment };
    const deposit = Number(merged.payment?.depositAmount) || 0;
    assertDepositWithinProducts(deposit, orderAmounts(merged).products);
  }

  if (!Object.keys(patch).length && !allowEmpty) throw new Error('No hay cambios administrativos permitidos.');
  return patch;
}

function auditSummary(order) {
  return {
    status: order?.status || 'pendiente',
    paymentStatus: order?.paymentStatus || order?.payment?.status || 'pendiente',
    total: Number(order?.total || 0),
    inventoryState: order?.inventoryState || '',
    inventoryCancellationDecision: order?.inventoryCancellationDecision || '',
    orderNumber: clean(order?.orderNumber || order?.shortId, 80),
    shortId: clean(order?.shortId || order?.orderNumber, 80),
    orderSequenceNumber: Math.max(0, Math.floor(Number(order?.orderSequenceNumber || 0))),
  };
}

function actorContext(input, actor) {
  const origin = clean(actor.origin || input.source || 'admin', 120);
  const email = clean(actor.email || 'system', 254).toLowerCase();
  return {
    origin,
    email,
    id: clean(actor.uid || actor.id || email || 'system', 128),
    role: clean(actor.role || 'system', 60),
  };
}

function formatOrderNumber(number) {
  const n = Math.max(1, Math.floor(Number(number) || 1));
  return `TINPED${String(n).padStart(2, '0')}`;
}

// Lugares donde un TINPED pudo quedar emitido: pedidos activos, papelera y
// la auditoría de creación (cubre pedidos eliminados definitivamente).
const ORDER_NUMBER_SOURCES = [
  ['orders', ['orderNumber', 'shortId']],
  ['orderTrash', ['orderNumber', 'shortId']],
  ['auditLog', ['after.orderNumber', 'after.shortId']],
];
const MAX_SEQUENCE_PROBES = 50;

function sequenceFloor(sequence = {}) {
  return Math.max(
    0,
    Math.floor(Number(sequence.lastNumber || 0)),
    Math.floor(Number(sequence.highWaterMark || 0)),
  );
}

async function orderNumberWasIssued(env, code, findFirst, sources = ORDER_NUMBER_SOURCES) {
  for (const [collectionId, fields] of sources) {
    if (await findFirst(env, collectionId, fields, code)) return true;
  }
  return false;
}

// Una sola vez por secuencia (o si aparece un código ya usado): parte del
// mayor TINPED numerado en pedidos y papelera y avanza mientras el código
// figure en cualquier fuente histórica.
async function reconcileOrderSequence(env, sequence, { findFirst, maxNumber }) {
  let number = sequenceFloor(sequence);
  for (const collectionId of ['orders', 'orderTrash']) {
    number = Math.max(number, await maxNumber(env, collectionId, 'orderSequenceNumber'));
  }
  for (let probes = 0; probes < MAX_SEQUENCE_PROBES; probes += 1) {
    number += 1;
    const code = formatOrderNumber(number);
    if (!await orderNumberWasIssued(env, code, findFirst)) return { number, code, reconciled: true };
  }
  throw creationError('No se pudo reservar un código TINPED único.', 'order_sequence_exhausted');
}

// Camino normal: una secuencia ya conciliada sólo avanza (todas las altas
// pasan por este dominio), así que basta una consulta de defensa.
async function allocateOrderSequence(env, sequence, deps) {
  if (sequence.historyReconciledAt) {
    const number = sequenceFloor(sequence) + 1;
    const code = formatOrderNumber(number);
    if (!await orderNumberWasIssued(env, code, deps.findFirst, [['orders', ['orderNumber']]])) {
      return { number, code, reconciled: false };
    }
  }
  return reconcileOrderSequence(env, sequence, deps);
}

async function readProductDocuments(env, productIds, batchGet) {
  const ids = [...new Set(productIds)];
  const documents = new Map();
  // El lector REST existente acepta hasta 100 documentos por subrequest. Una
  // edición puede liberar productos anteriores y reservar otros en el mismo lote.
  for (let offset = 0; offset < ids.length; offset += 100) {
    const chunk = ids.slice(offset, offset + 100);
    const paths = chunk.map(productId => `products/${encodeURIComponent(productId)}`);
    const fetched = await batchGet(env, paths);
    const byPath = new Map(fetched.map(document => [String(document?.name || '').split('/documents/')[1], document]));
    for (const productId of chunk) {
      const document = byPath.get(`products/${encodeURIComponent(productId)}`);
      if (document) documents.set(productId, document);
    }
  }
  return documents;
}

async function resolveCanonicalCreationItems(env, rawItems, batchGet) {
  const lines = sanitizeItems(rawItems, { canonicalPrices: true });
  const byProduct = new Map();
  for (const line of lines) byProduct.set(line.id, (byProduct.get(line.id) || 0) + line.qty);
  if (byProduct.size > MAX_ADMIN_DISTINCT_PRODUCTS) throw new Error('El pedido tiene demasiados productos distintos.');

  // Un GET por producto excede las 50 subrequests de Workers Free con carritos
  // válidos de 60 líneas. batchGet conserva cada updateTime para el commit CAS.
  const documents = await readProductDocuments(env, byProduct.keys(), batchGet);
  for (const productId of byProduct.keys()) {
    if (!documents.has(productId)) throw creationError(`El producto ${productId} ya no existe.`, 'product_not_found', { productId });
  }

  const items = lines.map(line => {
    const product = decodeFirestoreFields(documents.get(line.id)?.fields || {});
    if (!productIsPublished(product)) throw creationError(`El producto ${line.id} no está activo.`, 'product_inactive', { productId: line.id });
    if (product.variantCommerceVersion != null && ![1,2].includes(product.variantCommerceVersion)) throw creationError('Versión comercial no compatible.', 'invalid_variant');
    let price = Number(product.price), variantKey;
    let variant = line.variant;
    if (product.variantCommerceVersion === 2) {
      const entry = inventorySelection(product,variantInventoryEntries(product),line.variantKey ? line : line.variant);
      if (!entry) throw creationError('La combinación no existe.', 'invalid_variant', {productId:line.id});
      variantKey = entry.variant;
      variant = variantSelectionLabel(product,{variantKey});
      try { price = productVariantPrice(product, {variantKey}).price; }
      catch { throw creationError('Precio de combinación inválido.', 'invalid_price', {productId:line.id}); }
    }
    if (!Number.isFinite(price) || price < 0) throw creationError(`Precio inválido para ${line.id}.`, 'invalid_price', { productId: line.id });
    return {
      id: line.id,
      name: clean(product.name || product.title || line.id, 180),
      cat: clean(product.category || product.collectionSlug || product.collection || product.cat || '', 120),
      price: Math.round(price),
      qty: line.qty,
      variant,
      ...(variantKey ? {variantKey} : {}),
      imageUrl: clean(productVariantImage(product, variant), 900),
    };
  });

  return { items, byProduct, documents };
}

async function createOrderAttempt(env, input, actor, { get, batchGet, commit, inspect, findFirst, maxNumber }) {
  const context = actorContext(input, actor);
  const status = normalizedStatus(input.status || 'pendiente');
  const paymentStatus = normalizedPaymentStatus(input.paymentStatus || input.payment?.status || 'pendiente');
  const paymentMethod = normalizedPaymentMethod(input.paymentMethod || input.payment?.method || 'efectivo');
  const shippingMethod = normalizedShippingMethod(input.shippingMethod || input.shipping?.method || 'delivery');
  assertOrderTransition({ status, shippingMethod }, status);
  const userName = clean(input.userName, 120);
  if (userName.length < 2) throw new Error('Ingresá el nombre del cliente.');
  const contactEmail = clean(input.contactEmail || input.userEmail, 254).toLowerCase();
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new Error('Correo de contacto inválido.');

  const requestedOrderId = clean(input.orderId, 220);
  if (requestedOrderId && ORDER_ID_PATTERN.test(requestedOrderId)) {
    const existingDocument = await get(env, `orders/${encodeURIComponent(requestedOrderId)}`);
    if (existingDocument) {
      const existingOrder = decodeFirestoreFields(existingDocument.fields || {});
      return {
        orderId: requestedOrderId,
        orderNumber: existingOrder.orderNumber || existingOrder.shortId || '',
        shortId: existingOrder.shortId || existingOrder.orderNumber || '',
        changeId: existingOrder.lastChangeId || '',
        changedProducts: 0,
        duplicate: true,
        order: existingOrder,
        ...auditSummary(existingOrder),
      };
    }
  }

  if (requestedOrderId && ORDER_ID_PATTERN.test(requestedOrderId) && await get(env, `orderTrash/${requestedOrderId}`)) {
    throw creationError('Este pedido está en Borrados. Restauralo desde Pedidos; no se puede crear otra vez con el mismo identificador.', 'order_archived');
  }
  const { items, byProduct, documents } = await resolveCanonicalCreationItems(env, input.items, batchGet);

  const orderId = requestedOrderId || `manual_${crypto.randomUUID().replaceAll('-', '')}`;
  const now = new Date();
  const changeId = clean(input.changeId, 120) || makeChangeId(context.origin.includes('sheets') ? 'sheet_create' : 'admin_create');
  const shippingCost = money(input.shippingCost ?? 0, 'Costo de envío');
  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const total = subtotal + shippingCost;
  // Sólo el endpoint autenticado del checkout fija esta política. Un campo
  // enviado desde el navegador no puede alterar el ciclo de inventario.
  // La compra vinculada por la superadmin (endpoint autenticado, perfil leído
  // en el servidor) se comporta como una compra real: aparta stock al crearse.
  const linkedPurchase = actor?.origin === 'superadmin-linked-purchase' && actor?.role === 'superadmin';
  const inventoryPolicy = (actor?.origin === 'public-checkout' && actor?.role === 'client') || linkedPurchase
    ? 'reserve-on-checkout' : '';
  const reserves = orderConfirmsInventory({ status, paymentStatus, inventoryPolicy });
  const checksAvailability = statusReservesInventory(status);

  // Cupón: sólo el checkout público lo establece. Se vuelve a leer y evaluar
  // en cada intento y los contadores se escriben con precondición, así dos
  // pedidos simultáneos no pueden pasar el límite de usos.
  let couponRecord = null;
  let couponDocument = null;
  let redemptionDocument = null;
  if (input.coupon && context.origin.includes('public-checkout')) {
    const code = normalizeCouponCode(input.coupon.code);
    const discount = money(input.coupon.shippingDiscount ?? 0, 'Descuento de envío');
    if (!code || !(discount > 0)) throw creationError('Cupón inválido.', 'coupon_invalid');
    couponDocument = await get(env, couponDocPath(code));
    redemptionDocument = await get(env, redemptionDocPath(code, clean(input.userId, 128)));
    const verdict = evaluateCoupon(
      couponDocument ? decodeFirestoreFields(couponDocument.fields || {}) : null,
      redemptionDocument ? decodeFirestoreFields(redemptionDocument.fields || {}) : null,
      { shippingCost: discount },
    );
    if (!verdict.ok) throw creationError('El cupón ya no es válido.', verdict.code);
    couponRecord = { code, type: 'free_shipping', shippingDiscount: discount };
  }
  // Validaciones propias del llamador (checkout público: variantes y total
  // visto por la clienta) con los productos y montos canónicos, antes de escribir.
  if (inspect) await inspect({ items, documents, subtotal, shippingCost, total });

  const sequenceDocument = await get(env, 'settings/orderSequence');
  const sequence = sequenceDocument ? decodeFirestoreFields(sequenceDocument.fields || {}) : {};
  const allocatedSequence = await allocateOrderSequence(env, sequence, { findFirst, maxNumber });
  const sequenceNumber = allocatedSequence.number;
  const orderNumber = allocatedSequence.code;

  const shipping = {
    ...(input.shipping && typeof input.shipping === 'object' ? input.shipping : {}),
    method: shippingMethod,
    city: clean(input.shippingCity || input.shipping?.city, 120),
    departamento: clean(input.departamento || input.shipping?.departamento, 120),
    address: clean(input.address || input.shipping?.address, 300),
    referencia: clean(input.reference || input.shipping?.referencia || input.shipping?.reference, 300),
  };

  const order = {
    requestId: orderId,
    source: linkedPurchase
      ? 'superadmin-linked-purchase-v1'
      : context.origin.includes('public-checkout')
      ? 'public-checkout-v1'
      : context.origin.includes('sheets')
        ? 'google-sheets-manual-v1'
        : 'superadmin-manual-v2',
    shortId: orderNumber,
    orderNumber,
    orderSequenceNumber: sequenceNumber,
    customerId: clean(input.customerId, 180),
    userId: clean(input.userId, 180),
    // userEmail identifica la cuenta; contactEmail es a dónde escribir.
    userEmail: clean(input.accountEmail, 254).toLowerCase() || contactEmail,
    contactEmail,
    userName,
    userPhone: clean(input.userPhone, 40),
    ci: clean(input.ci, 30),
    items,
    subtotal,
    shippingCost,
    ...(couponRecord ? { coupon: couponRecord, shippingDiscount: couponRecord.shippingDiscount } : {}),
    shippingPending: input.shippingPending === true,
    total,
    shipping,
    shippingMethod,
    shippingCity: shipping.city,
    departamento: shipping.departamento,
    address: shipping.address,
    payment: { method: paymentMethod, status: paymentStatus },
    paymentMethod,
    paymentStatus,
    status,
    notes: clean(input.notes, 1000),
    invoice: input.invoice && typeof input.invoice === 'object' ? input.invoice : { wanted: false, razonSocial: '', ruc: '' },
    notificationStatus: 'pending',
    inventoryState: inventoryStateForStatus(status, reserves),
    ...(inventoryPolicy ? { inventoryPolicy } : {}),
    inventoryRevision: 1,
    inventoryUpdatedAt: now,
    inventoryUpdatedBy: context.email,
    createdAt: now,
    updatedAt: now,
    createdBy: context.email,
    lastChangeId: changeId,
    syncOrigin: context.origin,
    ...(linkedPurchase ? { linkedPurchase: true, linkedBy: context.email } : {}),
  };

  const writes = [];
  order.variantInventoryItems = [];
  if (checksAvailability) {
    for (const [productId, requestedQty] of byProduct) {
      const document = documents.get(productId);
      const product = decodeFirestoreFields(document.fields || {});
      const variantItems = normalizeVariantInventoryItems(items.filter(item => item.id === productId));
      let variantInventory = null;
      try {
        if (variantInventoryEntries(product) !== null) variantInventory = applyVariantInventoryDeltas(product, variantItems);
      } catch (error) { error.productId = productId; throw error; }
      if (reserves && variantInventory !== null) order.variantInventoryItems.push(...variantItems);
      const totalStock = productStockTotal(product);
      const stock = totalStock === null || totalStock === undefined || totalStock === '' ? null : Number(totalStock);
      if (stock !== null && (!Number.isFinite(stock) || stock < 0)) throw new Error(`Stock inválido para ${productId}.`);
      const nextStock = stock === null ? null : Math.floor(stock) - requestedQty;
      if (nextStock !== null && nextStock < 0) {
        throw creationError(`Stock insuficiente para ${productId}. Disponible: ${Math.floor(stock)}.`, 'insufficient_stock', {
          productId,
          available: Math.floor(stock),
          requested: requestedQty,
        });
      }
      // Pedidos públicos nuevos apartan al registrarse. Los manuales conservan
      // su política de confirmación/pago; ambos usan las mismas precondiciones.
      if (!reserves) continue;
      if (stock === null && variantInventory === null) continue;
      const productPatch = {
        ...(product.variantCommerceVersion === 2 ? {stock:variantInventoryTotal(variantInventory)} : stock === null ? {} : { stock: nextStock }),
        ...(variantInventory === null ? {} : { variantInventory }),
        lastInventoryOrderId: orderId,
        lastInventoryAction: 'reserve',
        updatedAt: now,
      };
      writes.push({
        path: `products/${productId}`,
        fields: encodeFirestoreFields(productPatch),
        mergeFields: Object.keys(productPatch),
        currentDocument: precondition(document),
      });
    }
  }

  if (couponRecord) {
    const couponData = decodeFirestoreFields(couponDocument.fields || {});
    const couponPatch = { usedCount: Math.max(0, Math.floor(Number(couponData.usedCount || 0))) + 1, updatedAt: now };
    writes.push({
      path: `coupons/${couponRecord.code}`,
      fields: encodeFirestoreFields(couponPatch),
      mergeFields: Object.keys(couponPatch),
      currentDocument: precondition(couponDocument),
    });
    const previous = redemptionDocument ? decodeFirestoreFields(redemptionDocument.fields || {}) : {};
    const redemptionPatch = {
      code: couponRecord.code,
      uid: clean(input.userId, 128),
      count: Math.max(0, Math.floor(Number(previous.count || 0))) + 1,
      lastOrderId: orderId,
      updatedAt: now,
    };
    writes.push({
      path: `couponRedemptions/${couponRecord.code}__${clean(input.userId, 128)}`,
      fields: encodeFirestoreFields(redemptionPatch),
      ...(redemptionDocument ? { mergeFields: Object.keys(redemptionPatch) } : {}),
      currentDocument: createPrecondition(redemptionDocument),
    });
  }

  writes.push({
    path: `orders/${orderId}`,
    fields: encodeFirestoreFields(order),
    currentDocument: { exists: false },
  });
  const receivedNotice = orderCustomerNotice(orderId, order, actor, { created: true });
  if (receivedNotice) {
    const built = await buildUserNotificationWrite(receivedNotice.uid, { ...receivedNotice.event, createdAt: now }, receivedNotice.key);
    writes.push({ ...built.write, currentDocument: { exists: false } });
  }

  const sequencePatch = {
    lastNumber: sequenceNumber,
    highWaterMark: sequenceNumber,
    lastCode: orderNumber,
    ...(allocatedSequence.reconciled ? { historyReconciledAt: now } : {}),
    updatedAt: now,
    updatedBy: context.email,
  };
  writes.push({
    path: 'settings/orderSequence',
    fields: encodeFirestoreFields(sequencePatch),
    ...(sequenceDocument ? { mergeFields: Object.keys(sequencePatch) } : {}),
    currentDocument: createPrecondition(sequenceDocument),
  });

  const eventId = `EVT_${crypto.randomUUID().replaceAll('-', '')}`;
  writes.push({
    path: `auditLog/${eventId}`,
    fields: encodeFirestoreFields({
      eventId,
      timestamp: now,
      createdAt: now,
      customerId: order.customerId || '',
      actorId: context.id,
      actorEmail: context.email,
      actorRole: context.role,
      action: linkedPurchase ? 'vincular_compra_cliente' : 'crear_pedido_manual',
      ...buildInitialOrderPushIntent(env, { actor, orderId, order }),
      entityType: 'pedido',
      entityId: orderId,
      ...(order.userId ? { targetId: order.userId } : {}),
      ...(linkedPurchase ? { details: `Compra ${order.orderNumber || orderId} vinculada por Super Admin` } : {}),
      before: {},
      after: auditSummary(order),
      origin: context.origin,
      result: 'success',
      changeId,
    }),
    currentDocument: { exists: false },
  });

  await commit(env, writes);
  return {
    orderId,
    orderNumber,
    shortId: orderNumber,
    changeId,
    changedProducts: reserves ? byProduct.size : 0,
    auditEventId: eventId,
    order,
    ...auditSummary(order),
  };
}

export async function createOrderAdmin(
  env,
  input = {},
  actor = {},
  {
    get = firestoreAdminGet,
    batchGet = firestoreAdminBatchGet,
    commit = firestoreAdminBatchCommit,
    inspect = null,
    findFirst = firestoreAdminFindFirstByFields,
    maxNumber = firestoreAdminMaxNumberField,
  } = {},
) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_CREATE_ATTEMPTS; attempt += 1) {
    try {
      return await createOrderAttempt(env, input, actor, { get, batchGet, commit, inspect, findFirst, maxNumber });
    } catch (error) {
      lastError = error;
      if (Number(error?.status) !== 409 || attempt === MAX_CREATE_ATTEMPTS) throw error;
    }
  }
  throw lastError || new Error('No se pudo crear el pedido.');
}

// Compatibilidad con el endpoint histórico "resetOrderSequence": desde 2026-10-01
// la secuencia TINPED es monotónica y esta acción ya no puede reducirla.
export async function resetOrderSequenceAdmin(
  env,
  actor = {},
  {
    get = firestoreAdminGet,
    commit = firestoreAdminBatchCommit,
    findFirst = firestoreAdminFindFirstByFields,
    maxNumber = firestoreAdminMaxNumberField,
  } = {},
) {
  const context = actorContext({ source: 'superadmin-sequence-protect' }, actor);
  const document = await get(env, 'settings/orderSequence');
  const sequence = document ? decodeFirestoreFields(document.fields || {}) : {};
  // Una secuencia sin conciliar pudo quedar en 0 por el reinicio anterior:
  // el último código emitido sale del historial, nunca del documento solo.
  const current = sequence.historyReconciledAt
    ? sequenceFloor(sequence)
    : (await reconcileOrderSequence(env, sequence, { findFirst, maxNumber })).number - 1;
  const now = new Date();
  const eventId = makeChangeId('order_sequence_protect');
  const patch = {
    lastNumber: current,
    highWaterMark: current,
    lastCode: current > 0 ? formatOrderNumber(current) : clean(sequence.lastCode, 80),
    historyReconciledAt: sequence.historyReconciledAt || now,
    resetBlockedAt: now,
    resetBlockedBy: context.email,
    updatedAt: now,
    updatedBy: context.email,
    syncOrigin: context.origin,
  };
  await commit(env, [
    {
      path: 'settings/orderSequence',
      fields: encodeFirestoreFields(patch),
      ...(document ? { mergeFields: Object.keys(patch) } : {}),
      currentDocument: createPrecondition(document),
    },
    {
      path: `auditLog/${eventId}`,
      fields: encodeFirestoreFields({
        eventId,
        action: 'protect_order_sequence',
        entity: 'settings/orderSequence',
        actorUid: context.id,
        actorEmail: context.email,
        createdAt: now,
        details: 'La secuencia TINPED es monotónica; no se permite reiniciarla ni reutilizar códigos históricos.',
      }),
      currentDocument: { exists: false },
    },
  ]);
  return {
    reset: false,
    protected: true,
    nextOrderNumber: formatOrderNumber(current + 1),
    sequence: { ...sequence, ...patch },
  };
}

export async function applyOrderAdminMutation(
  env,
  input = {},
  actor = {},
  { get = firestoreAdminGet, batchGet = firestoreAdminBatchGet, commit = firestoreAdminBatchCommit } = {},
) {
  const orderId = clean(input.orderId, 220);
  if (!ORDER_ID_PATTERN.test(orderId)) throw new Error('Pedido inválido.');
  const context = actorContext(input, actor);
  const requestedChangeId = clean(input.changeId, 120);
  const nextChangeId = requestedChangeId || makeChangeId(context.origin.includes('sheets') ? 'sheet' : 'admin');
  const baseChangeId = clean(input.baseChangeId, 120);

  const orderDocument = await get(env, `orders/${encodeURIComponent(orderId)}`);
  if (!orderDocument) throw new Error('El pedido ya no existe.');
  const beforeOrder = decodeFirestoreFields(orderDocument.fields || {});
  if (beforeOrder.localEntryId) {
    const error = new Error('Esta venta local se edita en Ventas locales. No vuelve a mover inventario ni generar pagos.');
    error.status = 409;
    error.code = 'local_order_separate_ledger';
    throw error;
  }
  const currentChangeId = clean(beforeOrder.lastChangeId, 120);

  if (requestedChangeId && currentChangeId === requestedChangeId) {
    return { orderId, changeId: currentChangeId, duplicate: true, order: beforeOrder, ...auditSummary(beforeOrder) };
  }
  if (Object.prototype.hasOwnProperty.call(input, 'baseChangeId') && baseChangeId !== currentChangeId) {
    const error = new Error('El pedido cambió después de la última sincronización. Actualizá la hoja antes de volver a editar.');
    error.status = 409;
    error.code = 'stale_order';
    throw error;
  }

  // reconcileInventory: el pago ya quedó registrado por otra vía (PayPal) y solo
  // falta descontar el stock con las mismas precondiciones atómicas.
  const patch = buildPatch(input, beforeOrder, { allowEmpty: input.reconcileInventory === true });
  if (patch.status || patch.shippingMethod) {
    const modeStatus = patch.status || lifecycleStatus(beforeOrder);
    assertOrderTransition({ status: modeStatus, shippingMethod: patch.shippingMethod || beforeOrder.shippingMethod || beforeOrder.shipping?.method }, modeStatus);
  }
  if (patch.status && patch.status !== lifecycleStatus(beforeOrder)) {
    assertOrderTransition({ ...beforeOrder, ...(patch.shipping ? { shipping: patch.shipping, shippingMethod: patch.shippingMethod } : {}) }, patch.status);
    if (patch.status === 'incidencia') patch.previousFulfillmentStatus = lifecycleStatus(beforeOrder);
  }
  const cancellation = orderNeedsCancellationStockChoice(beforeOrder, patch.status);
  if (cancellation) {
    if (!['keep', 'release'].includes(input.inventoryCancellationDecision)) {
      throw Object.assign(new Error('Elegí si querés devolver el stock o conservar el descuento al cancelar o rechazar el pedido.'), { status: 422, code: 'cancellation_stock_required' });
    }
    patch.inventoryCancellationDecision = input.inventoryCancellationDecision;
    patch.inventoryCancellation = { decision: input.inventoryCancellationDecision, by: context.email, at: new Date() };
  } else if (Object.prototype.hasOwnProperty.call(input, 'inventoryCancellationDecision')) {
    throw Object.assign(new Error('La decisión de stock corresponde únicamente a una nueva cancelación o rechazo.'), { status: 422, code: 'invalid_cancellation_stock' });
  } else if (patch.status && statusReservesInventory(patch.status)) {
    patch.inventoryCancellationDecision = '';
    patch.inventoryCancellation = null;
  }
  const inventory = computeInventoryDeltas(beforeOrder, patch, MAX_ADMIN_DISTINCT_PRODUCTS);
  const beforeVariantItems = normalizeVariantInventoryItems(beforeOrder.variantInventoryItems || []);
  if (patch.items) for (const item of patch.items) {
    if (item.variantKey) continue;
    const previous = beforeOrder.items.find(row => row.id === item.id && row.variant === item.variant && row.variantKey);
    if (previous) item.variantKey = previous.variantKey;
  }
  const afterItems = normalizeVariantInventoryItems(patch.items || beforeOrder.items);
  const beforeItems = normalizeVariantInventoryItems(beforeOrder.items);
  const retainingWithoutItemChanges = !patch.items && !statusReservesInventory(inventory.afterStatus) && inventory.afterReserved && inventory.deltas.size === 0;
  const afterVariantItems = retainingWithoutItemChanges ? beforeVariantItems.map(item => ({ ...item })) : [];
  const productIds = retainingWithoutItemChanges ? new Set() : new Set([...inventory.deltas.keys(), ...beforeVariantItems.map(item => item.id),
    ...(patch.items || (inventory.afterReserved && !orderReservesInventory(beforeOrder)) ? afterItems.map(item => item.id) : [])]);
  const productDocuments = await readProductDocuments(env, productIds, batchGet);
  for (const productId of productIds) {
    const document = productDocuments.get(productId);
    if (!document) throw new Error(`No se puede reconciliar el stock: el producto ${productId} ya no existe.`);
    const product = decodeFirestoreFields(document.fields || {});
    if (product.variantCommerceVersion === 2) {
      const entries = variantInventoryEntries(product);
      for (const reference of beforeVariantItems.filter(item => item.id === productId && !item.variantKey)) {
        const historical = entries.find(entry => entry.variant === reference.variant);
        if (!historical) throw new Error('La referencia histórica requiere revisión.');
        reference.variantKey = historical.variant;
      }
      for (const item of [...afterItems, ...(patch.items || [])].filter(item => item.id === productId && !item.variantKey)) {
        const unchanged = beforeOrder.items.some(previous => previous.id === item.id && previous.variant === item.variant);
        const historical = unchanged ? entries.find(entry => entry.variant === item.variant) : null;
        if (historical) item.variantKey = historical.variant;
      }
    }
    if (!inventory.afterReserved || variantInventoryEntries(product) === null) continue;
    const legacyReservation = orderReservesInventory(beforeOrder) && beforeItems.some(item => item.id === productId) && !beforeVariantItems.some(item => item.id === productId);
    if (legacyReservation) {
      // Existing aggregate reservations cannot be assigned to an option by guess.
      const before = beforeItems.filter(item => item.id === productId);
      const after = afterItems.filter(item => item.id === productId);
      if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('El pedido anterior requiere revisar su reserva por variante antes de cambiar sus artículos.');
      continue;
    }
    const selected = afterItems.filter(item => item.id === productId);
    if (product.variantCommerceVersion === 2) for (const item of selected) {
      const key = stableVariantSelection(product,item.variantKey ? item : item.variant);
      if (key === null) throw new Error('La combinación no existe.');
      item.variantKey = key;
    }
    afterVariantItems.push(...selected);
  }
  if (patch.items) {
    for (const item of patch.items) {
      const product = decodeFirestoreFields(productDocuments.get(item.id)?.fields || {});
      if (product.variantCommerceVersion !== 2) continue;
      const key = stableVariantSelection(product, item.variantKey ? item : item.variant);
      if (key === null) throw new Error('La combinación no existe.');
      const entries = variantInventoryEntries(product);
      const historical = beforeOrder.items.find(previous => previous.id === item.id &&
        (previous.variantKey || entries.find(entry => entry.variant === previous.variant)?.variant || stableVariantSelection(product, previous.variant)) === key);
      item.variantKey = key;
      item.variant = variantSelectionLabel(product,{variantKey:key});
      item.price = historical ? historical.price : productVariantPrice(product, {variantKey:key}).price;
      item.imageUrl = historical?.imageUrl || productVariantImage(product, item.variant);
    }
    patch.subtotal = patch.items.reduce((sum, item) => sum + item.qty * item.price, 0);
    patch.total = patch.subtotal + (patch.shippingCost ?? beforeOrder.shippingCost ?? 0);
  }
  const variantDeltas = variantInventoryDeltas(beforeVariantItems, afterVariantItems);

  const now = new Date();
  const writes = [];
  const changedProductIds = new Set([...inventory.deltas.keys(), ...variantDeltas.map(item => item.id)]);
  // Historial de movimientos: qué producto/variante cambió y cuánto, para auditar
  // cada reserva o devolución sin reconstruirla a partir de los pedidos.
  const inventoryMovements = [];
  for (const productId of changedProductIds) {
    const reserveDelta = inventory.deltas.get(productId) || 0;
    const document = productDocuments.get(productId);
    const product = decodeFirestoreFields(document.fields || {});
    const deltas = variantDeltas.filter(item => item.id === productId);
    const variantInventory = deltas.length ? applyVariantInventoryDeltas(product, deltas) : null;
    const rawStock = productStockTotal(product);
    const currentStock = rawStock === null || rawStock === undefined || rawStock === '' ? null : Number(rawStock);
    if (currentStock !== null && (!Number.isFinite(currentStock) || currentStock < 0)) throw new Error(`Stock inválido para ${productId}.`);
    const nextStock = currentStock === null ? null : Math.floor(currentStock) - reserveDelta;
    if (nextStock !== null && nextStock < 0) throw new Error(`Stock insuficiente para volver a activar o ampliar el pedido (${productId}).`);
    if (currentStock === null && variantInventory === null) continue;
    const productPatch = {
      ...(product.variantCommerceVersion === 2 ? {stock:variantInventoryTotal(variantInventory ?? variantInventoryEntries(product))} : currentStock === null ? {} : { stock: nextStock }),
      ...(variantInventory === null ? {} : { variantInventory }),
      lastInventoryOrderId: orderId,
      lastInventoryAction: reserveDelta > 0 ? 'reserve' : 'release',
      updatedAt: now,
    };
    inventoryMovements.push({
      productId,
      action: productPatch.lastInventoryAction,
      stockBefore: currentStock,
      stockAfter: productPatch.stock ?? currentStock,
      variants: deltas.map(item => ({ variant: item.variantKey ?? item.variant, stockChange: -item.qty })),
    });
    writes.push({
      path: `products/${productId}`,
      fields: encodeFirestoreFields(productPatch),
      mergeFields: Object.keys(productPatch),
      currentDocument: precondition(document),
    });
  }

  const nextOrder = {
    ...beforeOrder,
    ...patch,
    status: inventory.afterStatus,
    inventoryState: inventoryStateForStatus(inventory.afterStatus, inventory.afterReserved, patch.inventoryCancellationDecision ?? beforeOrder.inventoryCancellationDecision),
    variantInventoryItems: afterVariantItems,
    inventoryRevision: Math.max(0, Number(beforeOrder.inventoryRevision || 0)) + 1,
    inventoryUpdatedAt: now,
    inventoryUpdatedBy: context.email,
    updatedAt: now,
    lastChangeId: nextChangeId,
    syncOrigin: context.origin,
  };
  const orderPatch = {
    ...patch,
    status: nextOrder.status,
    inventoryState: nextOrder.inventoryState,
    variantInventoryItems: nextOrder.variantInventoryItems,
    inventoryRevision: nextOrder.inventoryRevision,
    inventoryUpdatedAt: now,
    inventoryUpdatedBy: context.email,
    updatedAt: now,
    lastChangeId: nextChangeId,
    syncOrigin: context.origin,
  };
  writes.push({
    path: `orders/${orderId}`,
    fields: encodeFirestoreFields(orderPatch),
    mergeFields: Object.keys(orderPatch),
    currentDocument: precondition(orderDocument),
  });

  const eventId = `EVT_${crypto.randomUUID().replaceAll('-', '')}`;
  writes.push({
    path: `auditLog/${eventId}`,
    fields: encodeFirestoreFields({
      eventId,
      timestamp: now,
      createdAt: now,
      customerId: beforeOrder.customerId || '',
      actorId: context.id,
      actorEmail: context.email,
      actorRole: context.role,
      action: 'actualizar_pedido',
      entityType: 'pedido',
      entityId: orderId,
      before: auditSummary(beforeOrder),
      after: auditSummary(nextOrder),
      origin: context.origin,
      result: 'success',
      changeId: nextChangeId,
      inventoryMovements,
      notes: clean(input.statusNote, 1000),
    }),
    currentDocument: { exists: false },
  });

  // El aviso y el avance se confirman juntos: cerrar el panel o perder la
  // solicitud de recuperación nunca elimina una etapa del historial.
  const detailChanges = customerOrderChanges(beforeOrder, nextOrder);
  const statusChanged = nextOrder.status !== beforeOrder.status || auditSummary(nextOrder).paymentStatus !== auditSummary(beforeOrder).paymentStatus;
  if (statusChanged || detailChanges.length) {
    const paymentChanged = auditSummary(nextOrder).paymentStatus !== auditSummary(beforeOrder).paymentStatus;
    const notice = orderCustomerNotice(orderId, nextOrder, actor, { detailChanges: statusChanged ? [] : detailChanges, paymentChanged: paymentChanged && nextOrder.status === beforeOrder.status });
    if (notice) {
      const built = await buildUserNotificationWrite(notice.uid, { ...notice.event, createdAt: now }, notice.key);
      writes.push({ ...built.write, currentDocument: { exists: false } });
    }
  }
  await commit(env, writes);
  return {
    orderId,
    changeId: nextChangeId,
    duplicate: false,
    previousStatus: auditSummary(beforeOrder).status,
    previousPaymentStatus: auditSummary(beforeOrder).paymentStatus,
    changedProducts: changedProductIds.size,
    auditEventId: eventId,
    order: nextOrder,
    ...auditSummary(nextOrder),
  };
}

export async function recordOrderEmailResend(
  env,
  input = {},
  actor = {},
  { get = firestoreAdminGet, commit = firestoreAdminBatchCommit } = {},
) {
  const orderId = clean(input.orderId, 220);
  const changeId = clean(input.changeId, 120);
  if (!ORDER_ID_PATTERN.test(orderId)) throw new Error('Pedido inválido.');
  if (!/^[A-Za-z0-9_-]{8,120}$/.test(changeId)) throw new Error('Solicitud inválida.');

  const orderDocument = await get(env, `orders/${encodeURIComponent(orderId)}`);
  if (!orderDocument) throw new Error('El pedido ya no existe.');
  const beforeOrder = decodeFirestoreFields(orderDocument.fields || {});
  if (clean(beforeOrder.lastChangeId, 120) === changeId) {
    return { orderId, changeId, duplicate: true, order: beforeOrder };
  }

  const previousCount = Number(beforeOrder.resendCount || 0);
  if (!Number.isSafeInteger(previousCount) || previousCount < 0) {
    throw new Error('El contador de reenvíos del pedido es inválido.');
  }

  const context = actorContext({ origin: 'admin-email-resend' }, actor);
  const now = new Date();
  const order = {
    ...beforeOrder,
    resendCount: previousCount + 1,
    lastResendAt: now,
    notificationStatus: 'sent',
    updatedAt: now,
    lastChangeId: changeId,
    syncOrigin: context.origin,
  };
  const eventId = `EVT_${crypto.randomUUID().replaceAll('-', '')}`;
  await commit(env, [
    {
      path: `orders/${orderId}`,
      fields: encodeFirestoreFields({
        resendCount: order.resendCount,
        lastResendAt: now,
        notificationStatus: order.notificationStatus,
        updatedAt: now,
        lastChangeId: changeId,
        syncOrigin: context.origin,
      }),
      mergeFields: ['resendCount', 'lastResendAt', 'notificationStatus', 'updatedAt', 'lastChangeId', 'syncOrigin'],
      currentDocument: precondition(orderDocument),
    },
    {
      path: `auditLog/${eventId}`,
      fields: encodeFirestoreFields({
        eventId,
        timestamp: now,
        createdAt: now,
        customerId: beforeOrder.customerId || '',
        actorId: context.id,
        actorEmail: context.email,
        actorRole: context.role,
        action: 'reenviar_correo_pedido',
        entityType: 'pedido',
        entityId: orderId,
        before: { resendCount: previousCount },
        after: { resendCount: order.resendCount, notificationStatus: order.notificationStatus },
        origin: context.origin,
        result: 'success',
        changeId,
      }),
      currentDocument: { exists: false },
    },
  ]);

  return { orderId, changeId, duplicate: false, order };
}
