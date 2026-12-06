const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { removeFixtureScripts } = require('../../scripts/lib/html-layout-fixture.js');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const withoutImports = code => code.replace(/^import\s[\s\S]*?;\s*$/gm, '').replace(/^export /gm, '');
const profile = read('perfil.html');
const code = withoutImports(profile.match(/<script type="module">([\s\S]*?)<\/script>/)[1]);
const identity = withoutImports(read('js/pages/profile/estado-canonico-perfil.mjs'));
async function mountProfileNavigation(page) {
  // Cargamos sólo los tres renderizadores reales y sus dependencias sin Auth.
  await page.route('**/js/components/navigation/**', route => route.continue());
  await page.evaluate(async () => {
    const render = file => import('/js/components/navigation/' + file);
    const [{ renderDesktopHeader }, { renderTabletHeader }, { renderMobileTabbar }] = await Promise.all([
      render('escritorio/encabezado-escritorio.js'), render('tableta/encabezado-tableta.js'),
      render('movil/encabezado-movil.js'),
    ]);
    document.body.classList.add('tt-public-shell-mounted');
    document.body.insertAdjacentHTML('afterbegin', renderDesktopHeader() + renderTabletHeader() + renderMobileTabbar());
  });
}

test('el resumen muestra la dirección principal sin copiar controles ni direcciones secundarias', async ({ page }) => {
  await fixture(page, 390);
  await page.evaluate(() => {
    document.getElementById('perfil-dir').value = 'Dirección anterior QA';
    document.getElementById('perfil-location-content').innerHTML = '<article><div class="tt-saved-address-heading"><strong>Casa QA</strong><span>Principal</span></div><p>Punto guardado</p><button>Eliminar</button><a>Waze</a></article><article><div class="tt-saved-address-heading"><strong>Trabajo QA</strong></div><button>Hacer principal</button></article><p>La principal se usa para completar la ubicación</p>';
  });
  await page.addScriptTag({ type: 'module', content: read('js/quality/estabilidad-final-publica.js') });
  const summary = page.locator('[data-profile-summary-location]');
  await expect(summary).toHaveText('Casa QA');
  await page.evaluate(() => { document.querySelector('#perfil-location-content strong').textContent = 'Casa nueva QA'; });
  await expect(summary).toHaveText('Casa nueva QA');
  await page.evaluate(() => { document.getElementById('perfil-location-content').replaceChildren(); });
  await expect(summary).toHaveText('Sin dirección guardada');
  await page.evaluate(() => {
    document.getElementById('perfil-dir').value = '';
    document.getElementById('perfil-location-content').append(document.createElement('p'));
  });
  await expect(summary).toHaveText('Sin dirección guardada');
});

async function fixture(page, width, securityReady = true) {
  const height = { 320: 568, 390: 844, 768: 1024, 844: 390, 1024: 768, 1280: 720, 1440: 900, 1920: 1080 }[width];
  await page.setViewportSize({ width, height });
  await page.route('**/*.js*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.route('**/perfil.html', route => route.fulfill({
    contentType: 'text/html',
    body: removeFixtureScripts(profile),
  }));
  await page.goto('/perfil.html');
  await page.addScriptTag({ content: identity + `
    const auth = { currentUser: null }, db = {};
    const appCheckReady = Promise.resolve(${JSON.stringify(securityReady)});
    const subscribeAuthState = callback => { window.changeUser = user => { auth.currentUser = user; callback(user); }; };
    const readAuthHandoff = () => window.handoff;
    const createAuthHandoff = () => {};
    const logoutSession = async () => {
      window.logoutAttempts = (window.logoutAttempts || 0) + 1;
      if (window.logoutFailure) throw new Error('offline');
    };
    const doc = (_db, _collection, uid) => uid;
    const getDoc = uid => new Promise((resolve, reject) => { (window.profileReads ||= {})[uid] = {resolve, reject}; });
    const getUserRole = (_uid, _email, profile) => Promise.resolve(profile?.testRole || 'client');
    const ROLE_LABELS = {}, SUPER_ADMIN = 'owner@example.com';
    const syncCartToFirestore = async () => {};
    const sanitizeImageUrl = value => value;
    const createLocationMap = async () => ({}), renderSavedMapPreviews = () => {};
    const MAX_SAVED_LOCATIONS = 5, readAddressBook = () => [];
    const accountAccessSummary = () => ({ current: 'Google', methods: 'Google' });
    const DEFAULT_COUNTRY = 'PY', phoneKey = value => String(value);
    const showBlockedModal = () => { window.blocked = true; };
    const setDoc = async () => { window.writes = (window.writes || 0) + 1; };
    const serverTimestamp = () => ({});
    window.profileUser = uid => ({ uid, email: uid + '@example.com', displayName: 'Auth ' + uid, getIdTokenResult: () => new Promise(() => {}) });
    window.resolveProfile = (uid, data) => window.profileReads[uid].resolve({ exists: () => true, data: () => data });
  ` + code });
}

