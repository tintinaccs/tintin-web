const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const source = fs.readFileSync('tienda.js','utf8');
const functions = source.slice(source.indexOf('function formatPrice'), source.indexOf('function normalizeClassicCart')) +
  source.slice(source.indexOf('function isInStock('), source.indexOf('function hasValidName(')) +
  source.slice(source.indexOf('function productVariantGroups'),source.indexOf('function _showProductNotFound')) +
  source.slice(source.indexOf('function productSpecDisplayValue'),source.indexOf('async function _copyProductLink')) +
  source.slice(source.indexOf('function _pdSelectedValues'),source.indexOf('function _galleryThumbClick')) +
  source.slice(source.indexOf('function _galleryThumbClick'),source.indexOf('async function _addToCartWithQty')) +
  source.slice(source.indexOf('function selectVariant'),source.indexOf('/*',source.indexOf('function selectVariant')));
// Sólo el renderer real de galería y selección; ningún SDK ni escritura.
const harness = `let _pdRenderedSignature='';let _pdGalleryImages=[],_pdGalleryIndex=0,_pdQty=1,_pdMaxQty=99,_pdLoadTimer=null;let _pdProduct={id:'fixture',name:'Fotos por color',price:100000,stock:10,variants:{Color:['Dorado','Plateado']},imageUrl:'/gold1.svg',imagesExtra:['/gold1.svg','/gold2.svg','/gold3.svg','/silver1.svg','/silver2.svg','/silver3.svg'],variantMedia:[{Color:'Dorado',imageUrls:['/gold1.svg','/gold2.svg','/gold3.svg']},{Color:'Plateado',imageUrls:['/silver1.svg','/silver2.svg','/silver3.svg']}]};
function getProductImage(){return ''}function _injectProductJsonLd(){}function _updateProductMeta(){}function _pdUpdateQtyUI(){}function _openLightbox(images){window.lightboxImages=images}${functions}
_renderProductDetail(_pdProduct);window.fixtureReady=true;`;
const fixture = `<!doctype html><html lang="es"><head><link rel="stylesheet" href="/css/pages/checkout/checkout.css"><link rel="stylesheet" href="/css/pages/checkout/checkout-maintenance.css"><link rel="stylesheet" href="/css/admin/admin.css"><style>body{margin:20px;font-family:Montserrat}#gallery-main{width:min(400px,100%);height:260px}#gallery-thumbs{display:flex;gap:8px}.tt-gallery-thumb{width:64px;height:64px}.ck-body{display:none}</style></head><body>
<div class="ck-body"></div><div class="ck-steps">${['Carrito','Envío','Datos','Pago','Confirmación'].map((name,i)=>`<div class="ck-step"><div class="ck-step-num">${i+1}</div><div class="ck-step-label">${name}</div></div>`).join('')}</div>
<button id="gallery-main" aria-label="Ampliar"></button><div id="product-variants"><div class="tt-product-variants" data-variant-key="Color"><div class="tt-variant-options"><button class="tt-variant-option">Dorado</button><button class="tt-variant-option">Plateado</button></div></div></div><div id="gallery-thumbs"></div>
<h2>Super Admin: asignación de fotos</h2><textarea id="options">Color: Dorado\nColor: Plateado</textarea><textarea id="extras">/gold1.svg\n/gold2.svg\n/gold3.svg\n/silver1.svg\n/silver2.svg\n/silver3.svg</textarea><input id="main" value="/gold1.svg"><div id="editor"></div>
<script src="/js/components/images/galeria-producto.js"></script><script src="/gallery-fixture.js"></script><script type="module">import {attachColorPhotos} from '/js/admin/products/fotos-por-color.js';window.editor=attachColorPhotos({container:document.getElementById('editor'),product:_pdProduct,variantsInput:document.getElementById('options'),imagesInput:document.getElementById('extras'),mainInput:document.getElementById('main'),openLibrary:async()=>'/gold4.svg'});window.editorReady=true;</script></body></html>`;
for (const accept of [true, false]) test(`sugerencia de color requiere decisión explícita: ${accept ? 'aceptar' : 'descartar'}`, async ({page}) => {
  await page.route('**/color-suggestion-fixture', r => r.fulfill({contentType:'text/html',body:`<textarea id="options"></textarea><textarea id="extras"></textarea><input id="main" value="/gold1.svg"><div id="editor"></div><script src="/js/components/images/galeria-producto.js"></script><script type="module">
    const editorPath='/js/admin/products/fotos-por-color.js'; const {attachColorPhotos}=await import(editorPath);
    window.TintinProductColors={...window.TintinProductColors,suggestImageColor:async()=>({name:'Dorado'})};
    window.editor=attachColorPhotos({container:document.querySelector('#editor'),variantsInput:document.querySelector('#options'),imagesInput:document.querySelector('#extras'),mainInput:document.querySelector('#main'),openLibrary:async()=>null});
  </script>`}));
  await page.goto('/color-suggestion-fixture');
  await expect(page.getByRole('button',{name:'Aceptar Dorado',exact:true})).toBeVisible();
  await expect(page.locator('#options')).toHaveValue('');
  expect(await page.evaluate(()=>window.editor.serialize())).toEqual([]);
  await page.getByRole('button',{name:`${accept?'Aceptar':'Descartar'} Dorado`,exact:true}).click();
  await expect(page.locator('#options')).toHaveValue(accept?'Color: Dorado':'');
  await page.evaluate(()=>{document.querySelector('#options').value='';document.querySelector('#options').dispatchEvent(new Event('input'));window.editor.refresh();});
  await expect(page.getByRole('button',{name:'Aceptar Dorado',exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>window.editor.serialize())).toEqual([]);
});
for(const width of [320,390,709,768,1024,1440,1920]) test(`galería y editor de tres fotos por color en ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:900});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/color-gallery-fixture',r=>r.fulfill({contentType:'text/html',body:fixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:harness}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="40" fill="${r.request().url().includes('gold')?'gold':'silver'}"/></svg>`}));
  await page.goto('/color-gallery-fixture');await page.waitForFunction(()=>window.fixtureReady&&window.editorReady);
  await expect(page.locator('#gallery-thumbs button')).toHaveCount(6);
  await page.locator('#product-variants').getByRole('button',{name:'Dorado',exact:true}).click();await expect(page.locator('#gallery-thumbs button')).toHaveCount(6);
  await page.getByRole('button',{name:'Ver imagen 3',exact:true}).click();await expect(page.locator('#gallery-main img')).toHaveAttribute('src',/gold3.svg$/);
  await page.locator('#product-variants').getByRole('button',{name:'Plateado',exact:true}).click();await expect(page.locator('#gallery-thumbs button')).toHaveCount(6);await expect(page.locator('#gallery-main img')).toHaveAttribute('src',/silver1.svg$/);
  await expect(page.locator('#gallery-thumbs button.active')).toHaveAttribute('data-src',/silver1.svg$/);
  await page.getByRole('button',{name:'Ver imagen 2',exact:true}).click();await expect(page.locator('#gallery-main img')).toHaveAttribute('src',/gold2.svg$/);
  await expect(page.locator('#product-variants').getByRole('button',{name:'Dorado',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#gallery-thumbs button')).toHaveCount(6);
  await page.getByRole('button',{name:'Ampliar',exact:true}).click();expect(await page.evaluate(()=>window.lightboxImages.length)).toBe(6);
  const rows=await page.evaluate(()=>window.editor.serialize());expect(rows.map(r=>r.imageUrls.length)).toEqual([3,3]);
  expect(await page.evaluate(()=>window.editor.serialize().some(row=>Object.values(row).some(value=>value===undefined)))).toBe(false);
  await page.getByRole('checkbox',{name:'Asignar foto 3 a Dorado',exact:true}).uncheck();
  await expect(page.getByRole('checkbox',{name:'Asignar foto 3 a Dorado',exact:true})).toBeFocused();
  expect((await page.evaluate(()=>window.editor.serialize()))[0].imageUrls).toHaveLength(2);
  await page.getByRole('button',{name:'Elegir foto de biblioteca para Dorado',exact:true}).click();
  expect((await page.evaluate(()=>window.editor.serialize()))[0].imageUrls).toHaveLength(3);
  const tops=await page.locator('.ck-step-num').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));expect(Math.max(...tops)-Math.min(...tops)).toBeLessThan(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  expect(errors).toEqual([]);
});

