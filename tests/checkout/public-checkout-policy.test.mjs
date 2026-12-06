import assert from 'node:assert/strict';
import test from 'node:test';

import { createOrderAdmin } from '../../cloudflare/order-admin-domain.js';
import { preparePublicCheckoutOrder, variantIsValid } from '../../cloudflare/politica-checkout-publico.js';
import { classifyInitialOrderPushEligibility } from '../../cloudflare/initial-order-push-intent.mjs';
import { SUPERADMIN_EMAIL } from '../../cloudflare/seguridad-cloudinary.js';
import { decodeFirestoreFields, encodeFirestoreFields } from '../../cloudflare/firebase-admin-ligero.js';

const UID = 'uid_cliente_123';
const REQUEST_ID = 'req_abcdef123456';
const USER = { uid: UID, email: 'cuenta@example.com' };

function document(path, data) {
  return {
    name: `projects/test/databases/(default)/documents/${path}`,
    fields: encodeFirestoreFields(data),
    updateTime: '2026-09-26T12:00:00.000Z',
  };
}

function fakeStore(overrides = {}) {
  const entries = {
    'settings/general': { storeOpen: true, paymentMethods: { efectivo: true, transferencia: true }, paypal: { enabled: false } },
    'settings/shippingRates': {
      deliveryCities: [{ name: 'Asunción', price: 20000, departamento: 'Central' }, { name: 'Luque', price: null }],
      encomiendaCities: [{ name: 'Encarnación', departamento: 'Itapúa' }],
      deliveryCost: 25000,
    },
    [`checkoutGuards/${UID}`]: { lastCheckoutOrderId: `${UID}_${REQUEST_ID}`, lastCheckoutAt: new Date() },
    'products/aro_1': { name: 'Aro', price: 50000, stock: 5, active: true },
    'products/anillo_1': { name: 'Anillo', price: 80000, stock: 3, active: true, variants: { Talle: ['6', '7'] } },
    'settings/orderSequence': { lastNumber: 40 },
    ...overrides,
  };
  const map = new Map(
    Object.entries(entries)
      .filter(([, data]) => data !== null)
      .map(([path, data]) => [path, document(path, data)]),
  );
  const commits = [];
  const reads = [];
  const batchReads = [];
  return {
    commits,
    get: async (_env, path) => { reads.push(path); return map.get(decodeURIComponent(path)) || null; },
    batchGet: async (_env, paths) => { batchReads.push([...paths]); return paths.map(path => map.get(decodeURIComponent(path))).filter(Boolean).reverse(); },
    reads,
    batchReads,
    commit: async (_env, writes) => {
      commits.push(writes);
      return { writeResults: writes.map(() => ({})) };
    },
  };
}

function draft(overrides = {}) {
  return {
    action: 'createOrder',
    idToken: 'token',
    requestId: REQUEST_ID,
    cartLines: [{ id: 'aro_1', qty: 2, variant: '' }],
    name: 'Clienta Real',
    phone: '595981000000',
    contactEmail: 'contacto@example.com',
    notes: '',
    selectedCity: 'Asunción',
    departamento: 'Central',
    address: 'Calle 123',
    referencia: 'Portón negro',
    mapLocation: { lat: -25.3, lng: -57.6, name: 'Casa', address: 'Calle 123' },
    shippingMethod: 'delivery',
    encomiendaMode: '',
    paymentMethod: 'transferencia',
    expectedSubtotal: 100000,
    expectedShippingCost: 20000,
    expectedShippingPending: false,
    expectedTotal: 120000,
    wantsInvoice: false,
    razonSocial: '',
    ruc: '',
    ci: '',
    ...overrides,
  };
}

async function checkout(payload, store = fakeStore(), user = USER, env = {}) {
  const prepared = await preparePublicCheckoutOrder(env, payload, user, { get: store.get });
  const created = await createOrderAdmin(
    env,
    prepared.input,
    { uid: user.uid, email: user.email, role: 'client', origin: 'public-checkout' },
    // Sin historial TINPED en el fake: la secuencia sólo se concilia contra sí misma.
    { get: store.get, batchGet: store.batchGet, commit: store.commit, inspect: prepared.inspect, findFirst: async () => null, maxNumber: async () => 0 },
  );
  return { created, store };
}

function orderWrite(store) {
  const write = store.commits.at(-1).find(item => item.path.startsWith('orders/'));
  return decodeFirestoreFields(write.fields);
}

