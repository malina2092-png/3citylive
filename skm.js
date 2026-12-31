// PKP SKM w Trójmieście: rozkład z otwartego pliku GTFS (CC BY 4.0), bez pozycji na żywo.
// Wyniki mają ten sam kształt co dane Gdańska, a identyfikatory są przesunięte o OFFSET.
const gdynia = require('./gdynia');
const { unzip, csv, minutes, services } = gdynia;
const OFFSET = 8000000;
const GTFS = 'https://www.skm.pkp.pl/gtfs-mi-kpd.zip';

const pad = n => String(n).padStart(2, '0');
const clock = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
const ttTime = m => `1899-12-${m >= 1440 ? 31 : 30}T${clock(m)}:00`;
// nazwy WIELKIMI LITERAMI zapisujemy normalnie
const title = s => { s = String(s || '').trim();
  return s === s.toLocaleUpperCase('pl') ? s.toLocaleLowerCase('pl').replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toLocaleUpperCase('pl')) : s; };

// Plik kształtów tras jest ogromny, więc go nie rozpakowujemy: trasa to linia przez stacje.
function parse(buf) {
  const files = unzip(buf);
  const db = { stops: new Map(), routes: new Map(), trips: new Map(), calendar: [], exceptions: [], variants: new Map(), stopLines: {} };
  csv(files, 'stops.txt', s => db.stops.set(s.stop_id, { stopId: OFFSET + Number(s.stop_id), name: title(s.stop_name).replace(/( SKM)?$/, ' SKM'), code: '', lat: Number(s.stop_lat), lon: Number(s.stop_lon), hidden: false }));
  const lineOf = new Map();
  csv(files, 'routes.txt', r => lineOf.set(r.route_id, r.route_short_name || 'SKM'));
  csv(files, 'calendar.txt', c => db.calendar.push(c));
  csv(files, 'calendar_dates.txt', c => db.exceptions.push(c));
  [...new Set(lineOf.values())].sort().forEach((line, i) => db.routes.set(line, { id: OFFSET + i + 1, line, name: 'Szybka Kolej Miejska', type: 'RAIL', city: 'skm' }));
  csv(files, 'trips.txt', t => db.trips.set(t.trip_id, { line: lineOf.get(t.route_id), service: t.service_id, head: title(t.trip_headsign), number: t.trip_short_name || '', times: [] }));
  csv(files, 'stop_times.txt', r => { if (db.stops.has(r.stop_id)) db.trips.get(r.trip_id)?.times.push([r.stop_id, Number(r.stop_sequence), minutes(r.arrival_time), minutes(r.departure_time)]); });
  const patterns = new Map(), lines = {};
  for (const [id, t] of db.trips) {
    if (t.times.length < 2 || !db.routes.has(t.line)) { db.trips.delete(id); continue; }
    t.times.sort((a, b) => a[1] - b[1]);
    const key = t.line + ':' + t.times.map(x => x[0]).join();
    if (!patterns.has(key)) { patterns.set(key, patterns.size + 1); db.variants.set(patterns.size, t); }
    t.variant = patterns.get(key);
    for (const [stop] of t.times) (lines[OFFSET + Number(stop)] ||= new Set()).add(db.routes.get(t.line).id);
  }
  for (const k in lines) db.stopLines[k] = [...lines[k]];
  // stacje bez żadnego kursu nie trafiają na mapę
  for (const [id, s] of db.stops) if (!db.stopLines[s.stopId]) db.stops.delete(id);
  if (!db.trips.size || !db.stops.size) throw new Error('pusty rozkład SKM');
  console.log('SKM GTFS: linie', [...db.routes.keys()].join(' '), 'stacje', db.stops.size, 'kursy', db.trips.size);
  return db;
}

let cached, loadedAt = 0, loading, failedAt = 0;
async function load() {
  if (cached && Date.now() - loadedAt < 12 * 3600e3) return cached;
  // po błędzie nie pobieramy dużego pliku przy każdym zapytaniu
  if (Date.now() - failedAt < 5 * 60e3) { if (cached) return cached; throw new Error('SKM chwilowo niedostępne'); }
  loading ||= (async () => {
    // serwer ma mały procesor: najpierw Gdynia, potem pociągi
    await gdynia.load().catch(() => {});
    const res = await fetch(GTFS, { signal: AbortSignal.timeout(90000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    cached = parse(Buffer.from(await res.arrayBuffer()));
    loadedAt = Date.now();
  })().catch(e => { failedAt = Date.now(); throw e; }).finally(() => { loading = null; });
  if (!cached) await loading; else loading.catch(e => console.error('SKM', e.message));
  return cached;
}

async function stopTimes(routeId, date) {
  const db = await load(), on = services(db, date), rows = [];
  for (const t of db.trips.values()) {
    if (db.routes.get(t.line).id !== routeId || !on.has(t.service)) continue;
    for (const [stop, seq, arr, dep] of t.times) rows.push({ onDemand: false, tripId: t.variant, busServiceName: t.number, stopId: OFFSET + Number(stop), stopSequence: seq, arrivalTime: ttTime(arr), departureTime: ttTime(dep) });
  }
  return { stopTimes: rows };
}

async function shape(tripId) {
  const db = await load(), t = db.variants.get(tripId);
  if (!t) throw new Error('nieznany wariant trasy');
  return { coordinates: t.times.map(([s]) => db.stops.get(s)).map(s => [s.lat, s.lon]) };
}

// Chwila (ms) dla godziny rozkładowej w strefie Europe/Warsaw.
function warsaw(date, m) {
  const utc = Date.parse(date + 'T00:00:00Z') + m * 60000;
  const local = new Date(utc).toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' }).replace(' ', 'T') + 'Z';
  return utc - (Date.parse(local) - utc);
}

async function departures(stopId) {
  const db = await load(), own = String(stopId - OFFSET), now = Date.now(), out = [];
  for (const shift of [-1, 0, 1]) {
    const date = new Date(now + shift * 86400e3).toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });
    const on = services(db, date);
    for (const t of db.trips.values()) {
      if (!on.has(t.service)) continue;
      const i = t.times.findIndex(x => x[0] === own);
      if (i < 0 || i === t.times.length - 1) continue;
      const planned = warsaw(date, t.times[i][3]);
      if (planned < now - 30000 || planned > now + 12 * 3600e3) continue;
      const at = new Date(planned).toISOString();
      out.push({ routeShortName: t.line, headsign: t.head || db.stops.get(t.times.at(-1)[0]).name, status: 'SCHEDULED', delayInSeconds: null, theoreticalTime: at, estimatedTime: at });
    }
  }
  return { departures: out.sort((a, b) => a.estimatedTime.localeCompare(b.estimatedTime)).slice(0, 60) };
}

module.exports = { OFFSET, load, parse, stopTimes, shape, departures };
