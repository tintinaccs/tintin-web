'use strict';

const { test, expect } = require('@playwright/test');

// El overlay puede indicar el arranque; la lectura del HTML y los enlaces
// disponibles no esperan el logo ni una importación decorativa del shell.
test('TintinLoader.beginWait() retiene el ocultamiento hasta endWait()', async ({ page }) => {
  // Catálogo se conserva también en la versión de producción anterior; las
  // rutas institucionales limpias se validan en el entorno Pages del PR.
  await page.goto('/catalogo.html', { waitUntil: 'domcontentloaded' });
  // Aislamos el ciclo explícito que se prueba. El montaje inicial del shell
  // mantiene su propia espera legítima hasta terminar encabezado y superficies;
  // mezclarla con este `show()` haría que un solo `endWait()` pareciera no
  // liberar el loader aunque pertenezca a otro ciclo.
  await page.waitForSelector('body.tt-public-shell-mounted');

  const result = await page.evaluate(async () => {
    for (let i = 0; i < 50 && !window.TintinLoader; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (!window.TintinLoader) return { error: 'TintinLoader nunca se definió' };

    window.TintinLoader.show();
    window.TintinLoader.beginWait();
    window.TintinLoader.ready();

    const loaderEl = () => document.getElementById('tt-loader');
    const isHidden = () => {
      const node = loaderEl();
      return !node || getComputedStyle(node).display === 'none' || node.classList.contains('tt-out');
    };

    await new Promise(resolve => setTimeout(resolve, 500));
    const stillVisibleWithPendingWait = !isHidden();

    window.TintinLoader.endWait();
    // El shell global conserva una presencia mínima de 1s incluso en caché;
    // liberamos la espera y comprobamos que se retire después de ese umbral.
    await new Promise(resolve => setTimeout(resolve, 1200));
    const hiddenAfterEndWait = isHidden();

    return { stillVisibleWithPendingWait, hiddenAfterEndWait };
  });

  expect(result.error, result.error).toBeUndefined();
  expect(result.stillVisibleWithPendingWait, 'el loader no debe ocultarse mientras hay un beginWait() pendiente').toBe(true);
  expect(result.hiddenAfterEndWait, 'el loader debe ocultarse una vez que endWait() libera la espera').toBe(true);
});

test('las rutas limpias institucionales conservan el mismo loader global', async ({ page }) => {
  await page.addInitScript(() => { window.TT_DISABLE_STORE_GATE = true; });

  // Este contrato requiere Cloudflare Pages Functions (el servidor estático
  // local no transforma /about a about.html). El job de preview debe marcar
  // explícitamente que usa Pages Functions para activarlo.
  test.skip(!process.env.TT_PAGES_FUNCTIONS_PREVIEW, 'requiere preview Cloudflare Pages Functions del cambio');
  for (const route of ['/about', '/contact', '/envios', '/preguntas-frecuentes', '/terminos', '/privacidad']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tt-loader', { state: 'attached', timeout: 5000 });
    const state = await page.evaluate(() => {
      const loader = document.getElementById('tt-loader');
      return {
        loaderPresent: Boolean(loader),
        loaderVisible: Boolean(loader) && getComputedStyle(loader).display !== 'none' && !loader.classList.contains('tt-out'),
        shellMounted: document.body.classList.contains('tt-public-shell-mounted'),
      };
    });
    expect(state.loaderPresent, `${route} debe usar el loader global`).toBe(true);
    await expect(page.locator('h1').first(), `${route} debe mostrar contenido real`).toBeVisible();
  }
});

test('una importación lenta del shell no bloquea el contenido ni impide que monte después', async ({ page }) => {
  await page.addInitScript(() => { window.TT_DISABLE_STORE_GATE = true; });
  let releaseEntry;
  const entryGate = new Promise(resolve => { releaseEntry = resolve; });
  let markEntryRequested;
  const entryRequested = new Promise(resolve => { markEntryRequested = resolve; });

  await page.route('**/js/components/navigation/entrada-navegacion-publica.js*', async route => {
    markEntryRequested();
    await entryGate;
    await route.continue();
  });

  // commit no espera los módulos diferidos. Conservá el bloqueo hasta
  // verificar que el catálogo ya se puede leer sin el controlador.
  try {
    await page.goto('/catalogo.html', { waitUntil: 'commit' });
    await entryRequested;
    await expect(page.locator('#tt-loader')).toBeAttached();
    await expect(page.locator('#tt-loader')).toBeHidden({ timeout: 3000 });
    await expect(page.locator('#cat-titulo')).toBeVisible();
    await expect(page.locator('body')).not.toHaveClass(/tt-public-shell-mounted/);
    releaseEntry();
    await expect(page.locator('body')).toHaveClass(/tt-public-shell-mounted/);
    await expect(page.locator('html')).toHaveAttribute('data-tt-modular-surfaces-ready', '1');
  } finally { releaseEntry(); }
});

test('una imagen de marca pendiente no mantiene el overlay encima del contenido', async ({ page }) => {
  await page.addInitScript(() => {
    window.TT_DISABLE_STORE_GATE = true;
  });

  let releaseLogo;
  const logoGate = new Promise(resolve => { releaseLogo = resolve; });
  let markLogoRequested;
  const logoRequested = new Promise(resolve => { markLogoRequested = resolve; });
  // Chromium puede compartir imágenes SVG decodificadas entre los contextos
  // del runner. Un recurso exclusivo de este intento obliga a probar un logo
  // realmente pendiente, sin confundir una imagen ya usable con red pendiente.
  const fs = require('node:fs');
  const logoName = `tintin-loader-brand-${require('node:crypto').randomUUID()}.svg`;
  const loaderSource = fs.readFileSync('js/cargador-pagina.js', 'utf8')
    .replace('assets-tintin/images/general/tintin-loader-brand.svg', `assets-tintin/images/general/${logoName}`);
  await page.route('**/js/cargador-pagina.js*', route => route.fulfill({ contentType: 'text/javascript', body: loaderSource }));
  await page.route(`**/assets-tintin/images/general/${logoName}*`, async route => {
    markLogoRequested();
    await logoGate;
    await route.fulfill({ contentType: 'image/svg+xml', body: fs.readFileSync('assets-tintin/images/general/tintin-loader-brand.svg', 'utf8') });
  });
  // La configuración visual puede reemplazar el SVG por la marca PNG.
  // Ambas respuestas quedan pendientes: se prueba la imagen efectivamente usada.
  await page.route('**/assets-tintin/images/general/logo.png*', async route => {
    markLogoRequested();
    await logoGate;
    await route.fulfill({ contentType: 'image/png', body: fs.readFileSync('assets-tintin/images/general/logo.png') });
  });

  try {
    await page.goto('/about.html', { waitUntil: 'commit' });
    await logoRequested;
    await expect(page.locator('#tt-loader-logo')).toBeAttached();
    await expect(page.locator('#tt-loader')).toBeHidden({ timeout: 3000 });
    await expect(page.locator('h1').first()).toBeVisible();
    releaseLogo();
    await expect(page.locator('body')).toHaveClass(/tt-public-shell-mounted/);
  } finally { releaseLogo(); }
});

test('un enlace limpio /product conserva el nombre para el loader siguiente', async ({ page }) => {
  await page.addInitScript(() => {
    window.TT_DISABLE_STORE_GATE = true;
  });
  await page.goto('/catalogo.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => window.__TintinCleanProductLoaderLabelsBound === true,
    null,
    { timeout: 5000 }
  );

  const stored = await page.evaluate(() => {
    sessionStorage.removeItem('tt_next_loader_label');

    const anchor = document.createElement('a');
    anchor.href = '/product?id=producto-prueba';
    anchor.textContent = 'Reloj Aurora';
    anchor.addEventListener('click', event => event.preventDefault());
    document.body.appendChild(anchor);
    anchor.click();

    const raw = sessionStorage.getItem('tt_next_loader_label');
    anchor.remove();
    return raw ? JSON.parse(raw) : null;
  });

  expect(stored?.name).toBe('Reloj Aurora');
  expect(typeof stored?.ts).toBe('number');
});