test('el inventario conserva sus colores y destruir el editor cancela la detección pendiente',async({page})=>{
  const lockedFixture=fixture.replace('product:_pdProduct,','product:{..._pdProduct,variantMedia:[]},').replace('<textarea id="options">','<textarea id="options" readonly>');
  await page.route('**/color-gallery-fixture',r=>r.fulfill({contentType:'text/html',body:lockedFixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:harness}));
  let finishPhoto;
  await page.route(/\/(gold|silver)\d\.svg$/,async r=>{
    if (!finishPhoto) await new Promise(resolve=>{finishPhoto=resolve;});
    await r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="40" fill="blue"/></svg>'}).catch(()=>{});
  });
  await page.goto('/color-gallery-fixture',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.editorReady);
  await expect(page.getByRole('combobox',{name:'Paleta de colores',exact:true})).toBeDisabled();
  await page.evaluate(()=>window.editor.destroy());finishPhoto?.();
  await expect(page.locator('#editor')).toBeEmpty();
  expect((await page.evaluate(()=>window.editor.serialize())).map(row=>row.Color)).toEqual(['Dorado','Plateado']);
});

for(const count of [1,2,3,4,5,10,20]) test(`orden y portada general con ${count} fotografías`,async({page})=>{
 const urls=Array.from({length:count},(_,i)=>`/gold${i+1}.svg`);
 const product={id:'synthetic',imageUrl:urls[0],imagesExtra:urls.slice(1),variants:{Color:['Dorado']},variantMedia:[{Color:'Dorado',imageUrls:urls}]};
 await page.route('**/color-gallery-fixture',r=>r.fulfill({contentType:'text/html',body:fixture}));
 await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:`window._pdProduct=${JSON.stringify(product)};`}));
 await page.route(/\/(gold|silver)\d+\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"/>'}));
 await page.goto('/color-gallery-fixture');await page.waitForFunction(()=>window.editorReady);
 const chosen=urls[Math.min(3,count-1)];
 const tile=page.locator('.tt-color-photo-tile').filter({has:page.locator(`img[src$="${chosen}"]`)}).first();
 if(count>1) await tile.getByRole('button',{name:'Usar como primera foto de Dorado',exact:true}).click();
 expect((await page.evaluate(()=>window.editor.serialize()))[0].imageUrls.map(url=>new URL(url).pathname)).toEqual([chosen,...urls.filter(url=>url!==chosen)]);
 const current=page.locator('.tt-color-photo-tile').filter({has:page.locator(`img[src$="${chosen}"]`)}).first();
 await current.locator('.tt-photo-cover').click();
 expect(new URL(await page.locator('#main').inputValue()).pathname).toBe(chosen);
});

