'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const htmlFiles = fs.readdirSync(root)
  .filter(file => file.endsWith('.html'))
  // Search Console sirve este archivo estático sin cargar el loader.
  .filter(file => !/^google[a-f0-9]+\.html$/i.test(file));
const moduleFiles = fs.readdirSync(path.join(root, 'js'))
  .filter(file => file.endsWith('.js'))
  .map(file => `js/${file}`);

const loader = read('js/cargador-pagina.js');
const loaderVersion = read('scripts/sincronizar-inicio-navegacion-publica.js').match(/const LOADER_VERSION = '([^']+)'/)?.[1] || '';
const firebase = read('js/core/firebase/firebase.js');
const storeGate = read('js/core/store-gate/nucleo-control-tienda.js');
const storeGateRuntime = read('js/core/store-gate/control-tienda.js');
const activity = read('js/analytics/actividad-sitio.js');
const analytics = read('js/analytics/analitica.js');
const images = read('js/components/images/imagenes.js');
const publicSettings = read('js/core/store/configuracion-publica.js');
const products = read('js/core/store/estado-productos.js');
const collections = (read('js/pages/collections/estado-colecciones.js') + '\n' + read('js/pages/collections/datos-publicos-colecciones.js'));
const siteContent = read('js/core/store/contenido-sitio.js');
const index = read('index.html');
const allRuntime = [...htmlFiles, ...moduleFiles].map(read).join('\n');

const checks = [
  [
    'GitHub Pages redirige al origen público antes de inicializar la aplicación',
    loader.indexOf("window.location.hostname === 'tintinaccs.github.io'") <
      loader.indexOf('if (window.TintinLoader) return') &&
      loader.includes("'https://tintinaccs.com'") &&
      loader.includes('window.location.replace(')
  ],
  [
    'El origen público nunca se trata como host técnico',
    !loader.includes('technicalCloudflareHost') &&
      !loader.includes('window.TintinAbortAppBootstrap') &&
      !firebase.includes('TECHNICAL_CLOUDFLARE_HOST') &&
      !firebase.includes('APP_BOOT_ABORTED')
  ],
  [
    'App Check Enterprise deja que el SDK administre el token y su refresco',
    firebase.includes("6LdhrGAtAAAAAIPJJ2nTT9300Vor--Wlq0PRCP9m") &&
      firebase.includes('ReCaptchaEnterpriseProvider') &&
      firebase.includes('new ReCaptchaEnterpriseProvider(FIREBASE_APP_CHECK_SITE_KEY)') &&
      !firebase.includes('ReCaptchaV3Provider') &&
      firebase.includes('isTokenAutoRefreshEnabled: true') &&
      firebase.includes('getAppCheckToken(sharedAppCheck.appCheck, false)') &&
      !firebase.includes('setTokenAutoRefreshEnabled(appCheck, true)')
  ],
  [
    'El estado público marca App Check activo después de inicializar el SDK',
    firebase.indexOf("window.TintinAppCheckStatus = 'enabled'") >
      firebase.indexOf('initializeAppCheck')
  ],
  [
    'El control de tienda resuelve el gate público sin esperar App Check',
    storeGate.includes("fetch('/api/public-catalog?resource=storeGate'") &&
      storeGate.includes("cache: fresh ? 'no-store' : 'default'") &&
      !storeGate.includes('if (!await appCheckReady)') &&
      storeGateRuntime.includes('void retryConnection({ fresh: false })') &&
      storeGateRuntime.includes('const appCheckAvailable = await Promise.resolve(appCheckReady)') &&
      storeGateRuntime.indexOf('void retryConnection({ fresh: false })') <
        storeGateRuntime.indexOf('const appCheckAvailable = await') &&
      storeGateRuntime.indexOf('const appCheckAvailable = await') <
        storeGateRuntime.indexOf('onSnapshot(')
  ],
  [
    'Una falla transitoria usa un solo modo consulta, nunca otra ventana modal',
    storeGateRuntime.includes("publishState('degraded')") &&
      loader.includes("state === 'allowed' || state === 'degraded'") &&
      storeGate.includes("classList.add('tt-store-gate-degraded')") &&
      storeGate.includes('tt-store-gate-network-notice') &&
      loader.includes('__TintinEmergencyDegradedGuardBound')
  ],
  [
    'El modo consulta bloquea únicamente el paso crítico de compra',
    storeGate.includes('a[href*="checkout"]') &&
      storeGate.includes('.tt-cart-checkout-btn') &&
      storeGate.includes('__TintinStoreGateDegradedGuardBound')
  ],
  [
    'La presencia no escribe sin App Check',
    activity.includes('const appCheckAvailable = await appCheckReady') &&
      (
        activity.includes('window.TINTIN_ENABLE_PUBLIC_ACTIVITY === true &&\n  appCheckAvailable') ||
        activity.includes('window.TINTIN_ENABLE_PUBLIC_ACTIVITY !== true || !appCheckAvailable')
      )
  ],
  [
    'La presencia corta los reintentos ante rechazos permanentes',
    activity.includes('PERMANENT_WRITE_ERROR_CODES') &&
      activity.includes('stopAfterPermanentWriteError') &&
      activity.includes("stopAfterPermanentWriteError(error, 'actualizar la presencia')") &&
      activity.includes('analyticsWritable = false') &&
      activity.includes('stopActivity();') &&
      activity.includes('permanentWriteErrorCode')
  ],
  [
    'Los lectores públicos no encadenan errores si App Check falla',
    analytics.includes('if (!await appCheckReady)') &&
      images.includes('if (!await appCheckReady)') &&
      publicSettings.includes('appCheckReady.then(ready =>') &&
      products.includes('if (!deps || !await deps.appCheckReady)') && products.includes('loadProductRealtimeDependencies') &&
      // Colecciones públicas llegan por la API edge cacheada y no abren
      // Firestore desde el navegador; por eso no necesitan encadenar App Check.
      collections.includes("fetchPublicCatalogResource('collections')") &&
      !collections.includes("listPublicCollectionRest('collections'") &&
      siteContent.includes('appCheckReady.then(ready =>')
  ],
  [
    'Todos los consumidores usan una sola versión de Firebase',
    !allRuntime.includes('firebase.js?v=tintin-20260716-cloudinary-fix-1-brand-runtime-20261004-1') &&
      !allRuntime.includes('firebase.js?v=tintin-20260903-app-check-singleton-5') &&
      allRuntime.includes('firebase.js?v=tintin-20261017-domain-cutover-1')
  ],
  [
      'Todas las páginas fuerzan el loader corregido',
      Boolean(loaderVersion) &&
      htmlFiles.every(file =>
        read(file).includes(`cargador-pagina.js?v=${loaderVersion}`)
      )
  ],
  [
    'La portada no precarga dos veces la hoja principal',
    !/<link[^>]+rel=["']preload["'][^>]+href=["']styles\.css/i.test(index)
  ]
];

let failures = 0;
for (const [label, ok] of checks) {
  console.log(`${ok ? 'OK' : 'FALTA'} — ${label}`);
  if (!ok) failures += 1;
}

if (failures) {
  console.error(`\nAuditoría de arranque App Check: ${failures} fallo(s).`);
  process.exit(1);
}

console.log('\nAuditoría de arranque App Check completada correctamente.');