test('username sólo se muestra al superadmin confirmado y se oculta al cambiar de cuenta', async ({ page }) => {
  await fixture(page, 390);
  const field = page.locator('#perfil-username-field');
  await expect(field).toBeHidden();
  await page.evaluate(() => window.changeUser(window.profileUser('owner')));
  await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.owner))).toBe(true);
  await page.evaluate(() => window.resolveProfile('owner', { name: 'Barbi Tintin', testRole: 'superadmin' }));
  await expect(field).toBeVisible();
  await page.evaluate(() => window.changeUser(window.profileUser('client')));
  await expect(field).toBeHidden();
  await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.client))).toBe(true);
  await page.evaluate(() => window.resolveProfile('client', { name: 'Ana Ruiz', username: 'ana' }));
  await expect(field).toBeHidden();
});

for (const width of [320, 390, 768, 844, 1024, 1280, 1440, 1920]) {
  test(`perfil conserva geometría y datos disponibles mientras actualiza · ${width}`, async ({ page }) => {
    await fixture(page, width);
    await mountProfileNavigation(page);
    const initial = await page.locator('.perfil-wrap').boundingBox();
    await expect(page.locator('.tt-profile-hero')).toBeVisible();
    await expect(page.locator('[data-profile-tab]')).toHaveCount(5);
    await expect(page.locator('[data-profile-panel="datos"]')).toBeVisible();
    await page.evaluate(() => {
      window.handoff = { uid: 'client', profile: { name: 'Ana Ruiz', phone: '595912345678', username: 'ana' } };
      window.changeUser(window.profileUser('client'));
    });
    await expect(page.locator('#perfil-nombre')).toHaveValue('Ana Ruiz');
    await expect(page.locator('#perfil-tel')).toHaveValue('912345678');
    await expect(page.locator('#btn-guardar-perfil')).toBeDisabled();
    await expect(page.locator('#perfil-nombre')).toHaveJSProperty('readOnly', true);
    await page.locator('#btn-editar-perfil').click();
    await expect(page.locator('#perfil-datos-acciones')).toBeVisible();
    await page.locator('#perfil-nombre').fill('Ana editando');
    await page.evaluate(() => window.resolveProfile('client', { name: 'Ana confirmada', phone: '595912345678', username: 'ana', role: 'client' }));
    await expect(page.locator('#perfil-nombre-display')).toHaveText('Ana confirmada');
    await expect(page.locator('#perfil-nombre')).toHaveValue('Ana editando');
    // Neither a slow role lookup nor slow token claims hold up the form.
    await expect(page.locator('#btn-guardar-perfil')).toBeEnabled();
    await expect(page.locator('#btn-reintentar-perfil')).toBeHidden();
    await expect(page.locator('[data-profile-orders-badge]')).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('tintin:profile-data', { detail: { uid: 'client', profile: { name: 'Ana en vivo', phone: '595911111111', username: 'ana' } } })));
    await expect(page.locator('#perfil-nombre')).toHaveValue('Ana editando');
    await expect(page.locator('#perfil-tel')).toHaveValue('911111111');
    const final = await page.locator('.perfil-wrap').boundingBox();
    expect(final.x).toBeCloseTo(initial.x, 0);
    expect(final.width).toBeCloseTo(initial.width, 0);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const geometry = await page.evaluate(() => {
      const box = node => node.getBoundingClientRect();
      const header = [...document.querySelectorAll('[data-header-device]')].filter(node =>
        getComputedStyle(node).visibility === 'visible' && box(node).height > 0);
      const back = box(document.querySelector('.perfil-back'));
      const mobileNavigation = document.querySelector('#tt-tabbar');
      return { overflow: document.documentElement.scrollWidth > innerWidth,
        headerCount: header.length, headerBottom: Math.max(0, ...header.map(node => box(node).bottom)),
        mobileNavTop: box(mobileNavigation).height > 0 ? box(mobileNavigation).top : null,
        backTop: back.top, backBottom: back.bottom };
    });
    expect(geometry.overflow).toBe(false);
    expect(geometry.headerCount).toBe(width >= 768 ? 1 : 0);
    const topGutter = geometry.backTop - geometry.headerBottom;
    expect(topGutter).toBeGreaterThanOrEqual(12);
    expect(topGutter).toBeLessThanOrEqual(28);
    if (width < 768) {
      expect(geometry.mobileNavTop).not.toBeNull();
      expect(geometry.backBottom).toBeLessThan(geometry.mobileNavTop);
    }
    // La navegación pertenece al inicio del perfil, no flota sobre sus formularios.
    const tabsTop = await page.locator('.tt-profile-tabs').evaluate(el => el.getBoundingClientRect().top);
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '1500px';
      document.querySelector('.perfil-wrap').append(spacer);
      window.scrollTo(0, 700);
    });
    await expect.poll(() => page.locator('.tt-profile-tabs').evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(tabsTop - 500);
  });
}

