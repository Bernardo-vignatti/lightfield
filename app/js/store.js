// IndexedDB persistence: session metadata + original image blobs. Nothing leaves the device.
const DB = 'lightfield', VERSION = 1;
let dbp = null;

function open() {
  return dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => { r.result.createObjectStore('sessions', { keyPath: 'id' }); r.result.createObjectStore('blobs'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), s = t.objectStore(store), out = fn(s);
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transação abortada (armazenamento cheio?)'));
  });
}

export const saveSession = s => tx('sessions', 'readwrite', st => st.put(structuredClone({ ...s, updatedAt: Date.now() })));
export const getSession = id => tx('sessions', 'readonly', st => st.get(id));
export const listSessions = async () => (await tx('sessions', 'readonly', st => st.getAll())).sort((a, b) => b.updatedAt - a.updatedAt);
export const putBlob = (key, blob) => tx('blobs', 'readwrite', st => st.put(blob, key));
export const getBlob = key => tx('blobs', 'readonly', st => st.get(key));
export const deleteBlob = key => tx('blobs', 'readwrite', st => st.delete(key));
export async function deleteSession(id) {
  await tx('blobs', 'readwrite', st => st.delete(IDBKeyRange.bound(id + '/', id + '/\uffff')));
  await tx('sessions', 'readwrite', st => st.delete(id));
}

export async function storageInfo() {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => null);
  return { usage: est?.usage ?? null, quota: est?.quota ?? null, persisted };
}
export const requestPersist = () => navigator.storage?.persist?.().catch(() => false) ?? Promise.resolve(false);
