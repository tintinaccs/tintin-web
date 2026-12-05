const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

test('un scroll largo sólo avisa cambios reales de tamaño en navegación móvil', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent('<nav id="tt-tabbar"></nav><main style="height:8000px">Artículos</main>');
  await page.evaluate(() => {
    window.changes = [];
    document.querySelector('nav').addEventListener('tintin:mobile-nav-size-change', e => changes.push(e.detail.compact));
  });
  await page.addScriptTag({ content: fs.readFileSync('js/components/navigation/movil/navegacion-compacta-movil.js', 'utf8') });
  await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    for (let y = 80; y < 1600; y += 32) { scrollTo(0, y); await frame(); }
    window.dispatchEvent(new CustomEvent('tintin:surface-change', { detail: { surface: 'collections' } }));
    await frame();
  });
  expect(await page.evaluate(() => changes)).toEqual([true, false]);
  await expect(page.locator('nav')).toHaveAttribute('data-tt-compact', 'false');
});

for (const width of [768, 1024, 1366, 1920]) test(`encabezado responde a foco y panel a ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.setContent('<header id="tt-header-desktop-tablet" style="position:fixed"><button>Buscá</button></header><main style="height:4000px">Artículos</main>');
  await page.addScriptTag({ content: fs.readFileSync('js/components/navigation/compartido/ocultar-encabezado-al-desplazar.js', 'utf8') });
  const header = page.locator('header');
  await page.evaluate(() => scrollTo(0, 1200));
  await expect(header).toHaveClass(/tt-header-hidden-desktop/);
  await page.locator('button').focus();
  await expect(header).not.toHaveClass(/tt-header-hidden-desktop/);
  await page.locator('button').blur();
  await page.evaluate(() => scrollTo(0, 1600));
  await expect(header).toHaveClass(/tt-header-hidden-desktop/);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('tintin:surface-change', { detail: { surface: 'search' } })));
  await expect(header).not.toHaveClass(/tt-header-hidden-desktop/);
});

test('tablet: el encabezado no intercepta pointerup en un control del contenido', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.setContent(`<style>body{margin:0;min-height:2500px}
    header{position:fixed;inset:0 0 auto;z-index:2;height:100px;background:white}
    main button{position:absolute;top:250px;left:30px;height:44px}</style>
    <header id="tt-header-tablet"><button>Buscá</button></header>
    <main><button onclick="window.selected=true">Dorado</button></main>`);
  await page.addScriptTag({ content: fs.readFileSync('js/components/navigation/compartido/ocultar-encabezado-al-desplazar.js', 'utf8') });
  const header = page.locator('header');
  await page.evaluate(async () => { await new Promise(requestAnimationFrame); scrollTo(0, 225); });
  await expect(header).toHaveClass(/tt-header-hidden-desktop/);
  await expect.poll(async () => (await header.boundingBox()).y + 100).toBeLessThan(0);
  const color = await page.getByRole('button', { name: 'Dorado' }).boundingBox();
  await page.mouse.move(color.x + 10, color.y + 10);
  await page.mouse.down();
  await expect(page.getByRole('button', { name: 'Dorado' })).toBeFocused();
  await expect(header).toHaveClass(/tt-header-hidden-desktop/);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.selected)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Buscá' })).toBeFocused();
  await expect(header).not.toHaveClass(/tt-header-hidden-desktop/);
});

test('Inicio permite leer, pulsar y desplazar aunque el logo y la comprobación estén lentos', async ({ page }) => {
  const loader = fs.readFileSync('js/cargador-pagina.js', 'utf8');
  const color = fs.readFileSync('js/components/color/esquema-color-instantaneo.js', 'utf8');
  let complete;
  const logoPending = new Promise(resolve => { complete = resolve; });
  // Runtime real, página aislada: el backend no recibe peticiones.
  await page.route('**/*', async route => {
    const { pathname, hostname } = new URL(route.request().url());
    if (hostname !== 'tintin-loader.test') return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      `<!doctype html><script>window.TT_PAGE_LOADER_WAIT = true;</script><style>main{height:3000px}</style><script src="/color.js"></script><script src="/js/cargador-pagina.js"></script>
      <main><button onclick="window.pressed=true">Explorar</button><p>El encanto está en los detalles</p></main>` });
    if (pathname === '/color.js') return route.fulfill({ contentType: 'text/javascript', body: color });
    if (pathname === '/js/cargador-pagina.js') return route.fulfill({ contentType: 'text/javascript', body: loader });
    if (pathname.endsWith('/logo.png') || pathname.endsWith('/control-tienda.js')) await logoPending;
    return route.abort();
  });
  try {
    await page.goto('https://tintin-loader.test/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveClass(/tt-fast-navigation/);
    await expect(page.locator('#tt-loader')).toBeHidden({ timeout: 2000 });
    await page.getByRole('button', { name: 'Explorar' }).click({ timeout: 3000 });
    await expect.poll(() => page.evaluate(() => window.pressed)).toBe(true);
    await page.evaluate(() => scrollTo(0, 900));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(page.locator('#tt-loader')).toBeHidden();
    await expect(page.locator('html')).toHaveClass(/tt-store-gate-pending/);
  } finally {
    complete();
  }
});

for (const [width, name, triggerId] of [[390, 'mobile-shop', 'tabbar-tienda'], [820, 'tablet-menu', 'btn-menu-tablet'], [1440, 'desktop-shop', 'btn-tienda']]) {
  test(`menú ${name} abre al pulsar y el scroll visual no lo cierra ni reescribe estilos`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.setContent(`<style>#panel:not(.open){display:none}.tt-surface-preparing{opacity:0}</style>
      <header id="tt-tabbar"><button id="${triggerId}">Menú</button></header>
      <main style="height:3000px">Catálogo</main>
      <section id="panel" role="dialog"><button>Elegir categoría</button></section>`);
    await page.addScriptTag({ content: fs.readFileSync('js/components/navigation/compartido/control-paneles.js', 'utf8') });
    const result = await page.evaluate(async ({ name, triggerId }) => {
      const controller = window.TintinSurfaceController;
      const panel = document.querySelector('#panel');
      const button = document.getElementById(triggerId);
      controller.register(name, { element: panel, triggerSelector: '#' + triggerId, modal: name !== 'desktop-shop' });
      button.focus();
      button.click();
      const immediately = { state: controller.state, opacity: getComputedStyle(panel).opacity, expanded: button.getAttribute('aria-expanded') };
      let viewportWrites = 0;
      const native = CSSStyleDeclaration.prototype.setProperty;
      CSSStyleDeclaration.prototype.setProperty = function (prop, ...rest) {
        if (prop.startsWith('--tt-panel-')) viewportWrites++;
        return native.call(this, prop, ...rest);
      };
      for (let i = 0; i < 12; i++) window.visualViewport.dispatchEvent(new Event('scroll'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const stayedOpen = controller.state === 'open';
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
      return { immediately, stayedOpen, viewportWrites, closed: controller.state === 'idle', focus: document.activeElement === button, locked: document.documentElement.classList.contains('tt-surface-locked') };
    }, { name, triggerId });
    expect(result).toEqual({ immediately: { state: 'open', opacity: '1', expanded: 'true' }, stayedOpen: true, viewportWrites: 0, closed: true, focus: true, locked: false });
  });
}