test('cambiar de cuenta descarta caché, lecturas tardías y permisos anteriores', async ({ page }) => {
  await fixture(page, 1440);
  await page.evaluate(() => {
    window.handoff = { uid: 'old', profile: { name: 'Cuenta anterior', phone: '595911111111' } };
    window.changeUser(window.profileUser('old'));
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.old))).toBe(true);
  await page.evaluate(() => {
    window.changeUser(window.profileUser('new'));
    window.resolveProfile('old', { name: 'No debe aparecer', role: 'admin' });
  });
  await expect(page.locator('#perfil-nombre')).toHaveValue('Auth new');
  await expect(page.locator('#perfil-tel')).toHaveValue('');
  await expect(page.locator('#btn-guardar-perfil')).toBeDisabled();
  await page.evaluate(() => window.resolveProfile('new', { name: 'Cuenta nueva', blocked: true }));
  await expect.poll(() => page.evaluate(() => window.blocked)).toBe(true);
  await expect(page.locator('#btn-guardar-perfil')).toBeDisabled();
  expect(await page.evaluate(() => window.writes || 0)).toBe(0);
});

test('error conserva datos, impide guardar y permite reintentar', async ({ page }) => {
  await fixture(page, 390);
  const addAddress = page.getByRole('button', { name: 'Agregar dirección' });
  await expect(addAddress).toBeDisabled();
  await page.evaluate(() => {
    window.handoff = { uid: 'client', profile: { name: 'Ana guardada' } };
    window.changeUser(window.profileUser('client'));
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.client))).toBe(true);
  await page.evaluate(() => {
    window.profileReads.client.reject({ code: 'permission-denied' });
  });
  await expect(page.locator('#perfil-nombre')).toHaveValue('Ana guardada');
  await expect(page.locator('#btn-guardar-perfil')).toBeDisabled();
  await expect(addAddress).toBeDisabled();
  await expect(page.locator('#btn-reintentar-perfil')).toBeVisible();
  await page.locator('#btn-reintentar-perfil').click();
  await page.evaluate(() => window.resolveProfile('client', { name: 'Ana recuperada' }));
  await expect(page.locator('#perfil-nombre-display')).toHaveText('Ana recuperada');
  await expect(page.locator('#btn-guardar-perfil')).toBeEnabled();
  await expect(addAddress).toBeEnabled();
});