test('checkout válido de 60 productos usa un batch sin lecturas duplicadas en preparación/inspect', async () => {
  const cartLines = Array.from({ length: 60 }, (_, index) => ({ id: `product_${index}`, qty: 1 }));
  const entries = Object.fromEntries(cartLines.map(({ id }) => [`products/${id}`, { name: id, price: 100, stock: 3, active: true }]));
  entries['settings/orderSequence'] = { lastNumber: 40, highWaterMark: 40, historyReconciledAt: new Date() };
  const store = fakeStore(entries);
  const { created } = await checkout(draft({ cartLines, expectedSubtotal: 6000, expectedTotal: 26000 }), store);
  assert.equal(created.order.items.length, 60);
  assert.equal(created.order.total, 26000);
  assert.equal(created.order.paymentStatus, 'pendiente');
  assert.equal(created.order.inventoryState, 'reserved');
  assert.equal(created.order.inventoryPolicy, 'reserve-on-checkout');
  assert.equal(store.commits[0].filter(write => write.path.startsWith('products/')).length, 60);
  assert.equal(store.commits.length, 1);
  assert.equal(store.batchReads.length, 1);
  assert.equal(store.batchReads[0].length, 60);
  assert.equal(store.reads.filter(path => path.startsWith('products/')).length, 0);
  assert.ok(store.reads.length + store.batchReads.length + store.commits.length < 12, 'la ruta normal conserva margen para cuotas y proveedores');
});

async function rejectsWith(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code);
    return true;
  });
}

test('Maciel en Caazapá sigue siendo válido y puerta exige una referencia', async () => {
  const store = fakeStore({'settings/shippingRates': {
    encomiendaCities: [{name:'Maciel',departamento:'Caazapá'}], deliveryCities: [],
  }});
  const input = draft({selectedCity:'Maciel',departamento:'Caazapá',shippingMethod:'encomienda',
    encomiendaMode:'puerta',ci:'1234567',expectedShippingCost:0,expectedTotal:100000});
  await checkout(input, store);
  assert.equal(orderWrite(store).shipping.city, 'Maciel');
  await rejectsWith(checkout({...input,referencia:''}, store), 'reference_required');
});

test('el navegador no puede fijar estado, pago, correo de cuenta ni costo de envío', async () => {
  const { created, store } = await checkout(draft({
    status: 'entregado',
    paymentStatus: 'pagado',
    payment: { status: 'pagado', method: 'transferencia' },
    userEmail: 'otra@example.com',
    shippingCost: 0,
    customerId: 'CUS_otra',
    inventoryPolicy: 'never-reserve',
    userId: 'otra',
    invoice: { wanted: true, razonSocial: '<script>', ruc: 'x' },
  }));
  const order = orderWrite(store);
  assert.equal(created.duplicate, undefined);
  assert.equal(order.status, 'pendiente');
  assert.equal(order.inventoryState, 'reserved');
  assert.equal(order.inventoryPolicy, 'reserve-on-checkout');
  assert.equal(order.paymentStatus, 'pendiente');
  assert.deepEqual(order.payment, { method: 'transferencia', status: 'pendiente' });
  assert.equal(order.userEmail, 'cuenta@example.com');
  assert.equal(order.contactEmail, 'contacto@example.com');
  assert.equal(order.userId, UID);
  assert.equal(order.customerId, `CUS_${UID}`);
  assert.equal(order.shippingCost, 20000);
  assert.equal(order.total, 120000);
  assert.deepEqual(order.invoice, { wanted: false, razonSocial: '', ruc: '' });
  assert.equal(order.shipping.mapLocation.name, 'Casa');
  assert.equal(order.shipping.zone, 'central');
  assert.equal(order.source, 'public-checkout-v1');
});

test('un total distinto al canónico devuelve quote_changed sin escribir', async () => {
  const store = fakeStore();
  await assert.rejects(
    checkout(draft({ expectedSubtotal: 2, expectedTotal: 20002 }), store),
    error => {
      assert.equal(error.code, 'quote_changed');
      assert.equal(error.status, 422);
      assert.equal(error.quote.subtotal, 100000);
      assert.equal(error.quote.total, 120000);
      assert.equal(error.quote.items[0].price, 50000);
      return true;
    },
  );
  assert.equal(store.commits.length, 0);
});

test('costo de envío a confirmar se guarda como pendiente', async () => {
  const { store } = await checkout(draft({
    selectedCity: 'Luque',
    departamento: '',
    expectedShippingCost: 0,
    expectedShippingPending: true,
    expectedTotal: 100000,
  }));
  const order = orderWrite(store);
  assert.equal(order.shippingPending, true);
  assert.equal(order.shippingCost, 0);
});

