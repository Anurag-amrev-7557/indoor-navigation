/* global console */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(import.meta.dirname, '../dist');

function walkFiles(dir, prefix = '.') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, rel));
    } else if (entry.name !== 'sw.js') {
      out.push(rel);
    }
  }
  return out.sort();
}

const assets = ['./', ...walkFiles(distDir)];
const hash = createHash('sha256');
for (const asset of assets) {
  if (asset === './') continue;
  hash.update(readFileSync(path.join(distDir, asset)));
}
const cacheVersion = `indoornav-${hash.digest('hex').slice(0, 12)}`;

const swSource = `const CACHE_NAME = ${JSON.stringify(cacheVersion)};
const ASSETS = ${JSON.stringify(assets, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request)),
  );
});
`;

writeFileSync(path.join(distDir, 'sw.js'), swSource, 'utf-8');
console.log(`Generated sw.js (${cacheVersion}, ${String(assets.length)} assets)`);
