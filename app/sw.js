// Offline after the first visit: precache the whole app shell (tests check this list matches app/).
const VERSION = 'lightfield-v0.1.0';
const FILES = [
  './', 'index.html', 'diagnostico.html', 'manifest.webmanifest', 'css/app.css',
  'js/main.js', 'js/camera.js', 'js/sensors.js', 'js/geometry.js', 'js/hdr.js', 'js/stitch.js', 'js/pipeline.js',
  'js/worker.js', 'js/writers.js', 'js/zip.js', 'js/exif.js', 'js/store.js', 'js/demo.js',
  'assets/lucide.min.js', 'assets/demo-panorama.jpg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Network first (fresh code after each publish), cache fallback after 3 s or offline (capture sites rarely have signal).
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    const timeout = new Promise(res => setTimeout(res, 3000));
    try { const r = await Promise.race([net, timeout]); if (r) return r; } catch { /* offline */ }
    const hit = await cache.match(e.request, { ignoreSearch: true }) ?? (e.request.mode === 'navigate' ? await cache.match('index.html') : null);
    return hit ?? net.catch(() => Response.error());
  })());
});
