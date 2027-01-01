// Dane Gdyni: rozkład z pliku GTFS (ZIP), pozycje i opóźnienia z API TRISTAR.
// Wyniki mają ten sam kształt co dane Gdańska, a identyfikatory są przesunięte o OFFSET.
const zlib = require('zlib');
const { Readable } = require('stream');
const { StringDecoder } = require('string_decoder');
const OFFSET = 5000000;
const BASE = 'https://api.zdiz.gdynia.pl/pt/';

function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('to nie jest ZIP');
  const files = {};
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    const read = () => (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8').replace(/^\uFEFF/, '');
    // duże pliki można też czytać po kawałku, bez rozpakowywania całości do pamięci
    read.stream = () => method === 8 ? Readable.from([raw]).pipe(zlib.createInflateRaw()) : Readable.from([raw]);
    files[name.split('/').pop()] = read;
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

function split(line) {
  if (!line.includes('"')) return line.split(',');
  const out = [''];
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted && c === '"' && line[i + 1] === '"') { out[out.length - 1] += '"'; i++; }
    else if (c === '"') quoted = !quoted;
    else if (c === ',' && !quoted) out.push('');
    else out[out.length - 1] += c;
  }
  return out;
}

function csv(files, name, each) {
  if (!files[name]) return;
  const text = files[name]();
  let pos = 0, head = null;
  while (pos < text.length) {
    let next = text.indexOf('\n', pos);
    if (next < 0) next = text.length;
    const line = text.slice(pos, next).replace(/\r$/, '');
    pos = next + 1;
    if (!line) continue;
    const cells = split(line);
    if (!head) head = cells.map(h => h.trim());
    else each(Object.fromEntries(head.map((h, i) => [h, cells[i]])));
  }
}

const minutes = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const pad = n => String(n).padStart(2, '0');
const clock = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
const ttTime = m => `1899-12-${m >= 1440 ? 31 : 30}T${clock(m)}:00`;
const kind = t => t === '0' || (t >= 900 && t < 1000) ? 'TRAM' : t === '11' || t === '800' ? 'TROL' : t === '4' ? 'FERRY' : 'BUS';

// Gdyński GTFS nie zawsze oznacza trolejbusy, więc te linie poprawiamy sami.
const TROLLEY = new Set([...Array.from({ length: 15 }, (_, i) => String(20 + i)), '181', '326', '710', '723']);

// Linie dużego pliku z archiwum, jedna po drugiej.
async function eachLine(file, each) {
  let rest = '';
  const decoder = new StringDecoder('utf8');
  for await (const chunk of file.stream()) {
    const lines = (rest + decoder.write(chunk)).split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.trim()) each(line.replace(/\r$/, '').replace(/^\uFEFF/, ''));
  }
  rest += decoder.end();
  if (rest.trim()) each(rest.replace(/\r$/, ''));
}

async function csvStream(files, name, each) {
  if (!files[name]) return;
  let head = null;
  await eachLine(files[name], line => {
    const cells = split(line);
    if (!head) head = cells.map(h => h.trim());
    else each(Object.fromEntries(head.map((h, i) => [h, cells[i]])));
  });
}

async function parse(buf) {
  const files = unzip(buf);
  const db = { routes: new Map(), stops: new Map(), trips: new Map(), shapes: null, calendar: [], exceptions: [], patterns: new Map() };
  csv(files, 'routes.txt', r => db.routes.set(r.route_id, { id: OFFSET + Number(r.route_id), line: r.route_short_name, name: r.route_long_name || '', type: TROLLEY.has(r.route_short_name) ? 'TROL' : kind(r.route_type), city: 'gdy' }));
  csv(files, 'stops.txt', s => db.stops.set(s.stop_id, { stopId: OFFSET + Number(s.stop_id), name: s.stop_name, code: '', /* stop_code (np. 15.15) to numer wewnętrzny, nie pokazujemy go */ lat: Number(s.stop_lat), lon: Number(s.stop_lon), hidden: false }));
  csv(files, 'trips.txt', t => db.trips.set(t.trip_id, { route: t.route_id, service: t.service_id, headsign: t.trip_headsign || '', shape: t.shape_id, brigade: t.block_id || t.trip_id, direction: t.direction_id, times: [] }));
  await csvStream(files, 'stop_times.txt', r => db.trips.get(r.trip_id)?.times.push([r.stop_id, Number(r.stop_sequence), minutes(r.arrival_time), minutes(r.departure_time), r.pickup_type === '3' || r.drop_off_type === '3']));
  csv(files, 'calendar.txt', c => db.calendar.push(c));
  csv(files, 'calendar_dates.txt', c => db.exceptions.push(c));
  // kształty tras to największy plik: czytamy je dopiero, gdy ktoś o trasę zapyta
  db.shapeFile = files;
  db.stopLines = {};
  const lines = {};
  for (const t of db.trips.values()) {
    t.times.sort((a, b) => a[1] - b[1]);
    const key = t.route + ':' + t.times.map(x => x[0]).join(',');
    if (!db.patterns.has(key)) db.patterns.set(key, { id: db.patterns.size + 1, trip: t });
    t.variant = db.patterns.get(key).id;
    for (const [stop] of t.times) (lines[OFFSET + Number(stop)] ||= new Set()).add(OFFSET + Number(t.route));
  }
  for (const k in lines) db.stopLines[k] = [...lines[k]];
  db.variants = new Map([...db.patterns.values()].map(p => [p.id, p.trip]));
  db.patterns.clear();
  if (!db.trips.size || !db.stops.size) throw new Error('pusty rozkład GTFS');
  console.log('Gdynia GTFS: linie', db.routes.size, 'przystanki', db.stops.size, 'kursy', db.trips.size);
  return db;
}