const productHtml = fs.readFileSync('product.html', 'utf8');
const styleLinks = [...productHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].map(match => match[0]).join('');
const productSectionStart = productHtml.indexOf('<section class="tt-product-page"');
const productSection = productHtml.slice(productSectionStart, productHtml.indexOf('</section>', productSectionStart) + '</section>'.length);
const minimalFixture = `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width,initial-scale=1">${styleLinks}<link rel="stylesheet" href="/css/pages/product/product-maintenance.css"></head><body class="tt-product-maintenance tt-product-runtime-ready">${productSection}<script src="/js/components/images/galeria-producto.js"></script><script src="/gallery-fixture.js"></script></body></html>`;
for (const [width,height] of [[320,568],[390,844],[667,375],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]]) test(`miniaturas y colores respetan el mismo orden global ${width}x${height}`,async({page})=>{
  await page.setViewportSize({width,height});
  const partial = harness.replace("{Color:'Dorado',imageUrls:['/gold1.svg','/gold2.svg','/gold3.svg']}","{Color:'Dorado',imageUrls:[]}")
    .replace("imagesExtra:['/gold1.svg','/gold2.svg','/gold3.svg','/silver1.svg','/silver2.svg','/silver3.svg']","imagesExtra:[]")
    .replace("{Color:'Plateado',imageUrls:['/silver1.svg','/silver2.svg','/silver3.svg']}","{Color:'Plateado',imageUrls:['/silver1.svg']}");
  await page.route('**/ordered-color-fixture',r=>r.fulfill({contentType:'text/html',body:minimalFixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:partial}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>'}));
  await page.goto('/ordered-color-fixture');await page.waitForFunction(()=>window.fixtureReady);
  expect(await page.locator('#gallery-thumbs button').evaluateAll(nodes=>nodes.map(n=>n.dataset.src.split('/').pop()))).toEqual(['silver1.svg','gold1.svg']);
  expect(await page.locator('#product-variants [data-variant-value]').evaluateAll(nodes=>nodes.map(n=>n.dataset.variantValue))).toEqual(['Plateado','Dorado']);
  for (const [color,photo] of [['Plateado','silver1.svg'],['Dorado','gold1.svg']]) {
    await page.locator(`#product-variants [data-variant-value="${color}"]`).click();
    await expect(page.locator('#gallery-main img')).toHaveAttribute('src',new RegExp(photo+'$'));
    expect(await page.locator('#product-variants [data-variant-value]').evaluateAll(nodes=>nodes.map(n=>n.dataset.variantValue))).toEqual(['Plateado','Dorado']);
  }
  for (const [index,color] of [[0,'Plateado'],[1,'Dorado']]) {
    await page.locator('#gallery-thumbs button').nth(index).click();
    await expect(page.locator(`#product-variants [data-variant-value="${color}"]`)).toHaveAttribute('aria-pressed','true');
    expect(await page.evaluate(()=>_pdGetSelectedVariant())).toBe(color);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
for (const [width,height] of [[320,568],[667,375],[768,1024],[1024,768],[1440,900]]) test(`editor conserva fotos exactas de combinación y color en ${width}x${height}`,async({page})=>{
  await page.setViewportSize({width,height});
  const combinationFixture=fixture.replace('Color: Dorado\nColor: Plateado','Color: Dorado\nColor: Plateado\nForma: Ovalado, Redondo').replace('<textarea id="options">','<textarea id="options" readonly>');
  const combinationHarness=harness.replace("variants:{Color:['Dorado','Plateado']}","variants:{Color:['Dorado','Plateado'],Forma:['Ovalado','Redondo']}").replace("{Color:'Plateado',imageUrls:['/silver1.svg','/silver2.svg','/silver3.svg']}","{Color:'Plateado',imageUrls:['/silver1.svg','/silver2.svg','/silver3.svg']},{Color:'Dorado',Forma:'Ovalado',imageUrls:['/gold2.svg']}");
  await page.route('**/color-gallery-fixture',r=>r.fulfill({contentType:'text/html',body:combinationFixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:combinationHarness}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"/>'}));
  await page.goto('/color-gallery-fixture');await page.waitForFunction(()=>window.editorReady);
  const form=page.getByRole('combobox',{name:'Fotos de variante: Forma',exact:true});
  await expect(form).toBeEnabled();
  await expect(page.getByRole('checkbox',{name:'Asignar foto 2 a variante Dorado / Ovalado',exact:true})).toBeChecked();
  await form.selectOption('Redondo');
  await page.getByRole('checkbox',{name:'Asignar foto 3 a variante Dorado / Redondo',exact:true}).check();
  let rows=await page.evaluate(()=>window.editor.serialize());
  const absolutePhotos = photos => photos.map(url=>new URL(url,page.url()).href);
  expect(absolutePhotos(rows.find(row=>row.Color==='Dorado'&&row.Forma==='Ovalado').imageUrls)).toEqual(absolutePhotos(['/gold2.svg']));
  expect(absolutePhotos(rows.find(row=>row.Color==='Dorado'&&row.Forma==='Redondo').imageUrls)).toEqual(absolutePhotos(['/gold3.svg']));
  expect(absolutePhotos(rows.find(row=>row.Color==='Dorado'&&!row.Forma).imageUrls)).toEqual(absolutePhotos(['/gold1.svg','/gold2.svg','/gold3.svg']));
  await page.evaluate(()=>window.editor.refresh());
  await expect(page.getByRole('checkbox',{name:'Asignar foto 3 a variante Dorado / Redondo',exact:true})).toBeChecked();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
for (const width of [320,390,709,768,1024,1280,1440,1920]) test(`ficha real minimalista, orden y controles en ${width}px`, async ({page}) => {
  const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  await page.setViewportSize({width,height:1000});
  await page.route('**/minimal-product-fixture',r=>r.fulfill({contentType:'text/html',body:minimalFixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:harness}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><circle cx="200" cy="200" r="130" fill="${r.request().url().includes('gold')?'gold':'silver'}"/></svg>`}));
  await page.goto('/minimal-product-fixture',{waitUntil:'domcontentloaded'});expect(pageErrors).toEqual([]);await page.waitForFunction(()=>window.fixtureReady,{},{timeout:5000});
  const geometry = await page.evaluate(() => {
    const rect = selector => { const r=document.querySelector(selector).getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height}; };
    return {main:rect('#gallery-main'),thumbs:rect('#gallery-thumbs'),colors:rect('#product-variants'),inPanel:!!document.querySelector('.tt-product-info-panel #product-variants'),panel:rect(getComputedStyle(document.querySelector('.tt-product-info-panel')).display === 'contents' ? '#product-grid' : '.tt-product-info-panel'),name:rect('#product-name'),price:rect('#product-price'),actions:[rect('#btn-product-add-cart'),rect('#btn-product-buy-now')],overflow:document.documentElement.scrollWidth>innerWidth};
  });
  expect(geometry.main.bottom).toBeLessThanOrEqual(geometry.thumbs.top);
  expect(geometry.inPanel).toBe(true);
  if (width < 768) expect(geometry.thumbs.bottom).toBeLessThanOrEqual(geometry.colors.top);
  expect(geometry.overflow).toBe(false);
  if (width < 768) {
    expect(geometry.main.bottom).toBeLessThanOrEqual(geometry.panel.top);
    expect(geometry.name.height).toBeGreaterThan(0);
  }
  expect(geometry.main.left).toBeGreaterThanOrEqual(16);
  expect(geometry.main.right).toBeLessThanOrEqual(width-16);
  expect(await page.locator('.tt-product-info-panel').evaluate(node=>parseFloat(getComputedStyle(node).paddingLeft))).toBeGreaterThanOrEqual(16);
  for (const selector of ['.tt-product-info-panel','.tt-product-gallery']) {
    expect(await page.locator(selector).evaluate(node=>parseFloat(getComputedStyle(node).borderTopLeftRadius))).toBeGreaterThanOrEqual(20);
  }
  expect(geometry.actions[0].left-geometry.panel.left).toBeGreaterThanOrEqual(16);
  for (const button of geometry.actions) {
    expect(button.left).toBeGreaterThanOrEqual(geometry.panel.left-1);expect(button.right).toBeLessThanOrEqual(geometry.panel.right+1);expect(button.height).toBeGreaterThanOrEqual(52);
  }
  const colorOption = page.locator('#product-variants').getByRole('button',{name:'Dorado',exact:true});
  await expect(colorOption.locator('.tt-variant-name')).toBeVisible();
  expect(await colorOption.locator('.tt-variant-name').evaluate(node=>getComputedStyle(node).clipPath)).toBe('none');
  expect(await colorOption.evaluate(node=>node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(48);
  await colorOption.focus();
  await page.keyboard.press('Space');
  await expect(colorOption).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#product-variants .tt-variant-current')).toHaveText('Dorado');
  // Elegir una foto primero selecciona su color y conserva la miniatura activa.
  await page.getByRole('button',{name:'Ver imagen 5',exact:true}).click();
  await expect(page.locator('#product-variants').getByRole('button',{name:'Plateado',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#gallery-main img')).toHaveAttribute('src',/silver2.svg$/);
  await expect(page.locator('#gallery-thumbs button.active')).toHaveAttribute('data-src',/\/silver2.svg$/);
  await expect(page.locator('#gallery-thumbs button.active')).toBeFocused();
  expect(await page.evaluate(()=>_pdGetSelectedVariant())).toBe('Plateado');
  if ([390,1440].includes(width)) await page.locator('#product-variants').screenshot({path:`artifacts/color-selector/selector-${width}.png`});
});

test('las sugerencias agrupan varias fotos y respetan el cambio manual',async({page})=>{
  const autoFixture=fixture.replace('product:_pdProduct,','product:{..._pdProduct,id:undefined,variantMedia:[]},');
  await page.route('**/color-gallery-fixture',r=>r.fulfill({contentType:'text/html',body:autoFixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:harness}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="40" fill="${r.request().url().includes('gold')?'gold':'silver'}"/></svg>`}));
  await page.goto('/color-gallery-fixture');await page.waitForFunction(()=>window.editorReady);
  for (let index=0;index<6;index++) await page.getByRole('button',{name:/^Aceptar (dorado|plateado)$/i}).first().click();
  await page.waitForFunction(()=>window.editor.serialize().every(row=>row.imageUrls.length===3));
  const rows=await page.evaluate(()=>window.editor.serialize());
  expect(rows[0].imageUrls.every(url=>url.includes('gold'))).toBe(true);expect(rows[1].imageUrls.every(url=>url.includes('silver'))).toBe(true);
  await page.getByRole('checkbox',{name:'Asignar foto 1 a Dorado',exact:true}).uncheck();
  await page.getByRole('group',{name:'Ver fotos por color',exact:true}).getByRole('button',{name:'Plateado',exact:true}).click();
  await page.getByRole('checkbox',{name:'Asignar foto 1 a Plateado',exact:true}).check();
  await page.evaluate(()=>window.editor.refresh());
  expect((await page.evaluate(()=>window.editor.serialize()))[0].imageUrls).toHaveLength(2);
  expect((await page.evaluate(()=>window.editor.serialize()))[1].imageUrls).toHaveLength(4);
});

test('paleta administrativa y reemplazo manual se conservan al serializar',async({page})=>{
  await page.route('**/color-gallery-fixture',r=>r.fulfill({contentType:'text/html',body:fixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:harness}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="40" fill="gold"/></svg>'}));
  await page.goto('/color-gallery-fixture');await page.waitForFunction(()=>window.editorReady);
  await page.getByRole('combobox',{name:'Aspecto del círculo de Dorado',exact:true}).selectOption('dorado');
  expect((await page.evaluate(()=>window.editor.serialize()))[0].swatch).toBe('dorado');
  await page.getByRole('combobox',{name:'Paleta de colores',exact:true}).selectOption('fucsia');
  await page.getByRole('button',{name:'Agregar color',exact:true}).click();
  expect((await page.evaluate(()=>window.editor.serialize())).map(row=>row.Color)).toContain('fucsia');
  await page.getByRole('group',{name:'Ver fotos por color',exact:true}).getByRole('button',{name:'fucsia',exact:true}).click();
  await page.getByRole('checkbox',{name:'Asignar foto 1 a fucsia',exact:true}).check();
  expect((await page.evaluate(()=>window.editor.serialize())).find(row=>row.Color==='fucsia').imageUrls.some(url=>url.endsWith('/gold1.svg'))).toBe(true);
});

for (const width of [390,1440]) test(`color descriptivo sincroniza foto responsive y miniatura en ${width}px`, async({page})=>{
  await page.setViewportSize({width,height:900});
  await page.route('**/minimal-product-fixture',r=>r.fulfill({contentType:'text/html',body:minimalFixture}));
  await page.route('**/gallery-fixture.js',r=>r.fulfill({contentType:'text/javascript',body:harness.replaceAll('Color:', "'Color de la correa':")}));
  await page.route(/\/(gold|silver)\d\.svg$/,r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>'}));
  await page.goto('/minimal-product-fixture');await page.waitForFunction(()=>window.fixtureReady);
  await expect(page.locator('#product-variants .tt-variant-label')).toHaveText('Color');
  await page.locator('#product-variants').getByRole('button',{name:'Plateado',exact:true}).click();
  await expect(page.locator('#gallery-thumbs .active')).toHaveAttribute('data-src',/silver1.svg$/);
  await expect(page.locator('#gallery-thumbs .active')).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Ver imagen 2',exact:true}).click();
  await expect(page.locator('#product-variants').getByRole('button',{name:'Dorado',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#gallery-main img')).toHaveAttribute('srcset',/gold2.svg/);
  await expect.poll(()=>page.locator('#gallery-main img').evaluate(img=>img.currentSrc)).toMatch(/gold2.svg$/);
  const plateado=page.locator('#product-variants').getByRole('button',{name:'Plateado',exact:true});
  expect(await plateado.locator('.tt-color-swatch').evaluate(n=>getComputedStyle(n).backgroundImage)).toBe('none');
});
