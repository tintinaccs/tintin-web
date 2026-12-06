const {test,expect}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const destinationRuntime=fs.readFileSync(path.join(root,'js/core/auth/destino-admin.mjs'),'utf8').replace(/^export /gm,'');
const runtime=destinationRuntime+'\n'+fs.readFileSync(path.join(root,'js/admin/notifications/enlace-pedido-push.js'),'utf8').replace(/^import .*;\r?$/gm,'');
const orderId='fixture_order_123456';
async function load(page,width=390){
 await page.setViewportSize({width,height:844});
 await page.route('https://push.test/**',route=>route.fulfill({contentType:'text/html',body:'<main><section id="section-pedidos"></section></main>'}));
 await page.goto('https://push.test/admin.html?section=pedidos&order='+orderId);
 await page.evaluate(()=>{
  window.setInterval=fn=>{window.poll=fn;return 1;};window.clearInterval=()=>{window.poll=null;};
  window.opened=[];window.openOrderEdit=id=>window.opened.push(id);
  window.consumers=new Set();window.stopped=0;window.retries=0;
  window.publish=snapshot=>{window.snapshot=snapshot;for(const consume of window.consumers)consume(snapshot);};
  window.snapshot={uid:'admin_fixture',ready:false};
  window.TintinAdminOrders={get:id=>window.snapshot.ready?{id}:undefined,subscribe(consume){window.consumers.add(consume);consume(window.snapshot);return()=>{window.consumers.delete(consume);window.stopped++;};},retry(){window.retries++;}};
 });
 await page.addScriptTag({content:runtime});
}
for(const width of [320,768,1024,1440]){
 test(`push abre el pedido con snapshot tardío sin recargar a ${width}px`,async({page})=>{
  await load(page,width);
  await page.evaluate(()=>{for(let i=0;i<61;i++)window.poll?.();});
  await expect(page.locator('#push-order-status')).toContainText('todavía está cargando');
  expect(await page.evaluate(()=>sessionStorage.getItem('tt_push_pending_order'))).toContain(orderId);
  await page.evaluate(()=>window.publish({uid:'admin_fixture',ready:true}));
  expect(await page.evaluate(()=>window.opened)).toEqual([orderId]);
  expect(new URL(page.url()).searchParams.has('order')).toBe(false);
  expect(await page.evaluate(()=>window.consumers.size)).toBe(0);
  await page.evaluate(()=>window.publish({uid:'admin_fixture',ready:true}));
  expect(await page.evaluate(()=>window.opened)).toEqual([orderId]);
 });
}
test('error de red conserva destino, reintento y suscripción sin duplicarla',async({page})=>{
 await load(page);
 await page.evaluate(()=>window.publish({uid:'admin_fixture',ready:false,error:'unavailable'}));
 await page.getByRole('button',{name:'Reintentar abrir pedido'}).click();
 expect(await page.evaluate(()=>window.retries)).toBe(1);
 expect(await page.evaluate(()=>window.consumers.size)).toBe(1);
 await page.evaluate(()=>window.publish({uid:'admin_fixture',ready:true}));
 expect(await page.evaluate(()=>window.opened)).toEqual([orderId]);
});
test('no abre datos de una sesión sin confirmar',async({page})=>{
 await load(page);
 await page.evaluate(()=>window.publish({uid:'',ready:true}));
 expect(await page.evaluate(()=>window.opened)).toEqual([]);
 expect(await page.evaluate(()=>sessionStorage.getItem('tt_push_pending_order'))).toContain(orderId);
});

