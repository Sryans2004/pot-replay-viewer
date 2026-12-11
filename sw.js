'use strict';
// Offline cache + self-updating. The page (navigation) and sw.js are NETWORK-FIRST so a new deploy shows on the next open.
// Everything else is served from the versioned cache and refreshed in the background. Old caches are deleted on activate.
const BUILD = '2026.12.10-7';
const V = 'potreplay-' + BUILD;
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'icons.js', 'sheet.js', 'abmatch.js', 'fx.js', 'abicons/index.json', 'ps/ps_replay.wasm', 'maps/Island-2048.webp', 'worker.js', 'parse.bundle.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'py/webexport.py', 'py/pottracker/__init__.py', 'py/pottracker/replay_decode.py',
  'py/pottracker/replay_positions.py', 'py/tools/gt/extract_effects.py', 'py/tools/viewer/export.py',
  'pyodide/pyodide.js', 'pyodide/pyodide.asm.js', 'pyodide/pyodide.asm.wasm', 'pyodide/python_stdlib.zip', 'pyodide/pyodide-lock.json'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
const fresh = (req) => fetch(req, { cache: 'no-cache' });
self.addEventListener('fetch', (e) => {
  const req = e.request; const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin) return;
  const isPage = req.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('/index.html');
  e.respondWith((async () => {
    const c = await caches.open(V);
    if (isPage) {
      try { const r = await fresh(req); if (r.ok) c.put('index.html', r.clone()); return r; }
      catch (err) { return (await c.match('index.html')) || (await c.match('./')) || Response.error(); }
    }
    const hit = await c.match(req, { ignoreSearch: true });
    const net = () => fresh(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; });
    if (hit) { net().catch(() => {}); return hit; }
    try { return await net(); } catch (err) { return Response.error(); }
  })());
});
