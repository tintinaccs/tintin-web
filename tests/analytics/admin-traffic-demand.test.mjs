import test from 'node:test';
import assert from 'node:assert/strict';
import { readTrafficHistory } from '../../js/admin/statistics/historial-trafico.mjs';

const document = id => ({ id, data: () => ({ value: id }) });

test('el histórico abandona la lectura cuando deja de estar visible', async () => {
  let visible = false;
  let reads = 0;
  const readPage = async () => {
    reads++;
    visible = false;
    return { docs: Array.from({ length: 500 }, (_, i) => document(String(i))) };
  };
  assert.equal(await readTrafficHistory(['ayer'], { readPage, active: () => visible }), null);
  assert.equal(reads, 0);
  visible = true;
  assert.equal(await readTrafficHistory(['ayer', 'anteayer'], { readPage, active: () => visible }), null);
  assert.equal(reads, 1);
});

test('el histórico visible conserva orden y cursor de los documentos', async () => {
  const queries = [];
  const first = Array.from({ length: 500 }, (_, i) => document(String(i)));
  const sessions = await readTrafficHistory(['ayer', 'hoy'], {
    active: () => true,
    async readPage(day, cursor) {
      queries.push([day, cursor?.id]);
      return { docs: day === 'ayer' && !cursor ? first : [document(day)] };
    },
  });
  assert.deepEqual(queries, [['ayer', undefined], ['ayer', '499'], ['hoy', undefined]]);
  assert.deepEqual(sessions.at(-1), { id: 'hoy', value: 'hoy' });
});

test('el presupuesto de lectura cubre el rango entero y no publica cifras parciales', async () => {
  const queries = [];
  await assert.rejects(readTrafficHistory(['ayer', 'hoy'], {
    active: () => true,
    async readPage(day, cursor, pageSize) {
      queries.push([day, cursor?.id, pageSize]);
      const length = day === 'ayer' ? 499 : pageSize;
      return { docs: Array.from({ length }, (_, i) => document(String(i))) };
    },
  }), /límite seguro/);
  assert.equal(queries.length, 11);
  assert.equal(queries.reduce((count, [day, , size]) => count + (day === 'ayer' ? 499 : size), 0), 5000);
  assert.deepEqual(queries.at(-1), ['hoy', '499', 1]);
});
