// Serwer: pliki aplikacji + pośrednik do otwartych danych (omija ograniczenia CORS, buforuje).
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const gdynia = require('./gdynia');
const planner = require('./planner');
const skm = require('./skm');

const CKAN = 'https://ckan.multimediagdansk.pl/dataset/c24aa637-3619-4dc2-a171-a23eec8f2172/resource';
const SOURCES = {
  'gda-vehicles': ['https://ckan2.multimediagdansk.pl/gpsPositions?v=2', 10],
  'gda-stops':    [CKAN + '/4c4025f0-01bf-41f7-a39f-d156d201b82b/download/stops.json', 3600, slimStops],
  'gda-routes':   [CKAN + '/22313c56-5acf-41c7-a5fd-dc5dc72b3851/download/routes.json', 3600, data => slimRoutes(data)],
  'gda-stoplines': [CKAN + '/3115d29d-b763-4af5-93f6-763b835967d6/download/stopsintrip.json', 3600, data => stopLines(data)],
  'gda-fleet':    ['https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2', 86400],
  'gdy-vehicles': ['https://api.zdiz.gdynia.pl/pt/gdynia-vehiclePositions', 15],
  'gda-changes':  ['https://files.cloudgdansk.pl/d/otwarte-dane/ztm/znt.json?v=1', 600],
  'gda-messages': ['https://files.cloudgdansk.pl/d/otwarte-dane/ztm/bsk.json?v=2', 60],
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const cache = new Map();
// spakowane odpowiedzi: przy słabym procesorze nie pakujemy dwa razy tego samego
const packed = new Map();
function pack(body) {
  let zip = packed.get(body);
  if (!zip) {
    zip = zlib.gzipSync(body);
    if (body.length > 20000) {
      packed.set(body, zip);
      if (packed.size > 12) packed.delete(packed.keys().next().value);
    }
  }
  return zip;
}
const files = new Map();
const PUBLIC = ['index.html', 'style.css', 'app.js', 'sw.js', 'pages.js', 'plan.js', 'brigades.js', 'online.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

// Zbiera przystanki ze wszystkich list w pliku; nowsza data nadpisuje starszą.
function slimStops(data) {
  const lists = Array.isArray(data.stops) ? [['stops', data.stops]]
    : Object.keys(data).filter(k => Array.isArray(data[k]?.stops)).sort().map(k => [k, data[k].stops]);
  const on = v => v === true || Number(v) === 1;
  const byId = new Map();
  for (const [, list] of lists) for (const s of list) byId.set(Number(s.stopId), {
    stopId: Number(s.stopId), name: s.stopName || s.stopDesc || '', code: s.stopCode || s.subName || '',
    lat: Number(s.stopLat), lon: Number(s.stopLon),
    hidden: on(s.virtual) || on(s.nonpassenger) || on(s.depot), onDemand: on(s.onDemand),
  });
  console.log('przystanki, listy:', lists.map(([k, l]) => k + '=' + l.length).join(' '), 'razem:', byId.size);
  if (!byId.size) throw new Error('nieznany format listy przystanków');
  return [...byId.values()];
}

const near = (a, b) => Math.abs(a.lat - b.lat) < 0.003 && Math.abs(a.lon - b.lon) < 0.005;

// Na gdyńskim przystanku mogą stawać też linie ZTM, więc łączymy oba źródła odjazdów.
async function gdyDepartures(stopId) {
  const [a, b] = await Promise.allSettled([gdynia.departures(stopId),
    Promise.race([get('https://ckan2.multimediagdansk.pl/departures?stopId=' + (stopId - gdynia.OFFSET), 15),
      new Promise((ok, no) => setTimeout(no, 2500, new Error('ZTM nie odpowiada')).unref?.())])]);
  const own = a.status === 'fulfilled' ? a.value.departures : [];
  const other = b.status === 'fulfilled' ? JSON.parse(b.value).departures || [] : [];
  if (a.status === 'rejected' && !other.length) throw a.reason;
  const key = x => x.routeShortName + '|' + Math.round(new Date(x.theoreticalTime || x.estimatedTime) / 60000);
  const seen = new Set(own.map(key));
  return { departures: [...own, ...other.filter(x => !seen.has(key(x)))]
    .sort((x, y) => new Date(x.estimatedTime) - new Date(y.estimatedTime)).slice(0, 60) };
}

// Komunikaty ZTM przychodzą w różnych kształtach (lista, tekst HTML, stara wersja
// z polskimi nazwami pól), więc sprowadzamy je do jednej listy.
function messages(data) {
  console.log('komunikaty ZTM, źródło:', JSON.stringify(data).slice(0, 700));
  const raw = data?.results ?? data?.komunikaty ?? [];
  const lines = html => String(html ?? '').replace(/<\s*(br|\/p|\/li|\/div|\/h\d|\/tr)[^>]*>/gi, '$&\n');
  const results = (Array.isArray(raw) ? raw : [raw]).map(m => typeof m === 'string' ? { title: '', content: lines(m), lineNumbers: [] }
    : { title: m?.title || m?.tytul || '', content: lines(m?.content || m?.tresc || m?.summary), lineNumbers: [m?.lineNumbers ?? []].flat() })
    .filter(m => m.title || m.content.trim());
  return { results };
}

// Zmiany na trasach: tylko aktualnie opublikowane, najnowsze na górze.
function changes(data) {
  console.log('zmiany na trasach, źródło:', JSON.stringify(data).slice(0, 700));
  const raw = Array.isArray(data) ? data : data?.results ?? [];
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' });
  const time = v => String(v || '').replace('T', ' ');
  const text = html => String(html ?? '').replace(/<\s*(br|\/p|\/li|\/div|\/h\d|\/tr)[^>]*>/gi, '$&\n');
  const results = raw.filter(m => m && !(m.publishFrom && time(m.publishFrom) > now) && !(m.publishTo && time(m.publishTo) < now))
    .sort((a, b) => time(b.publishFrom).localeCompare(time(a.publishFrom)))
    .map(m => ({ title: m.title || '', summary: text(m.summary), content: text(m.content), lineNumbers: [m.lineNumbers ?? []].flat().map(String),
      url: /^https?:\/\//.test(m.url) ? m.url : '' }))
    .filter(m => m.title || m.summary.trim() || m.content.trim()).slice(0, 80);
  console.log('zmiany na trasach, aktualne:', results.length, 'z', raw.length);
  return { results };
}

// Komunikaty z tablic, przypisane do przystanków przez listę tablic.
async function stopBoards() {
  const [msgs, list] = await Promise.all([get('http://ckan2.multimediagdansk.pl/displayMessages', 60),
    get(CKAN + '/ee910ad8-8ffa-4e24-8ef9-d5a335b07ccb/download/displays.json', 3600)]);
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' });
  const stops = new Map((JSON.parse(list).displays || []).map(d => [d.displayCode, [d.idStop1, d.idStop2, d.idStop3, d.idStop4].filter(Number)]));
  const out = {};
  for (const m of JSON.parse(msgs).displaysMsg || []) {
    if ((m.startDate && m.startDate > now) || (m.endDate && m.endDate < now)) continue;
    const text = [m.messagePart1, m.messagePart2].map(t => String(t || '').trim()).filter(Boolean).join(' ');
    if (text) for (const id of stops.get(m.displayCode) || []) if (!(out[id] ||= []).includes(text)) out[id].push(text);
  }
  console.log('komunikaty na tablicach, przystanki:', Object.keys(out).length);
  return JSON.stringify(out);
}

async function ticketMachines() {
  const data = JSON.parse(await get('https://files.cloudgdansk.pl/d/otwarte-dane/ztm/biletomaty.json', 3600));
  const text = v => Array.isArray(v) ? v.join(', ') : String(v ?? '');
  const out = (data.results || []).map(r => ({ lat: Number(r.latitude), lon: Number(r.longitude), address: text(r.address), description: text(r.description),
    payment: text(r.paymentMethods), damaged: r.damaged === true })).filter(r => r.lat && r.lon);
  console.log('biletomaty:', out.length, 'przykład płatności:', out[0]?.payment);
  return JSON.stringify(out);
}

// Główna lista plus lista słupków używanych dziś w Gdańsku (uzupełnia braki).
async function allStops() {
  const results = await Promise.allSettled([
    get(...SOURCES['gda-stops']), get(CKAN + '/d3e96eb6-25ad-4d6c-8651-b1eb39155945/download/stopsingdansk.json', 3600, slimStops)]);
  const byId = new Map();
  results.forEach((r, i) => {
    if (r.status === 'rejected') return console.error('przystanki, źródło', i, r.reason.message);
    for (const s of JSON.parse(r.value)) byId.set(s.stopId, s);
  });
  if (!byId.size) throw new Error('brak listy przystanków');
  let partial = false;
  try {
    const db = await Promise.race([gdynia.load(), new Promise(ok => setTimeout(ok, 1500))]);
    if (db) {
      for (const s of db.stops.values()) byId.set(s.stopId, s);
      // Lista ZTM powtarza gdyńskie słupki pod tym samym numerem. Zostają ukryte (dla nazw w rozkładach ZTM).
      for (const s of db.stops.values()) {
        const id = s.stopId - gdynia.OFFSET, copy = byId.get(id);
        if (copy && near(copy, s)) byId.set(id, { ...s, stopId: id, hidden: true, same: s.stopId });
      }
    }
    else partial = true;
  } catch (e) { partial = true; console.error('przystanki Gdyni', e.message); }
  try {
    const db = await Promise.race([skm.load(), new Promise(ok => setTimeout(ok, 1500))]);
    if (db) for (const s of db.stops.values()) byId.set(s.stopId, s);
    else partial = true;
  } catch (e) { console.error('przystanki SKM', e.message); }
  console.log('przystanki po połączeniu:', byId.size, 'na żądanie:', [...byId.values()].filter(s => s.onDemand).length, partial ? '(niepełne)' : '');
  return JSON.stringify({ stops: [...byId.values()], partial });
}

const yes = v => v === true || Number(v) === 1;

// Rozkład linii ma kilka MB, więc zostawiamy tylko używane pola.
function slimTimes(data) {
  return { stopTimes: (data.stopTimes || []).map(r => ({
    tripId: r.tripId, busServiceName: r.busServiceName, stopId: r.stopId, stopSequence: r.stopSequence,
    departureTime: r.departureTime, arrivalTime: r.arrivalTime,
    onDemand: yes(r.onDemand), nonpassenger: yes(r.nonpassenger), virtual: yes(r.virtual),
  })) };
}

function throughStop(body, stopId) {
  const rows = JSON.parse(body).stopTimes || [], key = r => r.tripId + '|' + r.busServiceName;
  const keys = new Set(rows.filter(r => r.stopId === stopId).map(key));
  return JSON.stringify({ stopTimes: rows.filter(r => keys.has(key(r))) });
}

// Linie ze wszystkich dat w pliku, bez powtórzeń.
function slimRoutes(data) {
  const byId = new Map();
  for (const key of Object.keys(data).sort()) for (const r of data[key]?.routes || data[key] || [])
    if (r?.routeId != null) byId.set(r.routeId, { id: r.routeId, line: String(r.routeShortName), name: r.routeLongName || '', type: r.routeType });
  if (!byId.size) throw new Error('nieznany format listy linii');
  console.log('linie:', byId.size);
  return { routes: [...byId.values()] };
}

// Dla każdego przystanku numery linii, które przez niego jadą.
function stopLines(data) {
  const out = {};
  for (const key of Object.keys(data)) for (const r of data[key]?.stopsInTrip || (Array.isArray(data[key]) ? data[key] : []))
    if (r?.stopId != null) (out[r.stopId] ||= new Set()).add(r.routeId);
  const ids = Object.keys(out);
  if (!ids.length) throw new Error('nieznany format powiązań przystanków z liniami');
  console.log('przystanki z liniami:', ids.length);
  return Object.fromEntries(ids.map(k => [k, [...out[k]]]));
}

async function get(url, ttl, transform) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.time < ttl * 1000) return hit.body;
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  // ZTM odpowiada 404, gdy linia nie ma rozkładu na dany dzień: to pusty rozkład, nie awaria
  const none = res.status === 404 && url.includes('/stopTimes?');
  if (!res.ok && !none) throw new Error('HTTP ' + res.status);
  let body = none ? '{"stopTimes":[]}' : await res.text();
  const data = JSON.parse(body); // nie buforuj stron błędów
  if (transform) body = JSON.stringify(transform(data));
  if (cache.size > 150) cache.clear();
  cache.set(url, { time: Date.now(), body });
  return body;
}

// Odpowiedzi łączące oba miasta albo dotyczące tylko Gdyni (id >= OFFSET).
const warmPlanner = () => planner.timetable(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' }))
  .catch(e => console.error('planer', e.message));

async function combined(name, q) {
  const big = k => /^\d{7}$/.test(q(k)) && Number(q(k)) >= gdynia.OFFSET;
  if (name === 'gda-stops') return allStops();
  // otwarcie zakładki przygotowuje rozkład, zanim padnie pytanie o połączenie
  if (name === 'gda-plan' && q('warm')) { warmPlanner(); return '{}'; }
  if (name === 'gda-plan') return JSON.stringify(await planner.plan(q));
  if (name === 'gda-messages') return get(...SOURCES[name], messages);
  if (name === 'gda-changes') return get(...SOURCES[name], changes);
  if (name === 'gda-boards') return stopBoards();
  if (name === 'gda-tickets') return ticketMachines();
  if (name === 'gdy-vehicles') return JSON.stringify(await gdynia.vehicles(JSON.parse(await get(...SOURCES['gdy-vehicles']))));
  if (name === 'gda-routes' || name === 'gda-stoplines') {
    const [a, b, c] = await Promise.allSettled([get(...SOURCES[name]), gdynia.load(), skm.load()]);
    if (a.status === 'rejected' && b.status === 'rejected' && c.status === 'rejected') throw a.reason;
    for (const r of [a, b, c]) if (r.status === 'rejected') console.error(name, r.reason.message);
    const gda = a.status === 'fulfilled' ? JSON.parse(a.value) : {};
    const gdy = b.status === 'fulfilled' ? b.value : null, rail = c.status === 'fulfilled' ? c.value : null;
    return JSON.stringify(name === 'gda-routes'
      ? { routes: [...gda.routes || [], ...gdy?.routes.values() || [], ...rail?.routes.values() || []], partial: !gdy || !gda.routes || !rail }
      : { ...gda, ...gdy?.stopLines, ...rail?.stopLines, partial: !gdy || !rail });
  }
  // stacje i linie SKM mają własny zakres numerów
  const rail = k => /^\d{7}$/.test(q(k)) && Number(q(k)) >= skm.OFFSET;
  if (name === 'gda-departures' && rail('stopId')) return JSON.stringify(await skm.departures(Number(q('stopId'))));
  if (name === 'gda-stoptimes' && rail('routeId') && /^\d{4}-\d\d-\d\d$/.test(q('date'))) return JSON.stringify(await skm.stopTimes(Number(q('routeId')), q('date')));
  if (name === 'gda-shape' && rail('routeId')) return JSON.stringify(await skm.shape(Number(q('tripId'))));
  if (name === 'gda-departures' && big('stopId')) return JSON.stringify(await gdyDepartures(Number(q('stopId'))));
  if (name === 'gda-stoptimes' && big('routeId') && /^\d{4}-\d\d-\d\d$/.test(q('date'))) return JSON.stringify(await gdynia.stopTimes(Number(q('routeId')), q('date')));
  if (name === 'gda-shape' && big('routeId')) return JSON.stringify(await gdynia.shape(Number(q('tripId'))));
  return null;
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
      src = [GDA + 'stopTimes?date=' + q('date') + '&routeId=' + q('routeId'), 3600, slimTimes];
    if (name === 'gda-shape' && id('routeId') && id('tripId') && date)
      src = [GDA + 'shapes?date=' + q('date') + '&routeId=' + q('routeId') + '&tripId=' + q('tripId'), 3600];
    if (!src && !['gda-boards', 'gda-tickets', 'gda-plan'].includes(name)) { res.writeHead(404); return res.end(); }
    try {
      let body = await combined(name, q) ?? await get(...src);
      // telefon dostaje tylko kursy przez wybrany przystanek, nie cały rozkład linii
      if (name === 'gda-stoptimes' && id('stopId')) body = throughStop(body, Number(q('stopId')));
      if (name === 'gda-departures') console.log('odjazdy', u.search, (JSON.parse(body).departures || []).length);
      if (name === 'gda-stoptimes') console.log('rozkład', u.search, (JSON.parse(body).stopTimes || []).length);
      const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
      if (/gzip/.test(req.headers['accept-encoding'] || '')) {
        head['Content-Encoding'] = 'gzip';
        res.writeHead(200, head);
        return res.end(pack(body));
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
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  const send = ({ data, zip }) => {
    const small = zip && /gzip/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ...small && { 'Content-Encoding': 'gzip' } });
    res.end(small ? zip : data);
  };
  if (files.has(name)) return send(files.get(name));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Nie znaleziono'); }
    const entry = { data, zip: /\.(html|js|css|webmanifest)$/.test(name) ? zlib.gzipSync(data, { level: 9 }) : null };
    files.set(name, entry);
    send(entry);
  });
}).listen(process.env.PORT || 3000, () => {
  console.log('http://localhost:' + (process.env.PORT || 3000));
  gdynia.load().catch(e => console.error(e.message));
  skm.load().catch(e => console.error('SKM', e.message));
  for (const f of [stopBoards, ticketMachines]) f().catch(e => console.error(f.name, e.message));
  // chwilę po starcie, żeby najpierw obsłużyć mapę
  setTimeout(warmPlanner, 15000);
  get(...SOURCES['gda-messages'], messages).catch(e => console.error('komunikaty ZTM', e.message));
  get(...SOURCES['gda-changes'], changes).catch(e => console.error('zmiany na trasach', e.message));
});

// TYMCZASOWE: warianty tramwajów (zajezdnie) i linia 181 (do usunięcia).
setTimeout(async () => {
  try {
    const routes = JSON.parse(await combined('gda-routes', () => '')).routes;
    console.log('diag trasy181', JSON.stringify(routes.filter(r => r.line === '181')));
    const list = JSON.parse(await allStops()).stops, name = new Map(list.map(s => [s.stopId, s.name + ' ' + s.code]));
    console.log('diag zajezdnie', list.filter(s => s.stopId < 5000000 && /zajezdnia/i.test(s.name)).map(s => s.stopId + ' ' + s.name + ' ' + s.code + (s.hidden ? ' (ukryty)' : '')).join('; '));
    for (const line of ['2', '8']) {
      const r = routes.find(x => x.line === line && x.type === 'TRAM' && x.id < 5000000);
      if (!r) continue;
      const found = new Map();
      for (const date of ['2027-01-04', '2027-01-02']) {
        const rows = JSON.parse(await get(`https://ckan2.multimediagdansk.pl/stopTimes?date=${date}&routeId=${r.id}`, 60, d => d)).stopTimes || [];
        const runs = new Map();
        for (const x of rows) { const k = x.busServiceName + '|' + x.tripId; if (!runs.has(k)) runs.set(k, []); runs.get(k).push(x); }
        for (const [k, run] of runs) {
          run.sort((a, b) => a.stopSequence - b.stopSequence);
          const flags = x => (x.nonpassenger ? 'N' : '') + (x.virtual ? 'V' : '');
          const key = `${name.get(run[0].stopId)}[${flags(run[0])}] -> ${name.get(run.at(-1).stopId)}[${flags(run.at(-1))}] x${run.length} niepas=${run.filter(x => x.nonpassenger || x.virtual).length}`;
          found.set(key, (found.get(key) || 0) + 1);
        }
      }
      const out = [...found].map(([k, n]) => k + ' =' + n);
      for (let i = 0; i < out.length; i += 10) console.log('diag wariant', line, out.slice(i, i + 10).join(' ; '));
    }
  } catch (e) { console.log('diag błąd', e.message); }
}, 25000);
