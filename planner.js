// Wyszukiwarka połączeń: rozkład obu miast na wybrany dzień i algorytm RAPTOR.
const gdynia = require('./gdynia');
const { OFFSET, unzip, split, csv, eachLine, minutes, services, kind } = gdynia;
const skm = require('./skm');
const GTFS = 'https://ckan.multimediagdansk.pl/dataset/c24aa637-3619-4dc2-a171-a23eec8f2172/resource/30e783e4-2bec-4a7d-bb22-ee3e3b26ca96/download/gtfsgoogle.zip';

// Archiwum nie zostaje w pamięci: pobieramy je na czas układania rozkładu.
async function gdanskFiles() {
  const res = await fetch(GTFS, { signal: AbortSignal.timeout(90000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return unzip(Buffer.from(await res.arrayBuffer()));
}

const shiftDate = (date, n) => new Date(Date.parse(date + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
// Kursy z trzech dni, przeliczone na minuty od północy wybranego dnia.
function dayShifts(cal, date) {
  return [-1, 0, 1].map(n => ({ on: services(cal, shiftDate(date, n)), shift: n * 1440 }));
}
const wanted = (first, last, shift) => shift === 0 || (shift < 0 ? last >= 1440 : first < 8 * 60);

function addTrip(tt, line, type, head, times, shift) {
  // times: [stop, przyjazd, odjazd, bezWsiadania, bezWysiadania]
  const stops = times.map(x => x[0]);
  const key = line + '|' + stops.join(',') + '|' + times.map(x => (x[3] ? 1 : 0) + (x[4] ? 2 : 0)).join('');
  let p = tt.byKey.get(key);
  if (!p) tt.byKey.set(key, p = { line, type, stops, noBoard: times.map(x => x[3]), noAlight: times.map(x => x[4]), trips: [] });
  p.trips.push({ head, arr: Int16Array.from(times, x => x[1] + shift), dep: Int16Array.from(times, x => x[2] + shift) });
}

function addGdynia(tt, db, date) {
  const days = dayShifts(db, date);
  for (const s of db.stops.values()) tt.stopIndex.set(s.stopId, tt.stops.push({ name: s.name, lat: s.lat, lon: s.lon }) - 1);
  for (const t of db.trips.values()) {
    if (t.times.length < 2) continue;
    const route = db.routes.get(t.route);
    for (const { on, shift } of days) {
      if (!on.has(t.service) || !wanted(t.times[0][3], t.times.at(-1)[2], shift)) continue;
      const times = t.times.map(([s, , arr, dep]) => [tt.stopIndex.get(OFFSET + Number(s)), arr, dep, false, false]);
      if (times.every(x => x[0] !== undefined)) addTrip(tt, route?.line || '?', route?.type || 'BUS', t.headsign, times, shift);
    }
  }
}

async function addGdansk(tt, files, date) {
  const cal = { calendar: [], exceptions: [] }, routes = new Map(), trips = new Map(), index = new Map();
  csv(files, 'calendar.txt', c => cal.calendar.push(c));
  csv(files, 'calendar_dates.txt', c => cal.exceptions.push(c));
  csv(files, 'routes.txt', r => routes.set(r.route_id, { line: r.route_short_name, type: kind(r.route_type) }));
  const days = dayShifts(cal, date);
  csv(files, 'stops.txt', s => index.set(s.stop_id, tt.stops.push({ name: s.stop_name, lat: Number(s.stop_lat), lon: Number(s.stop_lon) }) - 1));
  csv(files, 'trips.txt', t => {
    if (days.some(d => d.on.has(t.service_id))) trips.set(t.trip_id, { route: t.route_id, service: t.service_id, head: t.trip_headsign || '', times: [] });
  });
  // rozkład jest duży: czytamy go strumieniem, linia po linii
  let col = null, tripFirst = false;
  await eachLine(files['stop_times.txt'], line => {
    // większość wierszy to kursy z innych dni: odrzucamy je bez dzielenia na pola
    if (tripFirst && line[0] !== '"' && !trips.has(line.slice(0, line.indexOf(',')))) return;
    const c = split(line);
    if (!col) { col = Object.fromEntries(c.map((h, i) => [h.trim(), i])); tripFirst = col.trip_id === 0; return; }
    const t = trips.get(c[col.trip_id]), stop = index.get(c[col.stop_id]);
    if (!t || stop === undefined) return;
    t.times.push([Number(c[col.stop_sequence]), stop, minutes(c[col.arrival_time]), minutes(c[col.departure_time]), c[col.pickup_type] === '1', c[col.drop_off_type] === '1']);
  });
  for (const t of trips.values()) {
    if (t.times.length < 2) continue;
    t.times.sort((a, b) => a[0] - b[0]);
    const route = routes.get(t.route);
    for (const { on, shift } of days) if (on.has(t.service) && wanted(t.times[0][3], t.times.at(-1)[2], shift))
      addTrip(tt, route?.line || '?', route?.type || 'BUS', t.head, t.times.map(x => x.slice(1)), shift);
  }
}

function addSkm(tt, db, date) {
  const days = dayShifts(db, date);
  for (const s of db.stops.values()) tt.stopIndex.set(s.stopId, tt.stops.push({ name: s.name, lat: s.lat, lon: s.lon }) - 1);
  for (const t of db.trips.values()) for (const { on, shift } of days) {
    if (!on.has(t.service) || !wanted(t.times[0][3], t.times.at(-1)[2], shift)) continue;
    addTrip(tt, t.line, 'RAIL', t.head, t.times.map(([s, , arr, dep]) => [tt.stopIndex.get(skm.OFFSET + Number(s)), arr, dep, false, false]), shift);
  }
}

// Odległość w metrach (wystarczająco dokładna w skali miasta).
const meters = (a, b) => Math.hypot((a.lat - b.lat) * 111200, (a.lon - b.lon) * 65000);

function finish(tt) {
  tt.patterns = [...tt.byKey.values()];
  delete tt.byKey;
  tt.at = tt.stops.map(() => []);
  tt.patterns.forEach((p, i) => {
    p.trips.sort((a, b) => a.dep[0] - b.dep[0]);
    p.stops.forEach((s, pos) => tt.at[s].push([i, pos]));
  });
  // przejścia piesze między bliskimi słupkami
  const cells = new Map(), cell = s => [Math.floor(s.lat / 0.003), Math.floor(s.lon / 0.005)];
  tt.stops.forEach((s, i) => { const k = cell(s).join(); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); });
  tt.foot = tt.stops.map((s, i) => {
    const [y, x] = cell(s), out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const j of cells.get([y + dy, x + dx].join()) || []) {
      const d = meters(s, tt.stops[j]);
      if (j !== i && d <= 300) out.push([j, d]);
    }
    return out;
  });
  return tt;
}

// Trzymamy rozkład jednego dnia (pamięć serwera jest mała). Przeterminowany
// oddajemy od razu, a świeży układa się w tle.
let current = null, refreshing = false, building = Promise.resolve();
function timetable(date) {
  if (current?.date !== date) {
    const entry = current = build(date);
    entry.tt.catch(() => { if (current === entry) current = null; });
  } else if (current.ready && !refreshing && Date.now() - current.at > (current.partial ? 5 * 60e3 : 12 * 3600e3)) {
    refreshing = true;
    const entry = build(date);
    entry.tt.then(() => { if (current?.date === date) current = entry; }, e => { console.error('planer', e.message); current.at = Date.now(); })
      .finally(() => { refreshing = false; });
  }
  return current.tt;
}

function build(date) {
  const entry = { date, at: Date.now(), partial: false, ready: false };
  // układamy po jednym rozkładzie naraz, żeby nie zabrakło pamięci
  entry.tt = building.catch(() => {}).then(async () => {
    const began = Date.now();
    const tt = { stops: [], stopIndex: new Map(), byKey: new Map(), missing: [] };
    // Gdynię pobieramy równolegle; limit czekania liczy się dopiero po ułożeniu Gdańska
    const gdyLoad = gdynia.load();
    gdyLoad.catch(() => {});
    try { await addGdansk(tt, await gdanskFiles(), date); }
    catch (e) { tt.missing.push('Gdańsk'); console.error('planer, Gdańsk', e.message); }
    try {
      addGdynia(tt, await Promise.race([gdyLoad, new Promise((ok, no) => setTimeout(no, 20000, new Error('Gdynia nie odpowiada')).unref())]), date);
    } catch (e) { tt.missing.push('Gdynia'); console.error('planer, Gdynia', e.message); }
    try { addSkm(tt, await skm.load(), date); }
    catch (e) { tt.missing.push('SKM'); console.error('planer, SKM', e.message); }
    entry.partial = tt.missing.length > 0;
    finish(tt);
    entry.ready = true;
    entry.at = Date.now();
    console.log('planer', date, 'ułożony w', Math.round((Date.now() - began) / 1000) + ' s,', 'słupki', tt.stops.length, 'trasy', tt.patterns.length, 'kursy', tt.patterns.reduce((n, p) => n + p.trips.length, 0));
    if (!tt.patterns.length) throw new Error('brak rozkładu');
    return tt;
  });
  building = entry.tt;
  return entry;
}

function firstTrip(trips, i, ready) {
  let low = 0, high = trips.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (trips[mid].dep[i] < ready) low = mid + 1; else high = mid;
  }
  return trips[low];
}

const plain = s => String(s ?? '').toLowerCase().replace(/\s+\d\d$/, '').trim();

// Słupki, z których można zacząć lub na których skończyć: blisko punktu albo o tej samej nazwie.
function around(tt, point, speed) {
  const out = new Map(), name = plain(point.name);
  for (let radius = 500; radius <= 2000 && !out.size; radius *= 2) tt.stops.forEach((s, i) => {
    const d = meters(point, s), same = name && plain(s.name) === name && d <= 700;
    if ((same || d <= radius) && tt.at[i].length) out.set(i, same ? 0 : Math.ceil(d * 1.3 / speed));
  });
  return out;
}

// Jedno przejście algorytmu: najwcześniejszy przyjazd dla każdej liczby przejazdów.
function raptor(tt, from, to, start, rides, speed) {
  const n = tt.stops.length, best = new Float64Array(n).fill(Infinity), rounds = [];
  let arr = new Float64Array(n).fill(Infinity), marked = new Set(), bestEnd = Infinity;
  for (const [s, walk] of from) { arr[s] = start + walk; best[s] = arr[s]; marked.add(s); }
  for (let k = 1; k <= rides && marked.size; k++) {
    const queue = new Map();
    for (const s of marked) for (const [p, pos] of tt.at[s]) if (!(queue.get(p) <= pos)) queue.set(p, pos);
    const next = Float64Array.from(arr), ride = new Map(), walk = new Map(), reached = new Set();
    const margin = k > 1 ? 1 : 0;
    for (const [pi, first] of queue) {
      const p = tt.patterns[pi];
      let trip = null, board = -1;
      for (let i = first; i < p.stops.length; i++) {
        const s = p.stops[i];
        if (trip && !p.noAlight[i] && trip.arr[i] < best[s] && trip.arr[i] < bestEnd) {
          next[s] = best[s] = trip.arr[i];
          ride.set(s, { p, trip, board, alight: i });
          reached.add(s);
        }
        const ready = arr[s] + margin;
        if (!p.noBoard[i] && i < p.stops.length - 1 && ready < Infinity && (!trip || ready <= trip.dep[i])) {
          const t = firstTrip(p.trips, i, ready);
          if (t && (!trip || t.dep[i] < trip.dep[i])) { trip = t; board = i; }
        }
      }
    }
    marked = new Set(reached);
    for (const s of reached) {
      const at = ride.get(s).trip.arr[ride.get(s).alight];
      for (const [j, d] of tt.foot[s]) {
        const t = at + Math.ceil(d * 1.3 / speed);
        if (t < best[j] && t < bestEnd) { next[j] = best[j] = t; walk.set(j, { from: s, min: t - at }); marked.add(j); }
      }
    }
    arr = next;
    let end = Infinity, stop = -1;
    for (const [s, w] of to) if ((ride.has(s) || walk.has(s)) && arr[s] + w < end) { end = arr[s] + w; stop = s; }
    rounds.push({ ride, walk });
    if (end < bestEnd) { bestEnd = end; rounds[rounds.length - 1].end = { stop, time: end }; }
  }
  return rounds;
}

// Odtwarza przejazdy od końca; każdy etap pochodzi z rundy, w której powstał.
function trace(rounds, k, stop) {
  const legs = [];
  let s = stop;
  for (let r = k; r >= 0; r--) {
    const { ride, walk } = rounds[r];
    const w = walk.get(s), source = w ? w.from : s, leg = ride.get(source);
    if (!leg) continue; // w tej rundzie nic się nie zmieniło
    if (w) legs.unshift({ walk: w.min });
    legs.unshift(leg);
    s = leg.p.stops[leg.board];
  }
  return legs;
}

// Wcześniejsze przejazdy przesuwamy na najpóźniejsze, które jeszcze zdążą na przesiadkę.
function tighten(legs) {
  let limit = null;
  for (let i = legs.length - 1; i >= 0; i--) {
    const leg = legs[i];
    if (leg.walk !== undefined) { if (limit !== null) limit -= leg.walk; continue; }
    if (limit !== null) {
      const later = leg.p.trips.filter(t => t.arr[leg.alight] <= limit && t.dep[leg.board] >= leg.trip.dep[leg.board]).at(-1);
      if (later) leg.trip = later;
    }
    limit = leg.trip.dep[leg.board] - 1;
  }
}

function describe(tt, legs, from, to) {
  const rides = legs.filter(l => l.walk === undefined);
  const first = rides[0], last = rides.at(-1);
  const startWalk = from.get(first.p.stops[first.board]) || 0, endStop = last.p.stops[last.alight];
  const tail = legs.at(-1).walk ?? 0;
  const finalStop = tail ? [...tt.foot[endStop]].map(x => x[0]).filter(j => to.has(j)).sort((a, b) => to.get(a) - to.get(b))[0] : endStop;
  const endWalk = tail + (to.get(finalStop) || 0);
  const name = i => tt.stops[i].name;
  return { dep: first.trip.dep[first.board] - startWalk, arr: last.trip.arr[last.alight] + endWalk, transfers: rides.length - 1, startWalk, endWalk,
    legs: legs.filter((l, i) => l.walk === undefined || i < legs.length - 1).map(l => l.walk !== undefined ? { walk: l.walk } : {
      line: l.p.line, type: l.p.type, head: l.trip.head || name(l.p.stops.at(-1)), dep: l.trip.dep[l.board], arr: l.trip.arr[l.alight],
      from: name(l.p.stops[l.board]), to: name(l.p.stops[l.alight]),
      via: l.p.stops.slice(l.board + 1, l.alight).map((s, i) => [name(s), l.trip.arr[l.board + 1 + i]]) }) };
}

function search(tt, a, b, start, transfers, speed) {
  const from = around(tt, a, speed), to = around(tt, b, speed);
  if (!from.size || !to.size) return [];
  const found = new Map();
  let time = start;
  for (let step = 0; step < 12 && found.size < 16 && time < start + 24 * 60; step++) {
    const rounds = raptor(tt, from, to, time, transfers + 1, speed);
    let next = Infinity;
    rounds.forEach((round, k) => {
      if (!round.end) return;
      const legs = trace(rounds, k, round.end.stop);
      if (!legs.some(l => l.walk === undefined)) return;
      tighten(legs);
      const j = describe(tt, legs, from, to);
      found.set(j.legs.filter(l => l.line).map(l => l.line + '@' + l.dep).join('>'), j);
      next = Math.min(next, j.dep + 1);
    });
    if (next === Infinity) break;
    time = Math.max(next, time + 1);
  }
  const list = [...found.values()];
  // odrzucamy połączenia wyraźnie gorsze: wcześniejszy start, późniejszy przyjazd i nie mniej przesiadek
  return list.filter(x => !list.some(y => y !== x && y.dep >= x.dep && y.arr <= x.arr && y.transfers <= x.transfers &&
      (y.dep > x.dep || y.arr < x.arr || y.transfers < x.transfers)))
    // dodatkowa przesiadka dla zysku do 3 minut się nie opłaca
    .filter((x, i, all) => !all.some(y => y.transfers < x.transfers && y.dep >= x.dep && y.arr <= x.arr + 3))
    .sort((x, y) => x.dep - y.dep || x.arr - y.arr).slice(0, 12);
}

async function plan(q) {
  const point = k => {
    const [lat, lon] = q(k).split(',').map(Number);
    if (!lat || !lon) throw new Error('brak punktu ' + k);
    return { lat, lon, name: q(k + 'Name').slice(0, 80) };
  };
  const date = q('date'), time = q('time');
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d$/.test(time)) throw new Error('zła data lub godzina');
  const a = point('from'), b = point('to');
  const transfers = /^[0-3]$/.test(q('transfers')) ? Number(q('transfers')) : 2;
  const speed = { slow: 55, normal: 75, fast: 95 }[q('walk')] || 75; // metrów na minutę
  const tt = await timetable(date), began = Date.now();
  const key = [a.lat, a.lon, a.name, b.lat, b.lon, b.name, time, transfers, speed].join('|');
  tt.answers ||= new Map();
  const journeys = tt.answers.get(key) || search(tt, a, b, minutes(time), transfers, speed);
  tt.answers.set(key, journeys);
  if (tt.answers.size > 50) tt.answers.delete(tt.answers.keys().next().value);
  console.log('planer, szukanie', Date.now() - began, 'ms, wyniki', journeys.length);
  return { journeys, missing: tt.missing };
}

module.exports = { plan, timetable, search, addGdansk, addGdynia, finish };
