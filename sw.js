'use strict';
// Offline: everything the viewer needs is static and cached on first visit. Pyodide files are cache-first (they never change);
// the rest is stale-while-revalidate so a new version shows up on the next open.
const V = 'potreplay-v2';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'icons.js', 'maps/Island-2048.webp', 'worker.js', 'parse.bundle.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'py/webexport.py', 'py/pottracker/__init__.py', 'py/pottracker/replay_decode.py',
  'py/pottracker/replay_positions.py', 'py/tools/gt/extract_effects.py', 'py/tools/viewer/export.py',
  'pyodide/pyodide.js', 'pyodide/pyodide.asm.js', 'pyodide/pyodide.asm.wasm', 'pyodide/python_stdlib.zip', 'pyodide/pyodide-lock.json'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k))))); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(V);
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = () => fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (hit) { if (!u.pathname.includes('/pyodide/')) net().catch(() => {}); return hit; }
    try { return await net(); } catch (err) { return (await c.match('index.html')) || Response.error(); }
  })());
});
