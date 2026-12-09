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