test('tienda cerrada, turno ausente o vencido y pago deshabilitado se rechazan', async () => {
  await rejectsWith(checkout(draft(), fakeStore({ 'settings/general': { storeOpen: false } })), 'store_closed');
  await rejectsWith(checkout(draft(), fakeStore({ [`checkoutGuards/${UID}`]: null })), 'checkout_guard_missing');
  await rejectsWith(
    checkout(draft(), fakeStore({
      [`checkoutGuards/${UID}`]: { lastCheckoutOrderId: `${UID}_${REQUEST_ID}`, lastCheckoutAt: new Date(Date.now() - 10 * 60 * 1000) },
    })),
    'checkout_guard_expired',
  );
  await rejectsWith(checkout(draft({ paymentMethod: 'paypal' })), 'payment_unavailable');
  await rejectsWith(
    checkout(draft(), fakeStore({ 'settings/general': { storeOpen: true, paymentMethods: { transferencia: false } } })),
    'payment_unavailable',
  );
});

test('el Super Admin puede comprar con la tienda cerrada y sin turno', async () => {
  const store = fakeStore({ 'settings/general': { storeOpen: false }, [`checkoutGuards/${UID}`]: null });
  const { created } = await checkout(draft(), store, { uid: UID, email: SUPERADMIN_EMAIL });
  assert.ok(created.orderId);
});

test('retiro permite efectivo habilitado y conserva el pedido pendiente sin envío', async () => {
  const pickup = draft({ selectedCity: '__retiro__', shippingMethod: 'retiro', paymentMethod: 'efectivo', mapLocation: null, expectedShippingCost: 0, expectedTotal: 100000 });
  const result = await checkout(pickup);
  const order = orderWrite(result.store);
  assert.equal(order.shippingMethod, 'retiro');
  assert.equal(order.shippingCost, 0);
  assert.equal(order.paymentStatus, 'pendiente');
  assert.equal(order.paymentMethod, 'efectivo');
  assert.equal(order.inventoryState, 'reserved');
  await rejectsWith(checkout(pickup, fakeStore({ 'settings/general': { storeOpen: true, paymentMethods: { efectivo: false, transferencia: true } } })), 'payment_unavailable');
});

test('encomienda exige CI, modo válido y únicamente transferencia', async () => {
  const base = {
    selectedCity: 'Encarnación',
    departamento: 'Itapúa',
    shippingMethod: 'encomienda',
    encomiendaMode: 'agencia',
    mapLocation: null,
    expectedShippingCost: 0,
    expectedTotal: 100000,
    ci: '1234567',
  };
  const { store } = await checkout(draft(base));
  const order = orderWrite(store);
  assert.equal(order.shippingMethod, 'encomienda');
  assert.equal(order.shipping.zone, 'interior');
  assert.equal(order.shipping.address, '');
  assert.equal(order.ci, '1234567');

  await rejectsWith(checkout(draft({ ...base, ci: '12' })), 'ci_invalid');
  await rejectsWith(checkout(draft({ ...base, encomiendaMode: '' })), 'encomienda_mode_required');
  await rejectsWith(checkout(draft({ ...base, paymentMethod: 'efectivo' })), 'payment_unavailable');
  const paypalStore = fakeStore({ 'settings/general': { storeOpen: true, paymentMethods: { efectivo: true, transferencia: true }, paypal: { enabled: true } } });
  await rejectsWith(checkout(draft({ ...base, paymentMethod: 'paypal' }), paypalStore), 'payment_unavailable');
  await rejectsWith(checkout(draft({ ...base, shippingMethod: 'delivery' })), 'shipping_invalid');
});

test('una tarifa legacy de Pedro Juan Caballero se cotiza bajo Amambay', async () => {
  const base={selectedCity:'Pedro Juan Caballero',departamento:'Amambay',shippingMethod:'encomienda',encomiendaMode:'agencia',mapLocation:null,expectedShippingCost:0,expectedTotal:100000,ci:'1234567'};
  const store=fakeStore({'settings/shippingRates':{encomiendaCities:[{name:'Pedro Juan Caballero',price:25000}]}});
  const result=await checkout(draft(base),store);
  assert.equal(orderWrite(result.store).shipping.departamento,'Amambay');
  await rejectsWith(checkout(draft({...base,departamento:'Central'}),store),'shipping_invalid');
});

test('delivery exige ubicación nombrada y factura exige RUC válido', async () => {
  await rejectsWith(checkout(draft({ mapLocation: null })), 'map_required');
  await rejectsWith(checkout(draft({ wantsInvoice: true, razonSocial: 'Empresa SA', ruc: '123' })), 'ruc_invalid');
  const { store } = await checkout(draft({ wantsInvoice: true, razonSocial: 'Empresa SA', ruc: '80012345-6', taxpayerType: 'juridica' }));
  assert.deepEqual(orderWrite(store).invoice, { wanted: true, razonSocial: 'Empresa SA', ruc: '80012345-6', taxpayerType: 'juridica' });
});

