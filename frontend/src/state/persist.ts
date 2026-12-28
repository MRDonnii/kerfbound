/** Lille lager i browseren (IndexedDB). Rummer også store fotos, som localStorage ikke kan. */
const DB = 'kerfbound';
const TABLE = 'kladde';
let opening: Promise<IDBDatabase> | null = null;

const open = () =>
  (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(TABLE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  }));

async function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(TABLE, mode);
    const req = work(tx.objectStore(TABLE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
  });
}

export const draft = {
  get: <T,>(key: string) => run<T | undefined>('readonly', (t) => t.get(key)),
  set: (key: string, value: unknown) => run('readwrite', (t) => t.put(value, key)),
  remove: (key: string) => run('readwrite', (t) => t.delete(key)),
};