test('App Check tardío recupera el perfil sin recargar ni abrir escrituras antes de tiempo', async ({ page }) => {
  await fixture(page, 390, false);
  await page.evaluate(() => {
    window.TintinAppCheckStatus = 'checking';
    window.handoff = { uid: 'client', profile: { name: 'Ana guardada' } };
    window.changeUser(window.profileUser('client'));
  });
  await expect(page.locator('#btn-reintentar-perfil')).toBeVisible();
  await expect(page.locator('#btn-guardar-perfil')).toBeDisabled();
  expect(await page.evaluate(() => Boolean(window.profileReads?.client))).toBe(false);
  await page.evaluate(() => {
    window.TintinAppCheckStatus = 'enabled';
    window.dispatchEvent(new CustomEvent('tintin:app-check-ready', { detail: { ready: true } }));
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.client))).toBe(true);
  await page.evaluate(() => window.resolveProfile('client', { name: 'Ana recuperada' }));
  await expect(page.locator('#perfil-nombre-display')).toHaveText('Ana recuperada');
  await expect(page.locator('#btn-guardar-perfil')).toBeEnabled();
});

test('Cerrar sesión sigue disponible cuando no se puede leer el perfil', async ({ page }) => {
  await fixture(page, 390, false);
  await page.addScriptTag({ content: read('js/pages/profile/mantenimiento-perfil.js') });
  await page.evaluate(() => {
    document.documentElement.classList.add('profile-auth-pending');
    window.logoutFailure = true;
    window.changeUser(window.profileUser('client'));
    document.getElementById('profile-panel-datos').hidden = true;
    document.getElementById('profile-panel-cuenta').hidden = false;
  });
  await expect(page.locator('#btn-reintentar-perfil')).toBeVisible();
  const logout = page.getByRole('button', { name: 'Cerrar sesión' });
  await logout.click();
  await expect(page.locator('#perfil-toast')).toBeVisible();
  await expect(page.locator('#perfil-toast')).toHaveText('No pudimos cerrar tu sesión. Volvé a intentarlo.');
  await expect(logout).toBeEnabled();
  expect(await page.evaluate(() => window.logoutAttempts)).toBe(1);
  await page.evaluate(() => { window.logoutFailure = false; });
  await logout.click();
  await expect(page).toHaveURL(/\/index\.html$/);
});

test('Cuenta y seguridad elimina los datos de la sesión anterior mientras espera la nueva', async ({ page }) => {
  await fixture(page, 390);
  await page.evaluate(() => window.changeUser(window.profileUser('old')));
  await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.old))).toBe(true);
  await page.evaluate(() => window.resolveProfile('old', {
    name: 'Cuenta anterior', createdAt: '2024-02-10T15:00:00Z', lastLogin: '2025-02-10T15:00:00Z',
  }));
  await expect(page.locator('#perfil-alta')).toHaveText(/2024/);
  await expect(page.locator('#perfil-ultimo-ingreso')).toHaveText(/2025/);
  await page.evaluate(() => window.changeUser(window.profileUser('new')));
  for (const id of ['perfil-metodo', 'perfil-metodos', 'perfil-alta', 'perfil-ultimo-ingreso']) {
    await expect(page.locator('#' + id)).toHaveText('—');
  }
});