async function loadRecordDestination(page, section, key, width=390) {
 await page.setViewportSize({width,height:844});
 await page.route('https://destination.test/**',route=>route.fulfill({contentType:'text/html',body:`<main><section class="adm-section active" id="section-${section}"></section></main>`}));
 await page.goto(`https://destination.test/admin?section=${section}&${key}=record_fixture_123`);
 await page.evaluate(()=>{
  window.calls=[];window.setInterval=fn=>{window.poll=fn;return 1;};window.clearInterval=()=>{window.poll=null;};
  window.openClientFichaByUid=async id=>{window.calls.push(['user',id]);return true;};
  window.TintinAdminEngagement={openNotificationTarget:async(kind,id)=>{window.calls.push([kind,id]);return true;}};
  window.TintinWholesaleOpenQuote=async id=>{window.calls.push(['quote',id]);return true;};
 });
 await page.addScriptTag({content:runtime});
}
for(const width of [320,768,1440]) for(const [section,key] of [['usuarios','user'],['me-gusta','like'],['resenas','review'],['resenas','report'],['mayoristas','quote']]) {
 test(`push ${key}: espera login y abre la ficha exacta una vez a ${width}px`,async({page})=>{
  await loadRecordDestination(page,section,key,width);
  expect(await page.evaluate(()=>window.calls)).toEqual([]);
  expect(await page.evaluate(()=>sessionStorage.getItem('tt_admin_return_target'))).toContain('record_fixture_123');
  await page.evaluate(()=>document.documentElement.classList.add('adm-auth-ready'));
  await expect.poll(()=>page.evaluate(()=>window.calls)).toEqual([[key,'record_fixture_123']]);
  expect(new URL(page.url()).searchParams.has(key)).toBe(false);
  expect(await page.evaluate(()=>sessionStorage.getItem('tt_admin_return_target'))).toBeNull();
  await page.evaluate(()=>window.poll?.());
  expect(await page.evaluate(()=>window.calls.length)).toBe(1);
 });
}

test('una ficha con error conserva el destino y permite reintentar sin otro login',async({page})=>{
 await loadRecordDestination(page,'usuarios','user');
 await page.evaluate(()=>{window.openClientFichaByUid=async()=>false;document.documentElement.classList.add('adm-auth-ready');});
 await expect(page.getByRole('button',{name:'Reintentar abrir ficha'})).toBeVisible();
 expect(new URL(page.url()).searchParams.get('user')).toBe('record_fixture_123');
 await page.evaluate(()=>{window.openClientFichaByUid=async id=>{window.calls.push(['user',id]);return true;};});
 await page.getByRole('button',{name:'Reintentar abrir ficha'}).click();
 await expect.poll(()=>page.evaluate(()=>window.calls)).toEqual([['user','record_fixture_123']]);
});

test('un controlador que llega después del plazo abre la ficha sin perder el destino',async({page})=>{
 await loadRecordDestination(page,'usuarios','user');
 await page.evaluate(()=>{
  delete window.openClientFichaByUid;document.documentElement.classList.add('adm-auth-ready');
  for(let i=0;i<61;i++)window.poll?.();
 });
 await expect(page.getByRole('button',{name:'Reintentar abrir ficha'})).toBeVisible();
 await page.evaluate(()=>{
  window.openClientFichaByUid=async id=>{window.calls.push(['user',id]);return true;};
  window.dispatchEvent(new Event('tintin:admin-ficha-source'));
 });
 await expect.poll(()=>page.evaluate(()=>window.calls)).toEqual([['user','record_fixture_123']]);
});

test('no abre fichas si el guard denegó la sección ni retoma un pedido anterior',async({page})=>{
 await loadRecordDestination(page,'usuarios','user');
 await page.evaluate(()=>{
  sessionStorage.setItem('tt_push_pending_order',JSON.stringify({orderId:'old_order_123456',at:Date.now()}));
  document.querySelector('section').id='section-dashboard';document.documentElement.classList.add('adm-auth-ready');
 });
 await page.evaluate(()=>window.poll?.());
 expect(await page.evaluate(()=>window.calls)).toEqual([]);
 expect(new URL(page.url()).searchParams.get('user')).toBe('record_fixture_123');
});

