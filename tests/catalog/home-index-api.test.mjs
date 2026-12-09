import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
import {homeProductIndex} from '../../cloudflare/indice-inicio.mjs';
import {productIsPublished} from '../../js/core/store/estado-editorial-producto.mjs';
import {wristCategory,unifyWristCollections} from '../../js/core/store/categorias-pulseras.mjs';
const source=fs.readFileSync('functions/api/public-catalog.js','utf8').replace(/^import[\s\S]*?;\r?\n/gm,'').replaceAll('export ','');
test('índice público omite fichas, conserva más de mil IDs y reutiliza snapshot del catálogo completo',async()=>{
 const cached=new Map();let reads=0;
 const context={URL,Request,Response,Headers,console,homeProductIndex,productIsPublished,wristCategory,unifyWristCollections,rateLimit:()=>({allowed:true}),decodeFirestoreFields:v=>v,
  firestoreAdminListAll:async(_env,resource,max,options)=>{reads++;assert.equal(resource,'products');assert.ok(max>=1501);assert.equal(options.failOnTruncation,true);return Array.from({length:1501},(_,i)=>({name:'products/p'+i,fields:{name:'Anillo '+i,category:'anillos',price:25000,stock:1,active:true,imageUrl:i===0?'/cover.svg':'',description:'X'.repeat(1000),internalNotes:'privado'}}));},
  caches:{default:{match:async key=>cached.get(key.url)?.clone(),put:async(key,value)=>cached.set(key.url,value)}}};
 vm.createContext(context);vm.runInContext(source,context);
 const request=qs=>context.onRequest({request:new Request('https://example.test/api/public-catalog?resource=products'+qs),env:{}});
 const home=await request('&view=home-index');const index=await home.json();assert.equal(index.items.length,1501);assert.equal(index.items.find(row=>row.id==='p0').data.collectionImage,'https://example.test/cover.svg');assert.equal(index.items[0].data.description,undefined);assert.equal(index.items[0].data.internalNotes,undefined);
 const full=await request('');const all=await full.json();assert.equal(all.items.length,1501);assert.equal(reads,1);assert.ok(all.items[0].data.description);assert.equal(all.items[0].data.internalNotes,undefined);
 assert.equal((await request('&view=home-index&id=x')).status,400);
});

test('el recorrido real rechaza truncamientos y permite un catálogo exactamente dentro del presupuesto',async()=>{
 const helper=fs.readFileSync('cloudflare/firebase-admin-ligero.js','utf8');
 const fn=helper.slice(helper.indexOf('export async function firestoreAdminListAll'),helper.indexOf('function encodeFirestoreValue')).replace('export ','');
 let truncated=true;
 const runtime={URLSearchParams,parseServiceAccount:()=>({}),getGoogleAccessToken:async()=> 'fixture',FIRESTORE_SCOPE:'fixture',firestoreDocUrl:()=> 'https://fixture.invalid/products',fetch:async()=>({ok:true,status:200,json:async()=>({documents:[{name:'one'},{name:'two'}],...(truncated?{nextPageToken:'more'}:{})})})};
 vm.createContext(runtime);vm.runInContext(fn,runtime);
 await assert.rejects(()=>runtime.firestoreAdminListAll({},'products',2,{failOnTruncation:true}),/no se publica un catálogo parcial/);
 truncated=false;assert.equal((await runtime.firestoreAdminListAll({},'products',2,{failOnTruncation:true})).length,2);
});

test('el catálogo completo amortiza escaneos sin extender el caché público de fichas y tienda', async () => {
 const cached = new Map();
 let now = 0;
 let scans = 0;
 let quotaExceeded = false;
 const product = { name: 'products/anillo', fields: { name: 'Anillo', active: true, price: 25000 } };
 const runtime = vm.createContext({
  URL, Request, Response, Headers, homeProductIndex, productIsPublished, wristCategory, unifyWristCollections,
  console: { error() {} }, rateLimit: () => ({ allowed: true }), decodeFirestoreFields: fields => fields,
  async firestoreAdminGet(_env, path) {
   return path === 'settings/storeGate' ? { fields: { storeOpen: true } } : product;
  },
  async firestoreAdminListAll() {
   scans++;
   if (quotaExceeded) throw Object.assign(new Error('Fixture: Firestore 429'), { status: 429 });
   return [product];
  },
  caches: { default: {
   async match(key) {
    const hit = cached.get(key.url);
    return hit?.until > now ? hit.response.clone() : undefined;
   },
   async put(key, response) {
    const seconds = Number(response.headers.get('cache-control').match(/s-maxage=(\d+)/)[1]);
    cached.set(key.url, { response, until: now + seconds });
   },
  } },
 });
 vm.runInContext(source, runtime);
 const request = query => runtime.onRequest({
  request: new Request('https://example.test/api/public-catalog?' + query),
  env: {},
 });
 const catalog = 'resource=products';
 const home = catalog + '&view=home-index';
 const productUrl = catalog + '&id=anillo';
 const gate = 'resource=storeGate';
 const first = await request(home);
 assert.equal(first.status, 200);
 assert.match(first.headers.get('cache-control'), /s-maxage=10$/);
 await request(productUrl);
 await request(gate);
 now = 11;
 const full = await request(catalog);
 assert.equal(full.headers.get('x-tintin-cache'), 'hit');
 assert.match(full.headers.get('cache-control'), /s-maxage=10$/);
 assert.equal((await request(home)).headers.get('x-tintin-cache'), 'hit');
 assert.equal(scans, 1);
 assert.equal((await request(productUrl)).headers.get('x-tintin-cache'), 'miss');
 assert.equal((await request(gate)).headers.get('x-tintin-cache'), 'miss');

 now = 61;
 quotaExceeded = true;
 const failed = await request(catalog);
 assert.equal(failed.status, 502);
 assert.equal(failed.headers.get('cache-control'), 'no-store');
 quotaExceeded = false;
 assert.equal((await request(catalog)).status, 200);
 assert.equal((await request(home)).status, 200);
 assert.equal(scans, 3, 'el fallo no se cachea y la recuperación reutiliza un escaneo');
});