for (const width of [320,390,768,1024,1280,1440,1920]) {
 test('foto propia sin destello de Google con handoff incompleto · '+width, async ({page}) => {
  await fixture(page,width);
  await page.route('**/custom-avatar.png',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=','base64')}));
  await page.evaluate(() => {
   const google='https://lh3.googleusercontent.com/google.png';
   window.handoff={uid:'client',photoURL:google,profile:{avatarURL:google}};
   window.changeUser({...window.profileUser('client'),photoURL:google,providerData:[{providerId:'google.com',photoURL:google}]});
  });
  await expect.poll(()=>page.evaluate(()=>Boolean(window.profileReads?.client))).toBe(true);
  await expect(page.locator('#perfil-avatar img')).toHaveCount(0);
  await page.evaluate(()=>window.resolveProfile('client',{name:'Ana',avatarURL:'/custom-avatar.png'}));
  await expect(page.locator('#perfil-avatar img')).toHaveAttribute('src','/custom-avatar.png');
 });
}

for (const [width,role] of [[320,'client'],[768,'agent'],[1024,'client'],[1920,'superadmin']]) {
  test(`Mis datos es texto seleccionable hasta activar Editar · ${width} ${role}`, async ({ page }) => {
    await fixture(page,width);
    await page.evaluate(() => window.changeUser(window.profileUser('demo')));
    await expect.poll(() => page.evaluate(() => Boolean(window.profileReads?.demo))).toBe(true);
    await page.evaluate(testRole => window.resolveProfile('demo', {
      name:'Persona de Prueba',phone:'595981123456',address:'Dirección ficticia',username:'perfil_ficticio',testRole,
    }), role);
    const email = page.locator('#perfil-email');
    const read = page.locator('#perfil-nombre-lectura');
    const field = page.locator('#perfil-nombre');
    const edit = page.getByRole('button',{name:'Editar',exact:true});
    await expect(read).toHaveText('Persona de Prueba');
    await expect(email).toHaveText('demo@example.com');
    await expect(field).toBeHidden();
    const appearance = await page.evaluate(() => {
      const email=document.getElementById('perfil-email'), button=document.getElementById('btn-editar-perfil');
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
      const context=canvas.getContext('2d');
      const luminance = css => {
        context.fillStyle=css;
        context.fillRect(0,0,1,1);
        const [r,g,b]=Array.from(context.getImageData(0,0,1,1).data).slice(0,3).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      };
      const contrast = node => {
        const style=getComputedStyle(node);
        const [a,b]=[luminance(style.backgroundColor),luminance(style.color)].sort((a,b)=>b-a);
        return (a+.05)/(b+.05);
      };
      return {email:contrast(email),edit:contrast(button),buttonHeight:button.getBoundingClientRect().height,
        emailIsControl:email.matches('input, textarea, [contenteditable], [tabindex]'),selection:getComputedStyle(email).userSelect};
    });
    expect(appearance.emailIsControl).toBe(false);
    expect(appearance.selection).toBe('text');
    expect(appearance.email).toBeGreaterThanOrEqual(4.5);
    expect(appearance.edit).toBeGreaterThanOrEqual(4.5);
    expect(appearance.buttonHeight).toBeGreaterThanOrEqual(44);
    await email.click();
    await expect(field).toBeHidden();
    expect(await email.evaluate(e => document.activeElement===e)).toBe(false);
    await page.evaluate(() => addEventListener('contextmenu',event=>{
      queueMicrotask(()=>{window.profileContextPrevented=event.defaultPrevented;});
    },{once:true}));
    await email.click({button:'right'});
    await expect.poll(()=>page.evaluate(()=>window.profileContextPrevented)).toBe(false);
    await page.keyboard.press('Escape');

    // La selección es del documento y el texto se conserva al cambiar de modo.
    expect(await email.evaluate(node=>{
      const range=document.createRange();range.selectNodeContents(node);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      return selection.toString();
    })).toBe('demo@example.com');
    await edit.focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await expect(read).toBeHidden();
    await expect(email).toHaveText('demo@example.com');
    await email.click();
    expect(await email.evaluate(e=>document.activeElement===e)).toBe(false);
    await expect(field).toBeEditable();
    if (role==='superadmin') {
      await expect(page.locator('#perfil-username')).toBeEditable();
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('tintin:profile-data',{detail:{uid:'demo',profile:{
        name:'Persona de Prueba',phone:'595981123456',username:'perfil_ficticio',testRole:'superadmin',usernameChangedAt:true,
      }}})));
      await expect(page.locator('#perfil-username')).toBeHidden();
      await expect(page.locator('#perfil-username-lectura')).toHaveText('perfil_ficticio');
    }
    await field.fill('Borrador sin guardar');
    await page.getByRole('button',{name:'Cancelar',exact:true}).click();
    await expect(edit).toBeFocused();
    await expect(read).toHaveText('Persona de Prueba');
    await expect(field).toBeHidden();
    await expect(field).toHaveValue('Persona de Prueba');
    await expect(email).toHaveText('demo@example.com');
    const username = page.locator('#perfil-username-field');
    if(role==='superadmin'){
      await expect(username).toBeVisible();
      await expect(page.locator('#perfil-username-lectura')).toHaveText('perfil_ficticio');
      await expect(page.locator('#perfil-username')).toBeHidden();
    } else await expect(username).toBeHidden();
    expect(await page.evaluate(()=>window.writes||0)).toBe(0);
  });
}

