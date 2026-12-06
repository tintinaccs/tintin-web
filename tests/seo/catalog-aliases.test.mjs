import test from 'node:test';
import assert from 'node:assert/strict';
import { redirectPublicAlias } from '../../functions/lib/canonical-public-route.mjs';
import { onRequest as catalog } from '../../functions/catalogo.js';
import { onRequest as wildcardPage } from '../../functions/[page].js';
import { onRequest as about } from '../../functions/nosotros.js';
import { onRequest as aboutHtml } from '../../functions/nosotros.html.js';

const home = 'https://tintinaccs.com';
const req = (path, opts) => new Request(path.startsWith('https://') ? path : home + path, opts);

test('redirige solo los alias públicos comprobados y conserva los bytes de campañas y filtros', async () => {
  const cases = [
    [wildcardPage, '/catalogo.html?utm_source=mail+uno&cat=aros&cat=collares&page=1&gclid=1%2B2', '/catalogo?utm_source=mail+uno&cat=aros&cat=collares&gclid=1%2B2'],
    [catalog, '/catalogo?page=1&gclid=a%26b&q=ni%C3%B1a&stock=1', '/catalogo?gclid=a%26b&q=ni%C3%B1a&stock=1'],
    [catalog, '/catalogo?page=1', '/catalogo'],
    [catalog, '/catalogo.html?page=1&page=2&cat=anillos', '/catalogo?page=1&page=2&cat=anillos'],
    [wildcardPage, '/catalogo.html?p%61ge=1&utm_medium=a&fbclid=x&fbclid=y', '/catalogo?p%61ge=1&utm_medium=a&fbclid=x&fbclid=y'],
    [about, '/nosotros?utm_source=a&page=1&next=https%3A%2F%2Fexample.test', '/about?utm_source=a&page=1&next=https%3A%2F%2Fexample.test'],
    [aboutHtml, '/nosotros.html?utm_source=a%20b&utm_source=c', '/about?utm_source=a%20b&utm_source=c'],
  ];
  for (const method of ['GET','HEAD']) {
    for (const [handler,path,target] of cases) {
      const request = req(path,{method,headers:{'Sec-Fetch-Dest':'document'}});
      const result = await handler({request,env:new Proxy({}, {get(){assert.fail('Un alias no lee ASSETS, OAuth ni Firestore');}})});
      assert.equal(result.status,308,path);
      assert.equal(result.headers.get('location'),home+target,path);
      assert.equal(result.headers.get('cache-control'),'no-store');
      assert.equal(await result.text(),'');
      assert.equal(redirectPublicAlias(req(target)),null,'sin segunda redirección');
    }
  }
});

test('no redirige la URL canónica, página real 2, rutas ajenas, origen técnico ni previsualizaciones', async () => {
  const cases = [
    ['/catalogo'], ['/catalogo/?page=1'], ['/catalogo?cat=aros&page=2'], ['/catalogo?page=1&page=2'],
    ['/catalogo?search=preview'], ['/catalogo?page=01'], ['/about'], ['/catalogo/subruta'], ['/nosotros-prueba'],
    ['/nosotros.html?ttVisualPreview=1'], ['/catalogo.html?%74tVisualPreview=1'],
    ['/catalogo?page=1&draft=1'], ['/catalogo.html?mode=normal&editor=1'],
    ['/catalogo.html',{headers:{'Sec-Fetch-Dest':'iframe'}}],
    ['/catalogo.html?%74tVisualPreview=1&cat=aros',{headers:{'Sec-Fetch-Dest':'document'}}],
    ['/catalogo.html?ttVisualPreview=1',{headers:{'Sec-Fetch-Dest':'iframe'}}],
    ['/nosotros.html',{headers:{'Sec-Fetch-Dest':'frame'}}],
    ['/catalogo.html',{headers:{'Sec-Fetch-Dest':'empty'}}],
    ['/nosotros.html',{headers:{Authorization:'fixture-no-real'}}],
    ['/catalogo.html',{method:'POST'}],
    ['https://tintinaccesorios.pages.dev/catalogo.html'],
    ['https://preview.tintinaccesorios.pages.dev/nosotros.html'],
    ['https://www.tintinaccs.com/catalogo.html'],
  ];
  for(const [path,opts] of cases) assert.equal(redirectPublicAlias(req(path,opts)),null,path);
  const fallback = req('/nosotros.html?ttVisualPreview=1');
  let calls=0;
  const response=await aboutHtml({request:fallback,env:{ASSETS:{fetch(input){ assert.equal(input,fallback);calls++;return new Response('original'); }}}});
  assert.equal(calls,1);
  assert.equal(await response.text(),'original');
  const {readFileSync}=await import('node:fs');
  const routes=JSON.parse(readFileSync(new URL('../../_routes.json',import.meta.url),'utf8')).include;
  assert.ok(routes.includes('/catalogo')&&routes.includes('/catalogo.html')&&routes.includes('/nosotros*'));
  assert.ok(!routes.includes('/catalogo*'),'no amplía el middleware');
  assert.equal(routes.length,100);

});
