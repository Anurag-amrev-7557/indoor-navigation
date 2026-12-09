import type { RoutingGraph, VenueMap } from '@indoor-nav/core';

const DB_NAME = 'indoornav-app-cache';
const MAP_STORE = 'maps';
const LOG_STORE = 'session-logs';
const ACTIVE_LOG_KEY = 'latest-session';
const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB cap

export interface CachedMapEntry {
  cacheKey: string;
  map: VenueMap;
  graph: RoutingGraph;
}

export function buildMapCacheKey(map: VenueMap, graph: RoutingGraph): string {
  return `${map.id}:${map.schemaVersion}:${graph.schemaVersion}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MAP_STORE)) {
        db.createObjectStore(MAP_STORE);
      }
      if (!db.objectStoreNames.contains(LOG_STORE)) {
        db.createObjectStore(LOG_STORE);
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

export async function loadCachedMap(cacheKey: string): Promise<CachedMapEntry | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MAP_STORE, 'readonly');
    const req = tx.objectStore(MAP_STORE).get(cacheKey);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as CachedMapEntry | undefined) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('IndexedDB read failed'));
    };
  });
}

export async function saveCachedMap(entry: CachedMapEntry): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MAP_STORE, 'write' in txFallback ? 'readwrite' : 'readwrite');
    tx.objectStore(MAP_STORE).put(entry, entry.cacheKey);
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

const txFallback = {};

export async function flushSessionLogToIdb(ndjson: string): Promise<boolean> {
  const capped =
    ndjson.length > MAX_LOG_BYTES ? ndjson.slice(ndjson.length - MAX_LOG_BYTES) : ndjson;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOG_STORE, 'readwrite');
    tx.objectStore(LOG_STORE).put(capped, ACTIVE_LOG_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve(ndjson.length <= MAX_LOG_BYTES);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('IndexedDB log write failed'));
    };
  });
}

export async function loadSessionLogFromIdb(): Promise<string | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOG_STORE, 'readonly');
    const req = tx.objectStore(LOG_STORE).get(ACTIVE_LOG_KEY);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as string | undefined) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('IndexedDB log read failed'));
    };
  });
}

export async function deleteSessionLogFromIdb(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOG_STORE, 'readwrite');
    tx.objectStore(LOG_STORE).delete(ACTIVE_LOG_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('IndexedDB log delete failed'));
    };
  });
}
