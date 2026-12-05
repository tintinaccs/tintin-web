#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n?/g, '\n');

const failures = [];
const checks = [];

function check(name, condition, detail) {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

const pageLoader = read('js/cargador-pagina.js');
const gateCore = read('js/core/store-gate/nucleo-control-tienda.js');
const gateRuntime = read('js/core/store-gate/control-tienda.js');
const adminSync = read('js/admin/settings/control-tienda-admin.js');
const adminApp = read('js/admin/admin-app.js');
const authNav = read('js/core/auth/navegacion-autenticacion.js');
const uiQuality = read('js/quality/calidad-interfaz.js');
const pageAudit = read('js/quality/correccion-auditoria-pagina.js');
const rules = read('firestore.rules');
const checkout = read('checkout.html');
const restFallback = read('js/core/firebase/respaldo-rest-firestore.js');
const privateQueryStart = restFallback.indexOf('export async function runAuthenticatedQueryRest');
const publicRestFallback = privateQueryStart < 0 ? restFallback : restFallback.slice(0, privateQueryStart);
const privateRestQuery = privateQueryStart < 0 ? '' : restFallback.slice(privateQueryStart);
const productsStore = read('js/core/store/estado-productos.js');
const collectionsStore = (read('js/pages/collections/estado-colecciones.js') + '\n' + read('js/pages/collections/datos-publicos-colecciones.js'));

check(
  'Bloqueo síncrono antes del body',
  pageLoader.includes("classList.add('tt-store-gate-pending')"),
  'cargador-pagina.js debe ocultar páginas públicas antes de cargar Firebase'
);
check(
  'Fallback si falla el módulo',
  pageLoader.includes('showEmergencyStoreGate') &&
    pageLoader.includes('STORE_GATE_TIMEOUT_MS') &&
    pageLoader.includes("state: 'degraded', source: 'startup-timeout'"),
  'debe liberar un modo consulta estable si el módulo o Firebase no responden'
);
check(
  'El tope de espera da margen real a redes o equipos lentos',
  pageLoader.includes('const STORE_GATE_TIMEOUT_MS = 9000') &&
    pageLoader.includes('const SAFETY_MS = 11000'),
  'un tope demasiado corto (4.5-5.2s) bloquea la tienda igual cuando la conexión es lenta pero funciona'
);
check(
  'Runtime diferido hasta permitir acceso',
  pageLoader.includes("if (state === 'allowed' || state === 'degraded')") &&
    pageLoader.includes('function bootPublicRuntime()') &&
    pageLoader.includes('function bootPageRuntime()') &&
    pageLoader.includes('if (!storeGateRequired) bootPageRuntime();'),
  'las páginas públicas no deben iniciar módulos visuales antes de resolver el gate'
);
check(
  'Runtime público sin observadores globales duplicados',
  /function bootPublicRuntime\(\) \{[\s\S]*?window\.setTimeout\(bootPublicRuntime, 0\)/.test(pageLoader) &&
    !/function bootPublicRuntime\(\) \{[\s\S]*?bootGlobalQuality\(\)[\s\S]*?\n  \}/.test(pageLoader) &&
    /function bootPublicRuntime\(\) \{[\s\S]*?bootScrollReveal\(\)[\s\S]*?bootImagePerformance\(\)[\s\S]*?\n  \}/.test(pageLoader),
  'page-loader debe ser el único dueño del reveal y la optimización de imágenes'
);
check(
  'Loader se retira ante cierre o indisponibilidad',
  pageLoader.includes("const state = event?.detail?.state || 'unavailable'") &&
    pageLoader.includes("state === 'allowed' || state === 'degraded'") &&
    pageLoader.includes('contentReady = true;\n        logoReady = true;\n        hideNow();'),
  'el aviso final no puede quedar tapado esperando page-ready'
);
check(
  'Indisponibilidad sin ventanas alternantes',
  gateRuntime.includes("publishState('degraded')") &&
    gateCore.includes("classList.add('tt-store-gate-degraded')") &&
    gateCore.includes('tt-store-gate-network-notice') &&
    gateCore.includes('__TintinStoreGateDegradedGuardBound'),
  'una falla de red debe conservar la página visible y bloquear solo el checkout'
);
check(
  'Auth nav no duplica módulos globales',
  !/import\s+['"].*(?:ui-quality|header-dropdown-fix|header-account-mobile-fix|header-scroll-hide|scroll-reveal-global)/.test(authNav),
  'cargador-pagina.js debe ser el único dueño del arranque global'
);
check(
  'Sin observadores globales de interfaz',
  !uiQuality.includes('MutationObserver') && !pageAudit.includes('MutationObserver'),
  'la interfaz debe refrescarse por eventos finitos, no vigilar todo el documento'
);
check(
  'Guard del overlay observa solo hijos directos',
  gateCore.includes("guardObserver.observe(document.body, { childList: true });") &&
    !gateCore.includes('subtree: true'),
  'el guard no debe observar los atributos que él mismo modifica'
);
check(
  'Bypass limitado a localhost',
  pageLoader.includes('isLocalDevelopment') &&
    pageLoader.includes('window.TT_DISABLE_STORE_GATE === true'),
  'producción no debe aceptar un bypass desde la consola'
);
check(
  'Login y admin tienen guard propio',
  pageLoader.includes("path.endsWith('/login.html')") &&
    pageLoader.includes("path.endsWith('/admin.html')"),
  'solo esas páginas se excluyen del guard automático'
);
check(
  'Antimanipulación visual',
  gateCore.includes('MutationObserver') &&
    gateCore.includes('node.inert = true') &&
    gateCore.includes('tt-store-gate-blocked'),
  'quitar el aviso no debe habilitar el contenido de abajo'
);
check(
  'Botón de iniciar sesión identificable',
  gateCore.includes("const LOGIN_CONTROL_ID = 'tt-store-gate-login'") &&
    gateCore.includes('id="${LOGIN_CONTROL_ID}"'),
  'el aviso cerrado debe incluir un control exclusivo para iniciar sesión'
);
check(
  'Botón de iniciar sesión fuerza navegación en captura',
  gateCore.includes('window.location.assign(destination)') &&
    gateCore.includes('node?.id === LOGIN_CONTROL_ID') &&
    gateCore.includes('goToLogin(event, control.href || buildLoginUrl())') &&
    gateCore.includes("window.addEventListener(\n    'click'"),
  'el acceso debe interceptarse antes de los manejadores generales de la página'
);
check(
  'URL de login conserva la carpeta del sitio',
  gateCore.includes("new URL(`${appDirectory}login.html`, window.location.origin)") &&
    gateCore.includes("loginUrl.searchParams.set('from', currentRelativeLocation())"),
  'debe funcionar dentro de /tintin-web/ y en dominio propio'
);
check(
  'Overlay conserva interacción',
  gateCore.includes('overlay.inert = false') &&
    gateCore.includes("overlay.style.pointerEvents = 'auto'"),
  'el bloqueo del fondo no debe bloquear los botones del aviso'
);
check(
  'Documento público mínimo',
  gateCore.includes("doc(db, 'settings', 'storeGate')") &&
    gateRuntime.includes("doc(db, 'settings', 'storeGate')"),
  'el gate debe usar settings/storeGate como fuente principal'
);
check(
  'Comprobación temprana compatible sin falso cierre',
  pageLoader.includes('function bootEarlyStoreGateFallback()') &&
    pageLoader.includes("payload?.fields?.storeOpen?.booleanValue !== true") &&
    pageLoader.includes("source: 'public-rest-fallback'"),
  'solo storeOpen=true explícito puede retirar la espera si Firebase o reCAPTCHA tardan'
);
check(
  'Estado abierto recuperable si el navegador bloquea el canal normal',
  gateCore.includes('getStoreAccessConfigFromRest') &&
    gateRuntime.includes('getStoreAccessConfigFromRest({ fresh })') &&
    gateRuntime.includes('restConfigResolved = true'),
  'el mismo settings/storeGate público debe poder comprobarse sin mostrar un cierre falso'
);
check(
  'Catálogo y colecciones tienen lectura pública compatible',
  productsStore.includes("fetchPublicCatalogResource('products')") &&
    collectionsStore.includes("fetchPublicCatalogResource('collections')") &&
    productsStore.includes('readStaleCached') &&
    collectionsStore.includes('readStaleCached') &&
    !productsStore.includes("listPublicCollectionRest('products'") &&
    !collectionsStore.includes("listPublicCollectionRest('collections'"),
  'bloquear reCAPTCHA o el canal de Firestore debe conservar caché local/stale sin abrir lecturas masivas desde el navegador'
);
check(
  'Respaldo REST es estrictamente de solo lectura',
  publicRestFallback.includes("method: 'GET'") &&
    !/\b(?:POST|PUT|PATCH|DELETE)\b/.test(publicRestFallback) &&
    restFallback.includes('REQUEST_TIMEOUT_MS'),
  'la recuperación no debe permitir escrituras ni quedar esperando indefinidamente'
);
check(
  'El único POST privado consulta runQuery autenticado y no admite escrituras',
  (restFallback.match(/method:\s*['"]POST['"]/g) || []).length === 1 &&
    privateRestQuery.includes('fetch(`${BASE_URL}:runQuery?key=') &&
    privateRestQuery.includes('if (!idToken || !appCheckToken)') &&
    privateRestQuery.includes('authorization:`Bearer ${idToken}`') &&
    privateRestQuery.includes("'X-Firebase-AppCheck':appCheckToken") &&
    privateRestQuery.includes('JSON.stringify({structuredQuery, ...(readTime ? {readTime} : {})})') &&
    !/\b(?:PUT|PATCH|DELETE)\b|:commit|:batchWrite/.test(restFallback),
  'runQuery usa POST para leer con ID token, App Check y Rules; el respaldo público conserva exclusivamente GET'
);
check(
  'Sin apertura por error',
  gateCore.includes('raw.storeOpen === true') &&
    gateCore.includes("__storeConfigStatus !== 'ok'"),
  'solo true explícito y una lectura válida pueden abrir la tienda'
);
check(
  'Checkout comparte el formato validado del control global',
  checkout.includes('normalizeStoreAccessConfig') &&
    checkout.includes("storeCfg = normalizeStoreAccessConfig(cfg, 'ok')") &&
    checkout.includes('renderStoreClosedOverlay(storeCfg)'),
  'settings/general no debe confundirse con una lectura fallida ni crear un aviso falso'
);
check(
  'Super Admin por correo real',
  gateCore.includes('SUPER_ADMIN.toLowerCase()') &&
    !gateCore.includes("role === 'superadmin'"),
  'no se debe confiar únicamente en un rol guardado'
);
check(
  'Sincronización del panel',
  adminSync.includes("doc(db, 'settings', 'storeGate')") &&
    adminSync.includes('setDoc(STORE_GATE_REF'),
  'el switch debe publicar el documento mínimo'
);
check(
  'Sin cierre temporal al abrir el panel',
  adminSync.includes('generalResolved') &&
    adminSync.includes('gateResolved') &&
    adminSync.includes('!latestGeneral.exists') &&
    adminSync.includes('generalReadError') &&
    adminSync.includes('gateReadError'),
  'el panel no debe publicar storeOpen:false mientras Firestore todavía está cargando o una lectura falló'
);
check(
  'Selección local protegida hasta guardar',
  adminSync.includes('localStoreDraft') &&
    adminSync.includes("dom.checkbox.addEventListener('change'") &&
    adminSync.includes('renderLocalDraft()') &&
    adminSync.includes('reconcileLocalDraft()'),
  'los snapshots no deben reemplazar la selección abierta/cerrada antes de guardar'
);
check(
  'Guardado disponible si falla solo storeGate',
  adminSync.includes('dom.saveBtn.disabled = false;') &&
    adminSync.includes("'No se pudo comprobar settings/storeGate. El botón Guardar sigue disponible"),
  'una falla secundaria de comprobación no debe bloquear Guardar toda la configuración'
);
check(
  'Guardado atómico del estado de tienda',
  adminApp.includes('settingsBatch.set(generalRef') &&
    adminApp.includes('settingsBatch.set(storeGateRef') &&
    adminApp.includes('await withAdminSiteChange(async () => settingsBatch.commit());'),
  'settings/general y settings/storeGate deben cambiar juntos para no bloquear productos por una sincronización incompleta'
);
check(
  'Estado administrativo coherente con las reglas',
  adminApp.includes('const storeOpen = d.storeOpen === true;') &&
    adminApp.includes('tiendaActiva:    willBeOpen'),
  'el panel debe exigir true explícito y mantener consistente el campo legado'
);

check(
  'Regla pública mínima',
  /match\s+\/settings\/storeGate\s*\{[\s\S]*?allow read:\s*if true;/.test(rules),
  'solo storeGate puede leerse para decidir el acceso'
);
check(
  'Configuración completa cerrada',
  /match\s+\/settings\/general\s*\{[\s\S]*?allow read:\s*if isStoreOpenOrAllowed\(\);/.test(rules),
  'settings/general no debe seguir público cuando la tienda cierra'
);
const productReads = rules.match(/match\s+\/products\/\{productId\}\s*\{([\s\S]*?)allow create:/)?.[1] || '';
check(
  'Productos cerrados',
  /allow get:\s*if \(isStoreOpenOrAllowed\(\) &&\s*resource\.data\.get\('active', true\) != false &&\s*resource\.data\.get\('publicationStatus', 'active'\) == 'active'\) \|\| canReadProductDrafts\(\);/.test(productReads) &&
    /allow list:\s*if isSuperAdmin\(\) \|\|\s*\(\s*request\.query\.limit != null &&\s*request\.query\.limit <= 1000 &&\s*\(\(isStoreOpenOrAllowed\(\) && resource\.data\.active == true &&\s*resource\.data\.publicationStatus == 'active'\) \|\| canReadProductDrafts\(\)\)\s*\);/.test(productReads),
  'lecturas públicas deben exigir tienda abierta, producto publicado/activo y listado acotado; borradores sólo mediante el permiso staff'
);
check(
  'Colecciones cerradas',
  /match\s+\/collections\/\{collectionId\}\s*\{[\s\S]*?allow get:\s*if isStoreOpenOrAllowed\(\);[\s\S]*?request\.query\.limit <= 200/.test(rules),
  'colecciones deben exigir tienda abierta y limitar los listados públicos'
);
check(
  'Contenido cerrado',
  /match\s+\/site_content\/\{pageId\}\s*\{[\s\S]*?allow get:\s*if isStoreOpenOrAllowed\(\);[\s\S]*?allow list:\s*if isSuperAdmin\(\);/.test(rules),
  'contenido público debe exigir tienda abierta y su listado quedar reservado'
);
check(
  'Carrito cerrado',
  /match\s+\/cart\/\{itemId\}\s*\{[\s\S]*?isStoreOpenOrAllowed\(\);/.test(rules),
  'el carrito remoto debe quedar bloqueado'
);
check(
  'Pedidos cerrados para público y staff; alta manual exclusiva de Super Admin',
  /match\s+\/orders\/\{orderId\}[\s\S]*?allow create:\s*if isSuperAdmin\(\);/.test(rules) &&
    !rules.includes('allow create: if sparkOrderCreateValid(orderId);'),
  'El checkout sigue server-side; solo Super Admin puede crear manualmente desde el panel privado'
);
check(
  'Sin lectura pública vieja',
  !/match\s+\/(?:products|collections)\/\{[^}]+\}\s*\{\s*allow read:\s*if true;/.test(rules),
  'no debe quedar allow read: if true en productos/colecciones'
);

const htmlFiles = fs
  .readdirSync(ROOT)
  .filter(file => file.toLowerCase().endsWith('.html'))
  // Google Search Console sirve este archivo de verificación sin runtime;
  // no es una ruta de la aplicación que deba pasar por el store gate.
  .filter(file => !/^google[a-f0-9]+\.html$/i.test(file));

htmlFiles.forEach(file => {
  const html = read(file);
  const loaderIndex = html.indexOf('js/cargador-pagina.js');
  const headEndIndex = html.toLowerCase().indexOf('</head>');
  check(
    `Loader global en ${file}`,
    loaderIndex >= 0 && headEndIndex >= 0 && loaderIndex < headEndIndex,
    'toda ruta HTML debe iniciar el control desde el head'
  );
  check(
    `Sin bypass en ${file}`,
    !/TT_DISABLE_STORE_GATE\s*=\s*true/.test(html),
    'ninguna página publicada debe apagar el cierre global'
  );
});

checks.forEach(item => {
  console.log(`${item.ok ? '✓' : '✗'} ${item.name}`);
});

console.log(`\nResultado: ${checks.length - failures.length}/${checks.length} comprobaciones correctas.`);

if (failures.length) {
  console.error('\nFALLAS:');
  failures.forEach(failure => console.error(`- ${failure}`));
  process.exit(1);
}

console.log('Paso 1: cierre total verificado a nivel de archivos.');
