/**
 * IndexedDB of the extension origin. Content scripts cannot read it (unlike
 * chrome.storage.local), so the connect token and the ledger live here.
 */

const DB = "quon-ext";
// 2 had a store for synced QUON data, taken out again; 3 removes it. A lower
// number than the browser already has would not open at all.
const VERSION = 3;

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("scopes")) db.createObjectStore("scopes");
      if (db.objectStoreNames.contains("blobs")) db.deleteObjectStore("blobs");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

function run<T>(
  store: "kv" | "scopes",
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export const kv = {
  get: <T>(key: string) => run<T | undefined>("kv", "readonly", (s) => s.get(key)),
  set: (key: string, value: unknown) => run("kv", "readwrite", (s) => s.put(value, key)),
  delete: (key: string) => run("kv", "readwrite", (s) => s.delete(key)),
};

export const scopes = {
  get: <T>(key: string) => run<T | undefined>("scopes", "readonly", (s) => s.get(key)),
  set: (key: string, value: unknown) => run("scopes", "readwrite", (s) => s.put(value, key)),
  delete: (key: string) => run("scopes", "readwrite", (s) => s.delete(key)),
  keys: () => run<IDBValidKey[]>("scopes", "readonly", (s) => s.getAllKeys()),
  clear: () => run("scopes", "readwrite", (s) => s.clear()),
};