{
  const source = fs.readFileSync(path.join(__dirname, '../../js/quality/estabilidad-final-publica.js'), 'utf8');
  const first = source.indexOf('  const panels = new Map([...wrap.querySelectorAll');
  const last = source.indexOf('  function updateSummary()', first);
  const panelNavigation = source.slice(first, last);
  const ids = ['resumen', 'datos', 'pedidos', 'cuenta', 'ayuda'];
  const buttons = ids.map(id => `<button role="tab" id="tab-${id}" data-profile-tab="${id}" aria-controls="panel-${id}">${id}</button>`).join('');
  const sections = ids.map(id => `<section role="tabpanel" id="panel-${id}" data-profile-panel="${id}" aria-labelledby="tab-${id}"><button>Ver sección</button></section>`).join('');
  for (const width of [390, 1906]) {
    test(`las pestañas de Perfil separan navegación y activación por teclado · ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      expect(first).toBeGreaterThanOrEqual(0);
      expect(last).toBeGreaterThan(first);
      await page.route('**/*', route => new URL(route.request().url()).origin === 'https://profile-keys.test'
        && route.request().isNavigationRequest()
        ? route.fulfill({ contentType: 'text/html', body: `<div class="perfil-wrap"><nav class="tt-profile-tabs" role="tablist" aria-label="Secciones de mi perfil">${buttons}</nav>${sections}</div>` })
        : route.abort());
      await page.goto('https://profile-keys.test/perfil#datos');
      await page.addScriptTag({ content: `
        const wrap=document.querySelector('.perfil-wrap'),tabs=wrap.querySelector('.tt-profile-tabs');
        window.navigationalResets=0;window.TintinPageScroll={reset(){window.navigationalResets++;}};
        ${panelNavigation}
        activate(initialPanel);
      ${read('js/pages/profile/navegar-pestanas.mjs')}
      ` });
      const tab = name => page.getByRole('tab', { name, exact: true });
      await page.keyboard.press('Tab');
      await expect(tab('datos')).toBeFocused();
      await expect(tab('datos')).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowRight');
      await expect(tab('resumen')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect(tab('pedidos')).toBeFocused();
      await expect(tab('pedidos')).toHaveAttribute('aria-selected', 'false');
      await expect(page).toHaveURL(/#datos$/);
      await expect(page.getByRole('tabpanel', { name: 'datos' })).toBeVisible();
      expect(await page.evaluate(() => window.navigationalResets)).toBe(1);

      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#pedidos$/);
      await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName('pedidos');
      await expect(page.getByRole('tabpanel', { name: 'pedidos' })).toBeVisible();
      await page.keyboard.press('Home');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(tab('pedidos')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Space');
      await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName('cuenta');

      await page.evaluate(() => { location.hash = '#pedido-fixture-1'; });
      await expect(tab('pedidos')).toHaveAttribute('aria-selected', 'true');
      await expect(page).toHaveURL(/#pedido-fixture-1$/);
    });
  }
}