test('retoma el destino tras navegar al login y volver sin from desde el proveedor',async({page})=>{
 await loadRecordDestination(page,'usuarios','user');
 await page.goto('https://destination.test/login');
 await page.addScriptTag({content:destinationRuntime});
 const target=await page.evaluate(()=>pendingAdminDestination(sessionStorage,location.origin));
 expect(target).toBe('/admin?section=usuarios&user=record_fixture_123');
 await page.goto('https://destination.test'+target);
 await page.evaluate(()=>{
  window.calls=[];window.openClientFichaByUid=async id=>{window.calls.push(id);return true;};
  document.documentElement.classList.add('adm-auth-ready');
 });
 await page.addScriptTag({content:runtime});
 await expect.poll(()=>page.evaluate(()=>window.calls)).toEqual(['record_fixture_123']);
});

const {load: loadPanel}=require('./helpers/admin-panel-fixture.cjs');
test('favicons blancos sobre círculo rosa y apps conservan sus variantes de marca',async({page})=>{
 await loadPanel(page,390);
 for(const file of ['manifest.json','admin-manifest.json']) {
  const manifest=JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
  expect(manifest.theme_color).toBe('#F8AACA');
  expect(manifest.icons.some(icon=>icon.purpose==='maskable')).toBe(true);
  for(const icon of manifest.icons) expect(icon.src).toMatch(/assets-tintin\/images\/admin\/(?:push-icon-192|app-icon-(?:maskable-)?512)\.png\?v=tintin-20261021-iconos-rosa-1$/);
 }
 const pixels=await page.evaluate(async()=>{
  const result=[];
  for(const name of ['/assets-tintin/images/admin/push-icon-192.png','/assets-tintin/images/admin/app-icon-512.png','/assets-tintin/images/admin/app-icon-maskable-512.png','/assets-tintin/images/admin/push-badge-96.png','/apple-touch-icon.png','/favicon-192x192.png','/favicon-512x512.png','/favicon-16x16.png','/favicon-32x32.png','/favicon.ico']) {
   const image=new Image();image.src=name+'?v=tintin-20261021-iconos-rosa-1';await image.decode();
   const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
   const context=canvas.getContext('2d');context.drawImage(image,0,0);
   const data=context.getImageData(0,0,image.width,image.height).data;
   let white=0,pink=0,lightInk=0,left=image.width,right=0,inkTop=image.height,inkBottom=0,unsafePink=0,tail=0;
   for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
    const i=(y*image.width+x)*4;
    if(data[i+3]>200&&data[i]>250&&data[i+1]>250&&data[i+2]>250)white++;
    // El alfa original a16px mezcla el logo blanco con el círculo rosa.
    if(data[i+3]>128&&data[i]>data[i+1]+24&&data[i]>data[i+2]+12){
     pink++;
     if(!name.includes('favicon')){left=Math.min(left,x);right=Math.max(right,x+1);}
     if(!name.includes('favicon')&&y>image.height*.6&&Math.abs(x+.5-image.width/2)<image.width*.1)tail++;
     if(Math.hypot(x+.5-image.width/2,y+.5-image.height/2)>image.width*.4)unsafePink++;
    }
    if(name.includes('favicon')&&data[i+3]>128&&data[i]>=248&&data[i+1]>178&&data[i+2]>205){
     lightInk++;left=Math.min(left,x);right=Math.max(right,x+1);inkTop=Math.min(inkTop,y);inkBottom=Math.max(inkBottom,y+1);
     if(y>image.height*.6&&Math.abs(x+.5-image.width/2)<image.width*.1)tail++;
    }
   }
   const top=(Math.floor(image.width/2))*4;
   result.push({name,corner:[...data.slice(0,4)],top:[...data.slice(top,top+4)],white,pink,lightInk,centerOffset:[Math.abs((left+right)/2-image.width/2),Math.abs((inkTop+inkBottom)/2-image.height/2)],coverage:(right-left)/image.width,unsafePink,tail,size:image.width});
  }
  return result;
 });
 for(const image of pixels){
  const badge=image.name.includes('badge'),opaque=/apple-touch|maskable/.test(image.name);
  expect(image.corner,image.name).toEqual(opaque?[255,241,247,255]:[0,0,0,0]);
  if(badge){expect(image.white).toBeGreaterThan(100);continue;} // Android requires a monochrome badge.
  if(image.name.includes('favicon')){
   expect(image.pink,image.name+' círculo rosa').toBeGreaterThan(image.size*image.size*.4);
   expect(image.lightInk,image.name+' logo blanco completo').toBeGreaterThan(5);
   image.centerOffset.forEach(offset=>expect(offset,image.name+' logo centrado en ambos ejes').toBeLessThanOrEqual(1));
   // El borde semitransparente puede redondear un canal al desmultiplicar alfa.
   [248,170,202].forEach((channel,index)=>expect(Math.abs(image.top[index]-channel),image.name+' rosa del loader, sin borde').toBeLessThanOrEqual(1));
   expect(image.top[3],image.name+' antialias del círculo').toBeGreaterThanOrEqual(200);
  }else expect(image.white,image.name).toBe(0);
  expect(image.pink,image.name).toBeGreaterThan(5);
  expect(image.tail,image.name+' conserva el cuerpo completo').toBeGreaterThan(0);
  if(/favicon-(16|32)|favicon\.ico/.test(image.name))expect(image.coverage,image.name).toBeGreaterThan(.8);
  if(image.name.includes('maskable'))expect(image.unsafePink).toBe(0);
 }
});
for(const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[820,1180],[1024,768],[1180,820],[1366,768],[1440,900],[1920,1080]]) {
 test(`marca push y encabezado difuminado sin cruces a ${width}x${height}`,async({page})=>{
  await loadPanel(page,width);
  await page.setViewportSize({width,height});
  await page.locator('#adm-topbar-title').evaluate(node=>{node.textContent='Pedidos mayoristas';});
  const logo=page.locator('.tt-control-brand');
  await expect(logo).toBeVisible();
  await expect(page.locator('.adm-topbar-title .tt-control-brand')).toBeVisible();
  await expect.poll(()=>logo.evaluate(node=>node.naturalWidth)).toBe(192);
  const geometry=await page.locator('.adm-topbar').evaluate(node=>{
   const items=[...node.children].filter(item=>getComputedStyle(item).display!=='none').map(item=>{const r=item.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};});
   const style=getComputedStyle(node),paint=getComputedStyle(node,'::before');
   return {blur:paint.backdropFilter,background:paint.backgroundImage,mask:paint.maskImage,canvas:style.backgroundColor,border:style.borderBottomWidth,items,overflow:document.documentElement.scrollWidth>innerWidth+1};
  });
  if(width<=540||(width<=1024&&height<=500)) {
   expect(geometry.background).toBe('none');
   expect(geometry.mask).toBe('none');
   expect(geometry.blur).toBe('none');
   expect(geometry.border).toBe('1px');
  } else {
   expect(geometry.blur).toContain('blur(18px)');
   expect(geometry.background).toContain('linear-gradient');
   expect(geometry.mask).toContain('linear-gradient');
   expect(geometry.canvas).toBe('rgba(0, 0, 0, 0)');
   expect(geometry.border).toBe('0px');
  }
  expect(geometry.overflow).toBe(false);
  for(let i=0;i<geometry.items.length;i++)for(let j=i+1;j<geometry.items.length;j++){
   const a=geometry.items[i],b=geometry.items[j];
   if(a.width&&a.height&&b.width&&b.height) expect(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1).toBe(false);
  }
 });
}
const master=fs.readFileSync(path.join(root,'js/admin/notifications/notificaciones-push-maestro.js'),'utf8').replace(/^import .*;\r?$/gm,'');
async function loadTelemetry(page){
 await loadPanel(page,390);
 await page.evaluate(()=>{
  window.auth={currentUser:{uid:'superadmin_fixture',email:'admin@fixture.test',getIdToken:async()=> 'demo-token'}};
  window.SUPER_ADMIN='admin@fixture.test';
  window.subscribeAuthState=listener=>{listener(window.auth.currentUser);return()=>{};};
  window.apiUrl=name=>'/api/'+name;
  window.authenticatedFetch=(...args)=>window.fetch(...args);
  window.telemetryCalls=[];window.mockSettings={enabled:true,foregroundSound:'default'};window.mockDevices=[];window.mockEvents=[];
  window.fetch=async(url,init={})=>{
   window.telemetryCalls.push({url,method:init.method,body:init.body});
   const data=url.includes('push-config')?{enabled:true,vapidKey:'public-demo'}:{settings:window.mockSettings,devices:window.mockDevices,events:window.mockEvents,status:'sent',successCount:2};
   return {ok:true,json:async()=>data};
  };
  window.timers=[];window.setInterval=fn=>{window.timers.push(fn);return window.timers.length;};
 });
 await page.evaluate(source=>{const script=document.createElement('script');script.nonce='dGludGluLWZpeHR1cmU=';script.textContent=source;document.body.append(script);},master);
 await expect(page.locator('#push-master-status')).toHaveText('Activo');
 await page.evaluate(()=>document.querySelectorAll('.adm-section').forEach(node=>node.classList.toggle('active',node.id==='section-notificaciones-push')));
}
test('telemetría push se actualiza y conserva las preferencias en edición',async({page})=>{
 await loadTelemetry(page);
 await page.locator('#push-master-sound').selectOption('custom');
 await page.locator('#push-master-sound-url').fill('https://fixture.test/borrador.mp3');
 await page.evaluate(()=>{window.mockSettings={enabled:false,foregroundSound:'none'};window.mockDevices=[{id:'fixture_device',deviceLabel:'Otro teléfono',enabled:true}];for(const tick of window.timers)tick();});
 await expect(page.locator('#push-master-devices')).toContainText('Otro teléfono');
 await expect(page.locator('#push-master-status')).toHaveText('Pausado');
 await expect(page.locator('#push-master-sound-url')).toHaveValue('https://fixture.test/borrador.mp3');
 await expect(page.locator('#push-master-sound')).toHaveValue('custom');
});
test('guardar preferencias push confirma el servidor y rehabilita el botón',async({page})=>{
 await loadTelemetry(page);
 await page.locator('#btn-push-master-save').click();
 await expect(page.locator('#push-master-notice')).toHaveText('Preferencias push guardadas.');
 await expect(page.locator('#btn-push-master-save')).toBeEnabled();
 expect(await page.evaluate(()=>window.telemetryCalls.filter(call=>call.method==='POST').map(call=>JSON.parse(call.body).action))).toEqual(['save-settings']);
});

test('solo el pedido parcial recuperable muestra la acción y distingue aceptación de visualización',async({page})=>{
 await loadTelemetry(page);
 await page.evaluate(()=>{
   window.mockEvents=[
     { type:'order.created', eventId:'order.created:fixture_partial', status:'partial',successCount:1,failureCount:1,retryable:true },
     { type:'order.created', eventId:'order.created:fixture_old_partial', status:'partial',successCount:1,failureCount:1,retryable:false },
   ];
   for(const tick of window.timers)tick();
 });
 const retry=page.getByRole('button',{name:'Reintentar aviso'});
 await expect(retry).toHaveCount(1);
 await retry.click();
 await expect(page.locator('#push-master-notice')).toContainText('No confirma que el sistema lo haya mostrado.');
 expect(await page.evaluate(()=>window.telemetryCalls.filter(call=>call.method==='POST').map(call=>JSON.parse(call.body)))).toEqual([{action:'retry-order',eventId:'order.created:fixture_partial'}]);
});