let cached, loadedAt = 0, loading;
async function load() {
  if (cached && Date.now() - loadedAt < 6 * 3600e3) return cached;
  loading ||= (async () => {
    // serwer Gdyni bywa chwilowo nieosiągalny, więc próbujemy trzy razy
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(BASE + 'gtfs.zip', { signal: AbortSignal.timeout(90000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        cached = await parse(Buffer.from(await res.arrayBuffer()));
        break;
      } catch (e) {
        console.error(`GTFS Gdyni, próba ${attempt}:`, e.message, e.cause?.code || '');
        if (attempt === 3) throw e;
        await new Promise(ok => setTimeout(ok, attempt * 2000));
      }
    }
    loadedAt = Date.now();
  })().finally(() => { loading = null; });
  if (!cached) await loading; else loading.catch(e => console.error(e.message));
  return cached;
}

// Które kursy (service_id) jeżdżą danego dnia (RRRR-MM-DD).
function services(db, date) {
  const d = date.replace(/-/g, '');
  const day = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date(date + 'T12:00:00Z').getUTCDay()];
  const on = new Set(db.calendar.filter(c => c[day] === '1' && c.start_date <= d && d <= c.end_date).map(c => c.service_id));
  for (const e of db.exceptions) if (e.date === d) e.exception_type === '1' ? on.add(e.service_id) : on.delete(e.service_id);
  return on;
}

async function stopTimes(routeId, date) {
  const db = await load(), on = services(db, date), rows = [];
  for (const t of db.trips.values()) {
    if (OFFSET + Number(t.route) !== routeId || !on.has(t.service)) continue;
    for (const [stop, seq, arr, dep, onDemand] of t.times) rows.push({ onDemand, tripId: t.variant, busServiceName: t.brigade, stopId: OFFSET + Number(stop), stopSequence: seq, arrivalTime: ttTime(arr), departureTime: ttTime(dep) });
  }
  return { stopTimes: rows };
}

async function readShapes(db) {
  const shapes = new Map();
  await csvStream(db.shapeFile, 'shapes.txt', s => {
    if (!shapes.has(s.shape_id)) shapes.set(s.shape_id, []);
    shapes.get(s.shape_id).push([Number(s.shape_pt_sequence), Number(s.shape_pt_lat), Number(s.shape_pt_lon)]);
  });
  return shapes;
}

async function shape(tripId) {
  const db = await load(), t = db.variants.get(tripId);
  if (!t) throw new Error('nieznany wariant trasy');
  db.shapes ||= readShapes(db).catch(e => { db.shapes = null; throw e; });
  const points = (await db.shapes).get(t.shape)?.slice().sort((a, b) => a[0] - b[0]).map(p => [p[1], p[2]]);
  return { coordinates: points || t.times.map(([s]) => db.stops.get(s)).filter(Boolean).map(s => [s.lat, s.lon]) };
}

