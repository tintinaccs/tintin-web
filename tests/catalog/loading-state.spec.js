const { readFileSync } = require('node:fs');
const { test, expect } = require('@playwright/test');
const { removeFixtureScripts } = require('../../scripts/lib/html-layout-fixture.js');

const catalog = readFileSync('catalogo.html', 'utf8');
const filterModule = catalog.match(/<script type="module">\s*(import \{ sanitizeImageUrl \}[\s\S]*?)<\/script>/)[1];

function fixture(html) {
  const maintenance = '/js/pages/catalog/mantenimiento-catalogo.js';
  const presentation = '/js/pages/collections/presentacion-colecciones.js';
  return removeFixtureScripts(html, { removeModulePreloads: true }).replace('</body>', `
  <script type="module">
    ${filterModule}
    await import(${JSON.stringify(maintenance)});
    await import(${JSON.stringify(presentation)});
    window.fixtureReady = true;
  </script>
</body>`);
}

const products = [
  { id: 'bag', name: 'Bolso beige de prueba', category: 'bolsos', price: 25000, stock: 2 },
  { id: 'watch', name: 'Reloj de prueba', category: 'relojes', price: 30000, stock: 2 },
];

async function openCatalog(page, html = catalog) {
  await page.route('https://**', route => route.abort());
  await page.route('**/catalogo', route => route.fulfill({ contentType: 'text/html', body: fixture(html) }));
  await page.clock.install();
  await page.goto('/catalogo', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.fixtureReady);
}

test('buscar durante la carga conserva el estado y aplica la consulta al recibir productos', async ({ page }) => {
  await openCatalog(page);
  await page.clock.runFor(1000);
  const grid = page.locator('#cat-grid');
  await expect(grid).toHaveAttribute('aria-busy', 'true');

  await page.locator('#cat-search').fill('reloj');
  await page.clock.runFor(250);
  await expect(grid).toHaveAttribute('aria-busy', 'true');
  await expect(grid.locator('.cat-empty')).toHaveCount(0);
  await expect(page.locator('#cat-count')).toContainText('Cargando');

  await page.evaluate(products => {
    window.dispatchEvent(new CustomEvent('tintin:products-loaded', { detail: { products } }));
  }, products);

  await expect(grid).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#cat-count')).toHaveText('1 producto');
  await expect(grid.locator('[data-product-id]')).toHaveAttribute('data-product-id', 'watch');
});

test('editar filtros conserva el mismo reintento después de un error de catálogo', async ({ page }) => {
  await openCatalog(page);
  await page.evaluate(() => {
    window.TintinProductsStore = {
      loadAll() {
        window.dispatchEvent(new Event('tintin:products-error'));
        throw new Error('Catálogo sin conexión en la prueba');
      },
    };
    window.dispatchEvent(new Event('tintin:products-error'));
  });
  await page.clock.runFor(10000);

  const retry = page.getByRole('button', { name: 'Reintentar', exact: true });
  await expect(retry).toBeVisible();
  const originalRetry = await retry.elementHandle();
  await page.locator('#cat-search').fill('reloj');
  await page.clock.runFor(250);
  expect(await originalRetry.evaluate(button => button.isConnected)).toBe(true);

  await retry.press('Enter');
  await expect(retry).toBeEnabled();
  await page.clock.runFor(10000);
  expect(await originalRetry.evaluate(button => button.isConnected)).toBe(true);

  await page.evaluate(products => {
    window.TintinProductsStore.loadAll = () => {
      window.dispatchEvent(new CustomEvent('tintin:products-loaded', { detail: { products } }));
    };
  }, products);
  await retry.press('Enter');
  await expect(retry).toHaveCount(0);
  await expect(page.locator('#cat-grid [data-product-id]')).toHaveAttribute('data-product-id', 'watch');
});

test('las tarjetas iniciales no muestran un total de cero mientras se carga el catálogo', async ({ page }) => {
  const { renderCatalogHtml } = await import('../../cloudflare/catalogo-publico-seo.mjs');
  const { html } = renderCatalogHtml(catalog, new URL('https://tintinaccs.com/catalogo'), { products, collections: [] });
  await openCatalog(page, html);
  const count = page.locator('#count-todos');
  await expect(page.locator('.cat-filter-option[data-cat="relojes"]')).toHaveCount(1);
  await expect(page.locator('#cat-grid [data-product-id]')).toHaveCount(2);
  await expect(count).toHaveText('2');

  await page.evaluate(products => {
    window.PRODUCTS = products;
    window.dispatchEvent(new CustomEvent('tintin:products-loaded', { detail: { products } }));
  }, products);
  await expect(count).toHaveText('2');
});
