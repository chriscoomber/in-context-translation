/* IndexedDB: the tool's working project, and captures waiting to be added. */
let dbPromise;
function db() {
  return (dbPromise ||= new Promise((ok, no) => {
    const r = indexedDB.open('in-context', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('inbox', { autoIncrement: true }); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  }));
}
async function dbRun(store, mode, fn) {
  const tx = (await db()).transaction(store, mode);
  const req = fn(tx.objectStore(store));
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(req && req.result);
    tx.onerror = tx.onabort = () => no(tx.error || new Error('Storage failed'));
  });
}
const kvGet = (k) => dbRun('kv', 'readonly', (s) => s.get(k));
const kvSet = (k, v) => dbRun('kv', 'readwrite', (s) => s.put(v, k));
