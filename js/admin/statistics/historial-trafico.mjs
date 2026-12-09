export async function readTrafficHistory(dayKeys, { readPage, active }) {
  const sessions = [];
  for (const day of dayKeys) {
    let cursor;
    for (let read = 0; read < 5000; read += 500) {
      if (!active()) return null;
      const snapshot = await readPage(day, cursor);
      if (!active()) return null;
      const documents = snapshot.docs;
      sessions.push(...documents.map(item => ({ id: item.id, ...item.data() })));
      if (documents.length < 500) break;
      cursor = documents.at(-1);
    }
  }
  return sessions;
}