test('variantes: requerida, inválida y válida', async () => {
  const line = variant => ({ cartLines: [{ id: 'anillo_1', qty: 1, variant }], expectedSubtotal: 80000, expectedTotal: 100000 });
  await rejectsWith(checkout(draft(line(''))), 'variant_required');
  await rejectsWith(checkout(draft(line('9'))), 'invalid_variant');
  const { store } = await checkout(draft(line('7')));
  assert.equal(orderWrite(store).items[0].variant, '7');
  assert.equal(variantIsValid({ variants: [{ Color: 'Oro', price: 1 }] }, 'Oro'), true);
  assert.equal(variantIsValid({}, 'Oro'), false);
});

test('selección de color/talle reordenada llega al pedido y reserva la clave original sin cambiar precio', async () => {
  // Integración de dominios con almacenamiento simulado; no es una compra E2E.
  const product = {
    name: 'Anillo combinado', price: 80000, active: true, stock: 4,
    variants: { Talle: ['6', '7'], Color: ['Dorado', 'Plateado'] },
    variantInventory: [{ variant: 'Dorado / 6', stock: 2 }, { variant: 'Plateado / 7', stock: 2 }],
  };
  for (const [selection, canonical, inventory] of [
    ['Dorado / 6', '6 / Dorado', [{ variant: 'Dorado / 6', stock: 1 }, { variant: 'Plateado / 7', stock: 2 }]],
    ['Plateado / 7', '7 / Plateado', [{ variant: 'Dorado / 6', stock: 2 }, { variant: 'Plateado / 7', stock: 1 }]],
  ]) {
    const store = fakeStore({ 'products/anillo_1': product });
    const { created } = await checkout(draft({ cartLines: [{ id: 'anillo_1', qty: 1, variant: selection }], expectedSubtotal: 80000, expectedTotal: 100000 }), store);
    assert.equal(created.order.inventoryState, 'reserved');
    assert.equal(orderWrite(store).items[0].variant, canonical);
    assert.equal(orderWrite(store).items[0].price, 80000, 'el contrato vigente usa el precio canónico del producto');
    const stockWrite = store.commits[0].find(write => write.path === 'products/anillo_1');
    const patched = decodeFirestoreFields(stockWrite.fields);
    assert.equal(patched.stock, 3);
    assert.deepEqual(patched.variantInventory, inventory);
    assert.equal(product.stock, 4, 'el fixture original permanece intacto');
  }
});

test('el reloj de tres atributos fijos admite el carrito existente en los seis órdenes de campos', async () => {
  // Caso comunicado: mismo producto y opciones, sin datos de clientas ni red.
  const groups = [['Diseño', ['Clásico y elegante']], ['Material', ['Acero inoxidable']], ['Talle', ['Ajustable']]];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const order of orders) {
    const product = {
      name: 'RELOJ LARTRA DORÉ', price: 180000, active: true, stock: 1,
      variants: Object.fromEntries(order.map(index => groups[index])),
    };
    const store = fakeStore({ 'products/reloj_1': product });
    await checkout(draft({ cartLines: [{ id: 'reloj_1', qty: 1, variant: 'Clásico y elegante / Acero inoxidable / Ajustable' }], expectedSubtotal: 180000, expectedTotal: 200000 }), store);
    const saved = orderWrite(store);
    assert.equal(saved.items[0].variant, order.map(index => groups[index][1][0]).join(' / '));
    assert.equal(saved.items[0].price, 180000);
    assert.equal(saved.inventoryState, 'reserved');
    const stockWrite = store.commits[0].find(write => write.path === 'products/reloj_1');
    assert.equal(decodeFirestoreFields(stockWrite.fields).stock, 0);
    assert.equal(product.stock, 1);
  }
});

test('una combinación eliminada o agotada bloquea checkout sin escribir pedido ni inventario', async () => {
  for (const stock of [0, 2]) {
    const store = fakeStore({ 'products/anillo_1': {
      name: 'Anillo', price: 80000, active: true, stock: 4,
      variants: { Color: ['Plateado'], Talle: ['7'] },
      variantInventory: [{ variant: 'Plateado / 7', stock }],
    } });
    const variant = stock === 0 ? 'Plateado / 7' : 'Dorado / 6';
    await assert.rejects(checkout(draft({ cartLines: [{ id: 'anillo_1', qty: 1, variant }], expectedSubtotal: 80000, expectedTotal: 100000 }), store));
    assert.equal(store.commits.length, 0);
  }
});

test('delivery exige referencia útil, pero retiro no conserva dirección ni referencia', async () => {
  await rejectsWith(checkout(draft({ referencia: '' })), 'reference_required');
  await rejectsWith(checkout(draft({ referencia: '  a  ' })), 'reference_required');
  const { store } = await checkout(draft({ selectedCity: '__retiro__', shippingMethod: 'retiro', referencia: '', mapLocation: null, expectedShippingCost: 0, expectedTotal: 100000 }));
  assert.equal(orderWrite(store).shipping.referencia, '');
});