// Numer kursu w pozycjach na żywo nie zawsze zgadza się z plikiem rozkładu,
// więc w razie braku szukamy po linii, godzinie startu, kierunku i dniu kursowania.
function finder(db) {
  const byStart = new Map(), days = new Map();
  for (const t of db.trips.values()) {
    if (!t.times.length) continue;
    const k = t.route + '|' + t.times[0][3];
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(t);
  }
  return (trip, date) => {
    const exact = db.trips.get(String(trip.trip_id));
    if (exact) return exact;
    if (!trip.start_time) return;
    let list = byStart.get(trip.route_id + '|' + minutes(trip.start_time)) || [];
    const sameWay = list.filter(t => t.direction === undefined || trip.direction_id === undefined || Number(t.direction) === Number(trip.direction_id));
    if (sameWay.length) list = sameWay;
    if (date) {
      if (!days.has(date)) days.set(date, services(db, date));
      return list.find(t => days.get(date).has(t.service)) || list[0];
    }
    return list[0];
  };
}

async function vehicles(feed) {
  // nie czekamy minuty na rozkład: aplikacja dostaje informację i pyta ponownie
  const late = new Promise(ok => setTimeout(ok, 8000, null).unref());
  const db = cached || await Promise.race([load().catch(e => { console.error(e.message); return null; }), late]);
  if (!db) return { vehicles: [], loading: true };
  const find = db && finder(db);
  return { vehicles: (feed.entity || []).filter(e => !e.is_deleted && e.vehicle?.position).map(({ vehicle: v }) => {
    const d = v.trip?.start_date, date = /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : undefined;
    const t = find?.(v.trip || {}, date);
    const route = db?.routes.get(String(t?.route ?? v.trip?.route_id));
    return { date, vehicleId: v.vehicle?.id, vehicleCode: v.vehicle?.label, routeShortName: route?.line || '?', headsign: t?.headsign || '',
      lat: v.position.latitude, lon: v.position.longitude, direction: v.position.bearing, generated: v.timestamp * 1000,
      vehicleService: t?.brigade, routeId: route?.id, tripId: t?.variant,
      startClock: t?.times.length ? clock(t.times[0][3]) : null, type: route?.type };
  }) };
}

// Chwila (ms) dla godziny rozkładowej w strefie Europe/Warsaw.
function warsaw(date, m) {
  const utc = Date.parse(date + 'T00:00:00Z') + m * 60000;
  const local = new Date(utc).toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' }).replace(' ', 'T') + 'Z';
  return utc - (Date.parse(local) - utc);
}

// Odjazdy z rozkładu, uzupełnione o prognozy na żywo, jeśli API je podaje.
async function departures(stopId) {
  const db = await load(), own = String(stopId - OFFSET), now = Date.now();
  let live = [];
  try {
    const res = await fetch(BASE + 'delays?stopId=' + own, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    live = Array.isArray(data) ? data : Object.values(data).find(Array.isArray) || [];
  } catch (e) { console.error('opóźnienia Gdyni', e.message); }
  // API opóźnień ma własne numery kursów, więc łączymy po linii i godzinie z rozkładu.
  const liveBy = new Map(live.map(x => [x.routeId + '|' + x.theoreticalTime, x]));
  const out = [];
  for (const shift of [-1, 0, 1]) {
    const date = new Date(now + shift * 86400e3).toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
    const on = services(db, date);
    for (const t of db.trips.values()) {
      if (!on.has(t.service)) continue;
      for (let i = 0; i < t.times.length - 1; i++) {
        if (t.times[i][0] !== own) continue;
        const planned = warsaw(date, t.times[i][3]);
        if (planned < now - 30 * 60000 || planned > now + 12 * 3600e3) continue;
        const x = Math.abs(planned - now) < 2 * 3600e3 ? liveBy.get(t.route + '|' + clock(t.times[i][3])) : null;
        const delay = x ? Number(x.delayInSeconds) || 0 : 0, estimated = planned + delay * 1000;
        if (estimated < now - 30000) continue;
        out.push({ routeShortName: db.routes.get(t.route)?.line, headsign: t.headsign || db.stops.get(t.times.at(-1)[0])?.name,
          status: x?.status === 'REALTIME' ? 'REALTIME' : 'SCHEDULED', delayInSeconds: x ? delay : null, vehicleCode: x?.vehicleCode,
          theoreticalTime: new Date(planned).toISOString(), estimatedTime: new Date(estimated).toISOString() });
      }
    }
  }
  return { departures: out.sort((a, b) => a.estimatedTime.localeCompare(b.estimatedTime)).slice(0, 60) };
}

module.exports = { OFFSET, load, stopTimes, shape, vehicles, departures, unzip, split, csv, eachLine, minutes, services, kind };
