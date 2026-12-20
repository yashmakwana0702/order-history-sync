import type { PlatformId, RawOrder, SyncState } from './types';

const DB_NAME = 'order-history-sync';
const DB_VERSION = 1;
export const RAW_STORE = 'raw';
export const SYNC_STORE = 'sync';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RAW_STORE)) {
        db.createObjectStore(RAW_STORE, { keyPath: ['platform', 'orderId'] });
      }
      if (!db.objectStoreNames.contains(SYNC_STORE)) {
        db.createObjectStore(SYNC_STORE, { keyPath: 'platform' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = run(tx.objectStore(storeName));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const rawStore = {
  put: (order: RawOrder) => withStore<IDBValidKey>(RAW_STORE, 'readwrite', (s) => s.put(order)),
  get: (platform: PlatformId, orderId: string) =>
    withStore<RawOrder | undefined>(RAW_STORE, 'readonly', (s) => s.get([platform, orderId])),
  getAll: () => withStore<RawOrder[]>(RAW_STORE, 'readonly', (s) => s.getAll()),
  getAllForPlatform: async (platform: PlatformId) =>
    (await rawStore.getAll()).filter((r) => r.platform === platform),
};

export const syncStore = {
  put: (state: SyncState) => withStore<IDBValidKey>(SYNC_STORE, 'readwrite', (s) => s.put(state)),
  get: (platform: PlatformId) =>
    withStore<SyncState | undefined>(SYNC_STORE, 'readonly', (s) => s.get(platform)),
  getAll: () => withStore<SyncState[]>(SYNC_STORE, 'readonly', (s) => s.getAll()),
};