test('factura conserva tipo oficial; no obliga datos fiscales cuando no se solicita', async () => {
  await rejectsWith(checkout(draft({ wantsInvoice: true, razonSocial: 'María González', ruc: '1234567-8' })), 'taxpayer_type_required');
  await rejectsWith(checkout(draft({ wantsInvoice: true, razonSocial: 'María González', ruc: '1234567-8', taxpayerType: '<script>' })), 'taxpayer_type_required');
  for (const taxpayerType of ['fisica', 'juridica']) {
    const { store } = await checkout(draft({ wantsInvoice: true, razonSocial: 'María González', ruc: '1234567-8', taxpayerType }));
    assert.equal(orderWrite(store).invoice.taxpayerType, taxpayerType);
  }
  const { store } = await checkout(draft({ wantsInvoice: false, taxpayerType: 'invalid', ruc: 'invalid' }));
  assert.deepEqual(orderWrite(store).invoice, { wanted: false, razonSocial: '', ruc: '' });
});

test('stock insuficiente devuelve datos para corregir el carrito', async () => {
  await assert.rejects(
    checkout(draft({ cartLines: [{ id: 'aro_1', qty: 9 }], expectedSubtotal: 450000, expectedTotal: 470000 })),
    error => {
      assert.equal(error.code, 'insufficient_stock');
      assert.equal(error.productId, 'aro_1');
      assert.equal(error.available, 5);
      assert.equal(error.requested, 9);
      assert.notEqual(error.status, 409);
      return true;
    },
  );
});

test('borradores malformados se rechazan antes de leer Firestore', async () => {
  await rejectsWith(checkout(draft({ requestId: 'x' })), 'invalid_request_id');
  await rejectsWith(checkout(draft({ cartLines: [] })), 'empty_cart');
  await rejectsWith(checkout(draft({ cartLines: [{ id: 'aro_1', qty: 1, price: 1 }] })), 'invalid_cart');
  await rejectsWith(checkout(draft({ phone: '123' })), 'phone_invalid');
  await rejectsWith(checkout(draft({ expectedTotal: '120000' })), 'invalid_quote');
  await rejectsWith(checkout(draft({ mapLocation: { lat: 200, lng: 0 } })), 'map_invalid');
  await rejectsWith(checkout(draft({ paymentMethod: 'tarjeta' })), 'payment_required');
});

test('reintento del mismo requestId devuelve el pedido existente sin escribir', async () => {
  const store = fakeStore({
    [`orders/public_${UID}_${REQUEST_ID}`]: { orderNumber: 'TINPED41', userId: UID, status: 'pendiente' },
  });
  const { created } = await checkout(draft({ expectedTotal: 1 }), store);
  assert.equal(created.duplicate, true);
  assert.equal(store.commits.length, 0);
});

test('cotización canónica respeta tarifas administradas y deduplica aliases antiguos sin alterar el costo', async () => {
 for (const selectedCity of ['San Lorenzo','San Lorenzo Centro','San Lorenzo Alrededores','Fernando de la Mora']) {
  const store=fakeStore({'settings/shippingRates':{deliveryCities:[{name:'San Lorenzo Centro',price:15000},{name:'San Lorenzo Alrededores',price:20000},{name:'Fernando de la Mora',price:20000}]}});
  const cost=selectedCity==='Fernando de la Mora'?20000:15000;
  await checkout(draft({selectedCity,expectedShippingCost:cost,expectedTotal:100000+cost}),store);
  assert.equal(orderWrite(store).shippingCost,cost);assert.equal(orderWrite(store).total,100000+cost);
 }
});

// La misma regla se aplica en servidor aunque se evada el formulario.
test('nombre de compra y factura física necesitan nombre y apellido', async () => {
  await rejectsWith(checkout(draft({name: 'María'})), 'name_required');
  const store = fakeStore();
  await rejectsWith(checkout(draft({wantsInvoice: true, taxpayerType: 'fisica', razonSocial: 'María', ruc: '1234567-8'}), store), 'razon_social_required');
  assert.equal(store.commits.length, 0);
  const {store: valid} = await checkout(draft({name: 'María González', wantsInvoice: true, taxpayerType: 'fisica', razonSocial: 'María González', ruc: '1234567-8'}));
  assert.equal(orderWrite(valid).invoice.razonSocial, 'María González');
});

