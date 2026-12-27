// Serwer: pliki aplikacji + pośrednik do otwartych danych (omija ograniczenia CORS, buforuje).
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CKAN = 'https://ckan.multimediagdansk.pl/dataset/c24aa637-3619-4dc2-a171-a23eec8f2172/resource';
const SOURCES = {
  'gda-vehicles': ['https://ckan2.multimediagdansk.pl/gpsPositions?v=2', 10],
  'gda-stops':    [CKAN + '/4c4025f0-01bf-41f7-a39f-d156d201b82b/download/stops.json', 3600, slimStops],
  'gda-fleet':    ['https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2', 86400],
  'gdy-vehicles': ['https://api.zdiz.gdynia.pl/pt/gdynia-vehiclePositions', 15],
  'gda-messages': ['https://files.cloudgdansk.pl/d/otwarte-dane/ztm/bsk.json?v=2', 60],
  'gdy-routes':   ['https://api.zdiz.gdynia.pl/pt/routes', 86400],
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const cache = new Map();
const PUBLIC = ['index.html', 'style.css', 'app.js', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

// Z dużego pliku przystanków zostawiamy tylko najnowszą listę i potrzebne pola.
function slimStops(data) {
  const day = Array.isArray(data.stops) ? data
    : data[Object.keys(data).filter(k => Array.isArray(data[k]?.stops)).sort().pop()];
  const on = v => v === true || Number(v) === 1;
  const stops = (day?.stops || []).map(s => ({
    stopId: Number(s.stopId), name: s.stopName || s.stopDesc || '', code: s.stopCode || s.subName || '',
    lat: Number(s.stopLat), lon: Number(s.stopLon),
    hidden: on(s.virtual) || on(s.nonpassenger) || on(s.depot),
  }));
  console.log('przystanki:', stops.length, 'widoczne:', stops.filter(s => !s.hidden && s.lat && s.lon).length,
    'pola:', Object.keys(day?.stops?.[0] || data).join(','));
  if (!stops.length) throw new Error('nieznany format listy przystanków');
  return { stops };
}

async function get(url, ttl, transform) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.time < ttl * 1000) return hit.body;
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  let body = await res.text();
  const data = JSON.parse(body); // nie buforuj stron błędów
  if (transform) body = JSON.stringify(transform(data));
  if (cache.size > 150) cache.clear();
  cache.set(url, { time: Date.now(), body });
  return body;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/api/')) {
    const name = u.pathname.slice(5);
    let src = SOURCES[name];
    const q = k => u.searchParams.get(k) || '';
    const id = k => /^\d{1,7}$/.test(q(k));
    const date = /^\d{4}-\d\d-\d\d$/.test(q('date'));
    const GDA = 'https://ckan2.multimediagdansk.pl/';
    if (name === 'gda-departures' && id('stopId'))
      src = [GDA + 'departures?stopId=' + q('stopId'), 15];
    if (name === 'gda-stoptimes' && id('routeId') && date)
      src = [GDA + 'stopTimes?date=' + q('date') + '&routeId=' + q('routeId'), 3600];
    if (name === 'gda-shape' && id('routeId') && id('tripId') && date)
      src = [GDA + 'shapes?date=' + q('date') + '&routeId=' + q('routeId') + '&tripId=' + q('tripId'), 3600];
    if (!src) { res.writeHead(404); return res.end(); }
    try {
      const body = await get(...src);
      const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
      if (/gzip/.test(req.headers['accept-encoding'] || '')) {
        head['Content-Encoding'] = 'gzip';
        res.writeHead(200, head);
        return res.end(zlib.gzipSync(body));
      }
      res.writeHead(200, head);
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
