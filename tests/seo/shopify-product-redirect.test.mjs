import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLegacyProduct, legacyProductHandleAliases, normalizeShopifyHandle } from '../../functions/products/[handle].js';

test('Shopify handles with underscores normalize to the legacy alias format', () => {
  assert.equal(normalizeShopifyHandle('sin-nombre-21feb_17-25'), 'sin-nombre-21feb-17-25');
  assert.equal(normalizeShopifyHandle('gafas__royal'), 'gafas-royal');
  assert.equal(normalizeShopifyHandle('invalid/handle'), '');
});

test('legacy product aliases include the Shopify handle preserved by import', () => {
  const aliases = legacyProductHandleAliases({
    name: 'Collar Ismera',
    sourceMetadata: { platform: 'shopify', handle: 'collar-ismera-1' },
  });

  assert.deepEqual(aliases, ['collar-ismera-1', 'collar-ismera']);
});

test('legacy product aliases normalize alternate fields and de-duplicate equivalent slugs', () => {
  const aliases = legacyProductHandleAliases({
    name: 'Reloj Violette',
    source_metadata: { handle: 'reloj-violette' },
    shopifyHandle: 'legacy item #1',
  });

  assert.deepEqual(aliases, ['legacy-item-1', 'reloj-violette']);
});


test('aliases antiguos y rutas inexistentes reutilizan un escaneo sin almacenar documentos', async () => {
  const entries = new Map();
  let scans = 0;
  const options = {
    lookup: {
      get: async () => null,
      find: async (_env, _collection, _fields, handle) => handle === 'collar'
        ? { name: 'products/exact-match' }
        : null,
      list: async () => {
        scans++;
        return [
          { name: 'products/first', fields: { name: { stringValue: 'Collar' }, title: { stringValue: 'Alias viejo' }, internal: { stringValue: 'private-field' } } },
          { name: 'products/second', fields: { name: { stringValue: 'Alias viejo' } } },
        ];
      },
    },
    cacheStorage: { open: async () => ({
      match: async key => entries.get(key.url)?.clone(),
      put: async (key, response) => { entries.set(key.url, response.clone()); },
    }) },
  };
  const lookup = handle => handleLegacyProduct({
    request: new Request(`https://shop.test/products/${handle}`),
    params: { handle },
    env: {},
  }, options);
  const alias = await lookup('alias-viejo');
  assert.equal(alias.status, 301);
  assert.equal(new URL(alias.headers.get('location')).searchParams.get('id'), 'first');
  assert.equal((await lookup('no-existe')).status, 404);
  assert.equal(new URL((await lookup('collar')).headers.get('location')).searchParams.get('id'), 'exact-match');
  assert.equal(scans, 1);
  const cached = [...entries.values()][0];
  assert.match(cached.headers.get('cache-control'), /max-age=(299|300)$/);
  assert.deepEqual(await cached.json(), { collar: 'first', 'alias-viejo': 'first' });
});