function v2CheckoutProduct() {
 return {name:'Fixture v2',price:50000,priceBefore:60000,active:true,stock:999,variantCommerceVersion:2,
 variants:{Color:['Plateado','Dorado'],Talle:['M']},
 variantInventory:[{variant:'Plateado / M',attributes:{Color:'Plateado',Talle:'M'},stock:2,price:70000},
 {variant:'Dorado / M',attributes:{Color:'Dorado',Talle:'M'},stock:null}],
 variantMedia:[{Color:'Plateado',imageUrl:'https://example.invalid/silver.png'},{Color:'Dorado',imageUrl:'https://example.invalid/gold.png'}]};
}
test('v2 checkout uses persisted prices for multiple combinations, legacy selection order and photos',async()=>{
 const p=v2CheckoutProduct();p.variants={Talle:['M'],Color:['Dorado','Plateado']};
 const store=fakeStore({'products/aro_1':p});
 const {created}=await checkout(draft({cartLines:[{id:'aro_1',qty:2,variant:'Plateado / M'},{id:'aro_1',qty:1,variant:'M / Dorado'}],expectedSubtotal:190000,expectedTotal:210000}),store);
 assert.equal(created.order.subtotal,190000);assert.equal(created.order.items[0].price,70000);
 assert.equal(created.order.items[1].price,50000);assert.match(created.order.items[0].imageUrl,/silver/);
 const write=store.commits[0].find(w=>w.path==='products/aro_1');
 const saved=decodeFirestoreFields(write.fields);assert.equal(saved.stock,null);
 assert.equal(saved.variantInventory[0].stock,0);assert.equal(saved.variantInventory[0].price,70000);
 assert.equal(saved.variantInventory[1].stock,null);
});
test('v2 price changed and exhausted selection reject before any commit, valid selection avoids 422',async()=>{
 const p=v2CheckoutProduct(),store=fakeStore({'products/aro_1':p});
 await assert.rejects(checkout(draft({cartLines:[{id:'aro_1',qty:1,variant:'Plateado / M'}],expectedSubtotal:50000,expectedTotal:70000}),store),e=>e.status===422&&e.code==='quote_changed');
 assert.equal(store.commits.length,0);
 p.variantInventory[0].stock=0;
 const exhausted=fakeStore({'products/aro_1':p});
 await assert.rejects(checkout(draft({cartLines:[{id:'aro_1',qty:1,variant:'Plateado / M'}],expectedSubtotal:70000,expectedTotal:90000}),exhausted),e=>e.code==='insufficient_stock');
 assert.equal(exhausted.commits.length,0);
 p.variantInventory[0].stock=1;
 await checkout(draft({cartLines:[{id:'aro_1',qty:1,variant:'M / Plateado'}],expectedSubtotal:70000,expectedTotal:90000}),fakeStore({'products/aro_1':p}));
});

test('un carrito manipulado no compra productos sin precio entero positivo aunque el total coincida',async()=>{
 for(const price of [0,null,'',1.5,'50000',1_000_000_001]){
  const store=fakeStore({'products/aro_1':{name:'Fixture',price,stock:5,active:true}});
  const subtotal=Math.min(50000,Math.round(Number(price))*2);
  await assert.rejects(checkout(draft({expectedSubtotal:subtotal,expectedTotal:subtotal+20000}),store),error=>error.code==='invalid_price');
  assert.equal(store.commits.length,0,String(price));
 }
});

test('catálogo canónico de pagos prevalece sobre mirrors legacy atrasados y exige habilitación',async()=>{
 const onlyTransfer={bank:{id:'bank',kind:'transferencia',enabled:true,title:'Transferencia'}};
 for(const paymentMethodsCatalog of [onlyTransfer,{},[],null]){
  const store=fakeStore({'settings/general':{storeOpen:true,paymentMethods:{efectivo:true,transferencia:true},paymentMethodsCatalog}});
  await assert.rejects(checkout(draft({paymentMethod:'efectivo'}),store),error=>error.code==='payment_unavailable');
  assert.equal(store.commits.length,0);
 }
 const store=fakeStore({'settings/general':{storeOpen:true,paymentMethods:{transferencia:false},paymentMethodsCatalog:onlyTransfer}});
 const {created}=await checkout(draft(),store);
 assert.equal(created.order.paymentStatus,'pendiente');
});

test('PayPal legacy conserva compatibilidad pero no resucita un catálogo explícitamente vacío',async()=>{
 const base={storeOpen:true,paypal:{enabled:true},paymentMethods:{transferencia:true}};
 for(const paymentMethodsCatalog of [{},[],{paypal:{kind:'paypal',enabled:false}}]){
  const store=fakeStore({'settings/general':{...base,paymentMethodsCatalog}});
  await assert.rejects(checkout(draft({paymentMethod:'paypal'}),store),error=>error.code==='payment_unavailable');assert.equal(store.commits.length,0);
 }
 const {created}=await checkout(draft({paymentMethod:'paypal'}),fakeStore({'settings/general':base}));
 assert.equal(created.order.paymentStatus,'pendiente');
});

