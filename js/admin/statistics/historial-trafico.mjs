export const TRAFFIC_HISTORY_PAGE_SIZE = 500;
export const TRAFFIC_HISTORY_MAX_DOCS = 5000;

export async function readTrafficHistory(dayKeys, { readPage, active }) {
  const sessions = [];
  for (const day of dayKeys) {
    let cursor;
    while (active()) {
      const pageSize = Math.min(TRAFFIC_HISTORY_PAGE_SIZE, TRAFFIC_HISTORY_MAX_DOCS - sessions.length);
      if (!pageSize) {
        // Sin una lectura adicional no podemos distinguir un histórico
        // completo de uno recortado. Nunca calcular cifras parciales.
        throw new Error('El historial supera el límite seguro. Elegí un período más corto.');
      }
      const snapshot = await readPage(day, cursor, pageSize);
      if (!active()) return null;
      const documents = snapshot.docs;
      if (documents.length > pageSize) throw new Error('Página de historial fuera del límite seguro.');
      sessions.push(...documents.map(item => ({ id: item.id, ...item.data() })));
      if (documents.length < pageSize) break;
      cursor = documents.at(-1);
    }
    if (!active()) return null;
  }
  return sessions;
}
