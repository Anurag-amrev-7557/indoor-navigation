import type { ProjectFloorplanEntry } from './state.js';

const DB_NAME = 'indoornav-author-images';
const STORE_NAME = 'floorplans';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB open failed'));
    };
  });
}

/**
 * Saves a level's floorplan image entry to IndexedDB.
 */
export async function saveFloorplanToIdb(
  levelOrdinal: number,
  entry: ProjectFloorplanEntry,
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(entry, String(levelOrdinal));
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('IndexedDB write failed'));
    };
  });
}

/**
 * Loads all saved floorplan images from IndexedDB keyed by `levelOrdinal`.
 */
export async function loadAllFloorplansFromIdb(): Promise<Record<number, ProjectFloorplanEntry>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.openCursor();
    const result: Record<number, ProjectFloorplanEntry> = {};

    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor !== null) {
        const ord = Number(cursor.key);
        if (Number.isInteger(ord)) {
          result[ord] = cursor.value as ProjectFloorplanEntry;
        }
        cursor.continue();
      } else {
        db.close();
        resolve(result);
      }
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('IndexedDB read failed'));
    };
  });
}