test('matriz de entrega usa sólo ciudades configuradas; Retiro existente no depende de transportes',async()=>{
 for(const method of ['delivery','encomienda']){
  const rates={deliveryCities:[],encomiendaCities:[]};const store=fakeStore({'settings/shippingRates':rates});
  await assert.rejects(checkout(draft({shippingMethod:method,selectedCity:'Asunción'}),store),error=>error.code==='shipping_invalid');assert.equal(store.commits.length,0);
 }
 const {created}=await checkout(draft({shippingMethod:'retiro',selectedCity:'__retiro__',expectedShippingCost:0,expectedTotal:100000}),fakeStore({'settings/shippingRates':{deliveryCities:[],encomiendaCities:[]}}));
 assert.equal(created.order.shipping.method,'retiro');assert.equal(created.order.shippingCost,0);assert.equal(created.order.paymentStatus,'pendiente');
});

test('tarifa ausente permanece por confirmar y cero explícito sigue siendo envío gratis',async()=>{
 for(const deliveryCost of [undefined,null,'']){
  const store=fakeStore({'settings/shippingRates':{deliveryCities:['Luque'],deliveryCost}});
  const {created}=await checkout(draft({selectedCity:'Luque',expectedShippingCost:0,expectedShippingPending:true,expectedTotal:100000}),store);
  assert.equal(created.order.shippingPending,true);assert.equal(created.order.shippingCost,0);
 }
 const {created}=await checkout(draft({selectedCity:'Luque',expectedShippingCost:0,expectedTotal:100000}),fakeStore({'settings/shippingRates':{deliveryCities:['Luque'],deliveryCost:0}}));
 assert.equal(created.order.shippingPending,false);assert.equal(created.order.shippingCost,0);
});


test('el marcador inicial se confirma en el asiento existente con el pedido, sin agregar I/O ni duplicar el checkout', async () => {
  const old = fakeStore();
  const pending = fakeStore();
  let committedOrder;
  const commit = pending.commit;
  const get = pending.get;
  const env = { TINTIN_PUSH_ENABLED: 'true', TINTIN_INITIAL_ORDER_PUSH_EPOCH: 'fixture_epoch_v1' };
  pending.commit = async (...args) => {
    const result = await commit(...args);
    committedOrder = document('orders/public_' + UID + '_' + REQUEST_ID, orderWrite(pending));
    return result;
  };
  pending.get = async (...args) => committedOrder?.name.endsWith('/' + decodeURIComponent(args[1])) ? committedOrder : get(...args);
  await checkout(draft(), old);
  const first = await checkout(draft(), pending, USER, env);
  const audit = writes => writes.find(record => record.path.startsWith('auditLog/'));
  const firstAudit = decodeFirestoreFields(audit(pending.commits[0]).fields);
  assert.equal(firstAudit.initialOrderPushVersion, 1);
  assert.equal(firstAudit.initialOrderPushEpoch, 'fixture_epoch_v1');
  assert.equal(firstAudit.entityId, first.created.orderId);
  assert.equal(decodeFirestoreFields(audit(old.commits[0]).fields).initialOrderPushVersion, undefined);
  assert.equal(pending.commits[0].length, old.commits[0].length);
  assert.deepEqual(pending.reads, old.reads);
  assert.deepEqual(pending.batchReads, old.batchReads);
  assert.equal(Object.hasOwn(orderWrite(pending), 'initialOrderPushVersion'), false);
  assert.equal((await checkout(draft(), pending, USER, env)).created.duplicate, true);
  assert.equal(pending.commits.length, 1);
});

test('creación de Super Admin no puede fabricar un marcador pasando campos del checkout', async () => {
  const store = fakeStore();
  const env = { TINTIN_PUSH_ENABLED: 'true', TINTIN_INITIAL_ORDER_PUSH_EPOCH: 'fixture_epoch_v1' };
  await createOrderAdmin(env, {
    orderId: 'public_' + UID + '_' + REQUEST_ID, userName: 'Cliente fixture', userId: UID,
    shippingMethod: 'retiro', items: [{ id: 'aro_1', qty: 1 }], source: 'public-checkout',
    initialOrderPushVersion: 1, initialOrderPushEpoch: 'fixture_epoch_v1',
  }, { uid: UID, role: 'superadmin', origin: 'public-checkout' }, {
    ...store, findFirst: async () => null, maxNumber: async () => 0,
  });
  const audit = store.commits[0].find(write => write.path.startsWith('auditLog/'));
  assert.equal(decodeFirestoreFields(audit.fields).initialOrderPushVersion, undefined);
});

