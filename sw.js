// Aplikacja otwiera się z zapisanej kopii (bez czekania na serwer), dane na żywo zawsze z sieci.
// Nowa wersja: zmiana numeru poniżej pobiera w tle komplet plików na następne otwarcie.
const C = 'app-v64';
const LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.';
const FILES = ['./', 'style.css', 'app.js', 'pages.js', 'plan.js', 'brigades.js', 'online.js', 'admin.js', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(async c => {
  await c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  // biblioteka mapy z zewnątrz: jej brak nie może zablokować aktualizacji aplikacji
  await c.addAll([LEAFLET + 'css', LEAFLET + 'js'].map(u => new Request(u, { mode: 'cors' }))).catch(() => {});
}).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  const own = u.origin === location.origin && !u.pathname.includes('/api/');
  if (e.request.method !== 'GET' || !(own || e.request.url.startsWith(LEAFLET))) return;
  e.respondWith(caches.open(C).then(c => c.match(e.request, { ignoreSearch: own, ignoreVary: true })).then(hit => hit || fetch(e.request).then(r => {
    if (!own && r.ok) { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); }
    return r;
  })));
});
