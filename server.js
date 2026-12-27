// Serwer: pliki aplikacji + pośrednik do otwartych danych (omija ograniczenia CORS, buforuje).
const http = require('http');
const fs = require('fs');
const path = require('path');

const CKAN = 'https://ckan.multimediagdansk.pl/dataset/c24aa637-3619-4dc2-a171-a23eec8f2172/resource';
const SOURCES = {
  'gda-vehicles': ['https://ckan2.multimediagdansk.pl/gpsPositions?v=2', 10],
  'gda-stops':    [CKAN + '/4c4025f0-01bf-41f7-a39f-d156d201b82b/download/stops.json', 3600],
  'gda-fleet':    ['https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2', 86400],
  'gdy-vehicles': ['https://api.zdiz.gdynia.pl/pt/gdynia-vehiclePositions', 15],
  'gdy-routes':   ['https://api.zdiz.gdynia.pl/pt/routes', 86400],
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const cache = new Map();
const PUBLIC = ['index.html', 'style.css', 'app.js', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

async function get(url, ttl) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.time < ttl * 1000) return hit.body;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const body = await res.text();
  JSON.parse(body); // nie buforuj stron błędów
  if (cache.size > 2000) cache.clear();
  cache.set(url, { time: Date.now(), body });
  return body;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/api/')) {
    const name = u.pathname.slice(5);
    let src = SOURCES[name];
    const stop = u.searchParams.get('stopId');
    if (name === 'gda-departures' && /^\d{1,7}$/.test(stop || ''))
      src = ['https://ckan2.multimediagdansk.pl/departures?stopId=' + stop, 15];
    if (!src) { res.writeHead(404); return res.end(); }
    try {
      const body = await get(...src);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (e) {
      console.error(name, e.message);
      res.writeHead(502); res.end('{"error":"Źródło danych nie odpowiada"}');
    }
    return;
  }
  const name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  if (!PUBLIC.includes(name)) { res.writeHead(404); return res.end('Nie znaleziono'); }
  const file = path.join(__dirname, name);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Nie znaleziono'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