test('la recuperación inicial rechaza pausas, rotaciones, altas, datos previos y generaciones inciertas', () => {
  const cut = '2026-12-06T10:00:00.000Z';
  const before = '2026-12-06T09:59:59.000Z';
  const after = '2026-12-06T10:00:01.000Z';
  const options = {
    marker: { initialOrderPushVersion: 1, initialOrderPushEpoch: 'fixture_epoch_v1' }, epoch: 'fixture_epoch_v1',
    committedAt: cut, now: Date.parse(after),
    policy: { epoch: 'fixture_epoch_v1', enabled: true, enabledSince: before }, device: { epoch: 'fixture_epoch_v1', enabled: true, subscriptionActivatedAt: before },
  };
  const check = partial => classifyInitialOrderPushEligibility({ ...options, ...partial });
  assert.equal(check({}), 'eligible');
  assert.equal(check({ marker: {} }), 'outside_rollout');
  assert.equal(check({ epoch: 'fixture_epoch_v2' }), 'outside_rollout');
  assert.equal(check({ committedAt: '' }), 'outside_window');
  assert.equal(check({ now: Date.parse(cut) + 3600000 }), 'outside_window');
  assert.equal(check({ policy: { epoch: 'fixture_epoch_v1', enabled: false, enabledSince: before } }), 'no_eligible_policy');
  assert.equal(check({ policy: { epoch: 'fixture_epoch_v1', enabled: true } }), 'no_eligible_policy');
  assert.equal(check({ policy: { epoch: 'fixture_epoch_v1', enabled: true, enabledSince: after } }), 'no_eligible_policy');
  assert.equal(check({ device: { epoch: 'fixture_epoch_v1', enabled: false, subscriptionActivatedAt: before } }), 'no_eligible_subscription');
  assert.equal(check({ device: { epoch: 'fixture_epoch_v1', enabled: true, subscriptionActivatedAt: cut } }), 'no_eligible_subscription');
  assert.equal(check({ device: { epoch: 'fixture_epoch_v1', enabled: true, subscriptionActivatedAt: after } }), 'no_eligible_subscription');
  assert.equal(check({ device: { epoch: 'fixture_epoch_v1', enabled: true, createdAt: before } }), 'no_eligible_subscription');
});

test('si se pierde el acuse del commit antes del dispatch, el pedido y el marcador siguen juntos', async () => {
  const store = fakeStore();
  const env = { TINTIN_PUSH_ENABLED: 'true', TINTIN_INITIAL_ORDER_PUSH_EPOCH: 'fixture_epoch_v1' };
  const originalCommit = store.commit;
  const originalGet = store.get;
  const orderPath = 'orders/public_' + UID + '_' + REQUEST_ID;
  let committed;
  store.commit = async (...args) => {
    await originalCommit(...args);
    committed = document(orderPath, orderWrite(store));
    throw new Error('simulated_commit_ack_lost');
  };
  store.get = async (...args) => committed && decodeURIComponent(args[1]) === orderPath ? committed : originalGet(...args);
  await assert.rejects(checkout(draft(), store, USER, env), /simulated_commit_ack_lost/);
  const audit = store.commits[0].find(record => record.path.startsWith('auditLog/'));
  const marker = decodeFirestoreFields(audit.fields);
  assert.equal(marker.entityId, orderPath.split('/')[1]);
  assert.equal(marker.initialOrderPushVersion, 1);
  assert.equal((await checkout(draft(), store, USER, env)).created.duplicate, true);
  assert.equal(store.commits.length, 1);
});


test('flag apagado en checkout frío conserva el commit y no consulta ningún recurso de notificación', async () => {
  const old = fakeStore();
  const off = fakeStore();
  await checkout(draft(), old);
  const result = await checkout(draft(), off, USER, {
    TINTIN_PUSH_ENABLED: 'false', TINTIN_INITIAL_ORDER_PUSH_EPOCH: 'fixture_epoch_v1',
  });
  assert.deepEqual(off.reads, old.reads);
  assert.deepEqual(off.batchReads, old.batchReads);
  assert.equal(off.commits.length, 1);
  assert.equal(off.commits[0].length, old.commits[0].length);
  const oldPaths = old.commits[0].map(x => x.path.split('/')[0]);
  assert.deepEqual(off.commits[0].map(x => x.path.split('/')[0]), oldPaths);
  assert.ok(!off.reads.some(path => /pushSettings|PushDevices|pushEvents/.test(path)));
  const audit = decodeFirestoreFields(off.commits[0].find(x => x.path.startsWith('auditLog/')).fields);
  assert.equal(audit.initialOrderPushVersion, undefined);
  assert.equal(audit.initialOrderPushEpoch, undefined);
  assert.equal(result.created.order.total, 120000);
  assert.equal(result.created.order.inventoryState, 'reserved');
  assert.equal(result.created.order.paymentStatus, 'pendiente');
});
