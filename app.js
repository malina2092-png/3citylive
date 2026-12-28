const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const api = async path => { const r = await fetch('api/' + path); if (!r.ok) throw new Error(r.status); return r.json(); };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const hm = d => new Date(d).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });

let favs = load('favs', []), favStops = load('favStops', []), dark = load('dark', true), city = load('city', 'all');
let vehicles = [], fleet = {}, stops = [], stopById = {};
let sel = null, selStop = null, vtab = 'route', token = 0;
const markers = new Map();
let showStops = load('showStops', true);
let ahead = [];  // przystanki przed wybranym pojazdem
const svg = body => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const icons = {
  bus: svg('<path d="M5 4h14a1 1 0 011 1v12H4V5a1 1 0 011-1zm1 3v5h12V7zM6 18h3v2H6zm9 0h3v2h-3z"/>'),
  tram: svg('<path d="M8 2h8v2h-3v1h3a3 3 0 013 3v8a3 3 0 01-3 3l2 3h-2l-2-3h-4l-2 3H6l2-3a3 3 0 01-3-3V8a3 3 0 013-3h3V4H8zm-1 7v4h10V9z"/>'),
  timetable: svg('<path d="M5 4h14v17H5zm2 5v2h10V9zm0 4v2h10v-2zm0 4v2h6v-2z"/>'),
};
const fleetOf = v => v.city === 'gda' ? fleet[v.code] : null;
const kind = v => v.type === 'TRAM' || /tram/i.test(fleetOf(v)?.transportationType || '') ? 'tram' : 'bus';

const map = L.map('map', { zoomControl: false }).setView([54.40, 18.58], 12);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
const stopLayer = L.layerGroup().addTo(map), routeLayer = L.layerGroup().addTo(map);
const theme = () => document.body.classList.toggle('dark', dark);
theme();

const late = s => s != null && s >= 90;
function delayText(s) {
  if (s == null) return 'brak danych o opóźnieniu';
  const m = Math.round(s / 60);
  return m > 0 ? `${m} min opóźnienia` : m < 0 ? `${-m} min przed czasem` : 'punktualnie';
}
const lineQuery = () => $('line').value.trim().toUpperCase();

async function loadVehicles() {
  const [gda, gdy] = await Promise.allSettled([api('gda-vehicles'), api('gdy-vehicles')]);
  const next = [], failed = [];
  if (gda.status === 'fulfilled') for (const v of gda.value.vehicles || [])
    next.push({ key: 'gda' + v.vehicleId, city: 'gda', line: v.routeShortName, code: String(v.vehicleCode),
      lat: v.lat, lon: v.lon, delay: v.delay, headsign: v.headsign, speed: v.speed, time: v.generated,
      dir: v.direction, service: v.vehicleService, routeId: v.routeId, tripId: v.tripId, start: v.scheduledTripStartTime });
  else failed.push('Gdańsk');
  if (gdy.status === 'fulfilled') for (const v of gdy.value.vehicles || [])
    next.push({ key: 'gdy' + v.vehicleId, city: 'gdy', line: v.routeShortName, code: String(v.vehicleCode),
      lat: v.lat, lon: v.lon, headsign: v.headsign, time: v.generated, dir: v.direction, service: v.vehicleService,
      routeId: v.routeId, tripId: v.tripId, startClock: v.startClock, date: v.date, type: v.type });
  else failed.push('Gdynia');
  vehicles = next;
  if (sel) sel = vehicles.find(v => v.key === sel.key) || sel;
  draw();
  $('status').textContent = `Pojazdy: ${vehicles.length} · ${hm(Date.now())}` + (failed.length ? ` · brak danych: ${failed.join(', ')}` : '');
}

function draw() {
  const q = lineQuery(), seen = new Set(), full = map.getZoom() >= 15, view = map.getBounds().pad(0.2);
  for (const v of vehicles) {
    if (!v.lat || !v.lon || !view.contains([v.lat, v.lon])) continue;
    if ((q && String(v.line).toUpperCase() !== q) || (city !== 'all' && v.city !== city)) continue;
    seen.add(v.key);
    const brigade = v.service?.split('-')[1];
    const html = `<div class="veh ${v.city} ${late(v.delay) ? 'late' : ''} ${sel?.key === v.key ? 'sel' : ''}">
      ${v.dir != null ? `<u style="transform:rotate(${Number(v.dir)}deg)">↑</u>` : ''}${icons[kind(v)]}<b>${esc(v.line)}</b>
      ${full ? `<small>${brigade ? '/' + esc(brigade) : ''}/${esc(v.code)}</small>` : ''}
      ${full && fleetOf(v)?.wheelchairsRamp ? '<em>♿</em>' : ''}</div>`;
    const icon = L.divIcon({ className: '', iconSize: [0, 0], html });
    let m = markers.get(v.key);
    if (!m) { m = L.marker([v.lat, v.lon], { icon, zIndexOffset: 500 }).addTo(map); markers.set(v.key, m); m.html = html; }
    else { m.setLatLng([v.lat, v.lon]); if (m.html !== html) { m.setIcon(icon); m.html = html; } }
    m.off('click').on('click', () => openVehicle(v));
  }
  for (const [k, m] of markers) if (!seen.has(k)) { m.remove(); markers.delete(k); }
  $('fav').textContent = favs.includes(q) ? '★' : '☆';
}

function drawStops() {
  stopLayer.clearLayers();
  if (course || (!sel && (map.getZoom() < 14 || !showStops))) return;
  const b = map.getBounds(), icon = L.divIcon({ className: '', iconSize: [28, 28], html: `<div class="stop">${icons.timetable}</div>` });
  const list = sel ? ahead.map(id => stopById[id]).filter(Boolean) : stops;
  for (const s of list) if (b.contains([s.lat, s.lon]))
    L.marker([s.lat, s.lon], { icon }).on('click', () => openStop(s)).addTo(stopLayer);
}
map.on('moveend', () => { drawStops(); draw(); });

const stopName = s => s ? `${s.name} ${s.code}` : 'Przystanek';

function closePanel() { course = null; map.closePopup(); $('panel').classList.remove('big', 'small'); sel = selStop = null; ahead = []; token++; $('panel').hidden = true; routeLayer.clearLayers(); draw(); }
$('close').onclick = () => { closePanel(); drawStops(); };
const syncStar = () => { $('pfav').textContent = favs.includes(String((course || sel)?.line).toUpperCase()) ? '★' : '☆'; };
$('pfav').onclick = () => {
  if (selStop) return toggleFavStop(selStop.stopId);
  const q = String((course || sel).line).toUpperCase();
  favs = favs.includes(q) ? favs.filter(f => f !== q) : [...favs, q];
  save('favs', favs); syncStar();
};
$('share').onclick = async () => {
  const text = course ? `Linia ${course.line} → ${course.to}, kurs ${course.time}` : selStop ? `Przystanek ${stopName(selStop)}` : `Linia ${sel.line} → ${sel.headsign || ''}, pojazd ${sel.code}, ${delayText(sel.delay)}`;
  try {
    if (navigator.share) await navigator.share({ text, url: location.origin });
    else { await navigator.clipboard.writeText(text); $('status').textContent = 'Skopiowano'; }
  } catch {}
};
// Trzy wysokości panelu: zwykła, duża i zwinięta.
$('expand').onclick = () => { $('panel').classList.remove('small'); $('panel').classList.toggle('big'); };
$('handle').onclick = () => {
  const c = $('panel').classList;
  if (c.contains('big')) c.remove('big'); else c.toggle('small');
};

// ---------- pojedynczy kurs ----------
let course = null;
const served = rows => rows.filter(r => !r.nonpassenger && !r.virtual);
const latLngs = d => d.coordinates.map(([a, b]) => a > 40 ? [a, b] : [b, a]);

// c = { run, from, line, type, routeId, date, brigade, back }
async function openCourse(c) {
  closePanel();
  const rows = served(c.run).filter(r => r.stopSequence >= (c.from ?? 0));
  if (!rows.length) return;
  const last = stopById[rows.at(-1).stopId];
  course = { ...c, rows, to: stopName(last), time: clock(mins(rows[0].departureTime)) };
  const mine = course;
  $('panel').hidden = false; $('actions').hidden = false; syncStar(); drawStops(); draw();
  $('content').innerHTML = `<div class="stick"><div class="top"><div class="title"><span class="badge">${c.type === 'TRAM' ? icons.tram : icons.bus} ${esc(c.line)}</span><span>${esc(last?.name || '')}</span></div></div>
    <div class="top"><button class="ghost" data-back="1">‹ Wróć</button><span class="muted">${esc(c.date)}${c.brigade ? ' · brygada ' + esc(c.brigade) : ''}</span></div></div>
    <div class="course">${rows.map((r, i) => `<button class="row" data-stop="${Number(r.stopId)}" data-time="${clock(mins(r.departureTime))}">
      <i>${i + 1}</i><span>${r.onDemand ? '✋ ' : ''}${esc(stopName(stopById[r.stopId]))}</span><span class="chip">${clock(mins(r.departureTime))}</span></button>`).join('')}</div>`;
  $('content').scrollTop = 0;
  const points = rows.map(r => stopById[r.stopId]);
  const marks = points.map((s, i) => s && L.marker([s.lat, s.lon], { zIndexOffset: 300,
    icon: L.divIcon({ className: '', iconSize: [26, 26], html: `<div class="num">${i + 1}</div>` }) })
    .on('click', () => focusStop(s, clock(mins(rows[i].departureTime)))));
  const fit = list => { if (list.length) map.fitBounds(list, { paddingTopLeft: [30, 30], paddingBottomRight: [30, map.getSize().y * 0.6], animate: false }); };
  fit(points.filter(Boolean).map(s => [s.lat, s.lon]));
  let line = points.filter(Boolean).map(s => [s.lat, s.lon]);
  try {
    const full = latLngs(await api(`gda-shape?routeId=${c.routeId}&tripId=${c.run[0].tripId}&date=${c.date}`));
    const s = points[0];
    line = full;
    // trasa zaczyna się od pierwszego pokazanego przystanku
    if (s && full.length && rows[0] !== served(c.run)[0]) {
      const d = p => Math.hypot(p[0] - s.lat, (p[1] - s.lon) * 0.58);
      line = full.slice(full.reduce((best, p, i) => d(p) < d(full[best]) ? i : best, 0));
    }
  } catch (e) { console.error(e); }
  if (course !== mine) return;
  routeLayer.clearLayers();
  L.polyline(line, { color: '#ffb454', weight: 5 }).addTo(routeLayer);
  marks.forEach(m => m && m.addTo(routeLayer));
}

// ---------- pojazd ----------
function openVehicle(v, start = 'route') { closePanel(); sel = v; vtab = start; openRuns.clear(); $('panel').hidden = false; $('actions').hidden = false; syncStar(); drawStops(); $('content').innerHTML = ''; draw(); renderVehicle(true); }

// Godziny w rozkładzie mają datę 1899-12-30 (lub -31 po północy).
const mins = t => (t.slice(8, 10) === '31' ? 1440 : 0) + Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));
const clock = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function splitRuns(rows) {
  const runs = [], last = {};
  for (const r of [...rows].sort((a, b) => mins(a.departureTime) - mins(b.departureTime) || a.stopSequence - b.stopSequence)) {
    const k = r.busServiceName + '|' + r.tripId;
    if (!last[k] || r.stopSequence <= last[k].at(-1).stopSequence) runs.push(last[k] = []);
    last[k].push(r);
  }
  return runs;
}

function routeHtml(v, runs) {
  let mine = runs.filter(r => r[0].tripId === v.tripId);
  const same = mine.filter(r => r[0].busServiceName === v.service);
  if (same.length) mine = same;
  if (!mine.length || !(v.start || v.startClock)) return '<p>Brak trasy w rozkładzie.</p>';
  const start = mins('1899-12-30T' + (v.startClock || hm(v.start)));
  const run = mine.sort((a, b) => Math.abs(mins(a[0].departureTime) % 1440 - start) - Math.abs(mins(b[0].departureTime) % 1440 - start))[0];
  const d = Math.round((v.delay || 0) / 60);
  let now = mins('1899-12-30T' + hm(Date.now()));
  if (mins(run[0].departureTime) - now > 720) now += 1440;
  const all = run.filter(r => !r.nonpassenger && !r.virtual);
  // Gdzie jest pojazd: odcinek trasy najbliżej GPS, a przy remisie najbliższy czasowo.
  const at = locate(v, all.map(r => stopById[r.stopId]), all.map(r => mins(r.departureTime) + d), now);
  let from = at ? at.from : all.findLastIndex(r => mins(r.departureTime) + d < now);
  const next = all.slice(from + 1);
  ahead = next.map(r => r.stopId);
  drawStops();
  const row = (r, passed, tag = '') => {
    const t = mins(r.departureTime), left = t + d - now;
    return `<button class="row ${passed ? 'past' : ''} ${tag && !passed ? 'target' : ''}" data-stop="${Number(r.stopId)}" data-time="${clock(t + d)}">
      <i></i><span>${tag ? `<small class="tag">${tag}</small>` : ''}${esc(stopName(stopById[r.stopId]))}${r.onDemand ? ' <small class="muted">na żądanie</small>' : ''}</span>
      <span class="when">${!passed && left >= 0 && left < 30 ? `<b>${left < 1 ? '&lt;1' : left} min</b>` : ''}
      <span>${d && !passed ? `<s>${clock(t)}</s>` : ''}<span class="chip ${late(v.delay) ? 'late' : ''}">${clock(t + d)}</span></span></span></button>`;
  };
  // opis słowny: gdzie dokładnie jest pojazd
  const name = r => `<b>${esc(stopName(stopById[r.stopId]))}</b>`;
  const what = kind(v) === 'tram' ? 'Tramwaj' : 'Autobus';
  const stands = at?.atStop && next.length;
  const text = !next.length ? `${what} skończył trasę`
    : stands ? `${what} stoi na przystanku ${name(next[0])}`
    : from < 0 ? `${what} jeszcze przed przystankiem ${name(next[0])}`
    : `${what} jest między ${name(all[from])} a ${name(next[0])}`;
  const bus = `<div class="here"><span>${icons[kind(v)]}</span><p>${text}${at ? '' : '<small>szacunek z rozkładu</small>'}</p></div>`;
  return '<div class="line">' + (from >= 0 ? row(all[from], true, 'Poprzedni') : '') + bus +
    next.map((r, i) => row(r, false, i ? '' : stands ? 'Tu stoi' : 'Następny')).join('') + '</div>';
}

// Zwraca indeks ostatnio miniętego przystanku na podstawie pozycji pojazdu.
function locate(v, points, times, now) {
  const k = Math.cos(v.lat * Math.PI / 180), xy = p => [(p.lon - v.lon) * 111320 * k, (p.lat - v.lat) * 111320];
  const segments = [];
  for (let i = 0; i < points.length - 1; i++) {
    if (!points[i] || !points[i + 1]) continue;
    const [ax, ay] = xy(points[i]), [bx, by] = xy(points[i + 1]), dx = bx - ax, dy = by - ay;
    const f = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    segments.push({ i, dist: Math.hypot(ax + f * dx, ay + f * dy), a: Math.hypot(ax, ay), b: Math.hypot(bx, by) });
  }
  if (!segments.length) return null;
  const min = Math.min(...segments.map(s => s.dist));
  if (min > 700) return null;  // objazd albo błąd GPS: zostaje rozkład
  const best = segments.filter(s => s.dist <= min + 60).sort((x, y) => Math.abs(times[x.i + 1] - now) - Math.abs(times[y.i + 1] - now))[0];
  if (best.b < 40) return { from: best.i, atStop: true };
  if (best.a < 40) return { from: best.i - 1, atStop: true };
  return { from: best.i };
}

// Przesuwa mapę na przystanek i pokazuje dymek nad panelem.
let focusPopup;
function focusStop(s, time) {
  $('panel').classList.remove('big', 'small');
  map.setView([s.lat, s.lon], 17, { animate: false });
  map.panBy([0, map.getSize().y * 0.3], { animate: false });
  const box = document.createElement('div');
  box.innerHTML = `<b>${esc(stopName(s))}</b><br>${time ? 'odjazd ' + esc(time) + '<br>' : ''}<button>Wszystkie odjazdy</button>`;
  box.querySelector('button').onclick = () => openStop(s);
  focusPopup = L.popup({ autoPan: false, offset: [0, -10] }).setLatLng([s.lat, s.lon]).setContent(box).openOn(map);
}

const openRuns = new Set(), lengths = {};
let brigade = [];
const duration = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
const runKey = run => `${run[0].tripId}|${run[0].departureTime}`;

function brigadeHtml(v, runs) {
  brigade = runs.filter(r => r[0].busServiceName === v.service).map(served).filter(r => r.length > 1)
    .sort((x, y) => mins(x[0].departureTime) - mins(y[0].departureTime));
  if (!brigade.length) return '<p>Brak rozkładu brygady.</p>';
  let now = mins('1899-12-30T' + hm(Date.now()));
  if (mins(brigade[0][0].departureTime) - now > 720) now += 1440;
  let next = brigade.findIndex(r => mins(r.at(-1).arrivalTime) >= now);
  if (next < 0) next = brigade.length - 1;
  const point = (time, r, extra = '') => `<div class="end"><time>${clock(time)}</time><i></i><div><b>${esc(stopName(stopById[r.stopId]))}</b>${extra}</div></div>`;
  return '<button class="primary" data-jump="1">Przenieś do najbliższego kursu ↓</button>' + brigade.map((run, i) => {
    const start = mins(run[0].departureTime), end = mins(run.at(-1).arrivalTime), key = runKey(run), open = openRuns.has(key);
    const rest = i ? start - mins(brigade[i - 1].at(-1).arrivalTime) : 0;
    const km = lengths[`${v.routeId}|${run[0].tripId}`];
    const stopsList = open ? `<ul>${run.slice(1, -1).map(r => `<li><span>${clock(mins(r.departureTime))}</span> ${esc(stopName(stopById[r.stopId]))}</li>`).join('')}</ul>` : '';
    return (rest > 0 ? `<div class="pause"><time>${duration(rest)}</time><span>Przerwa</span></div>` : '') +
      `<div class="trip ${end < now ? 'past' : ''} ${i === next ? 'next' : ''}">` +
      point(start, run[0], `<small>Czas przejazdu: ${duration(end - start)}<br>Dystans: <span data-km="${Number(run[0].tripId)}">${km ? km.toFixed(2) + ' km' : '…'}</span></small>
        <button class="ghost" data-course="${i}">🗺 Kurs na mapie</button> <button class="ghost" data-more="${i}">${open ? 'Zwiń ▴' : 'Rozwiń ▾'}</button>${stopsList}`) +
      point(end, run.at(-1)) + '</div>';
  }).join('');
}

// Długości tras liczone z ich przebiegu; dopisywane, gdy dane dotrą.
async function fillLengths(v) {
  const date = v.date || today();
  for (const id of new Set(brigade.map(r => r[0].tripId))) {
    const key = `${v.routeId}|${id}`;
    try {
      if (!lengths[key]) {
        const pts = latLngs(await api(`gda-shape?routeId=${v.routeId}&tripId=${id}&date=${date}`));
        lengths[key] = pts.slice(1).reduce((sum, p, i) => sum + map.distance(pts[i], p), 0) / 1000;
      }
    } catch (e) { console.error(e); continue; }
    if (sel?.key !== v.key || vtab !== 'brig') return;
    for (const el of $('content').querySelectorAll(`[data-km="${Number(id)}"]`)) el.textContent = lengths[key].toFixed(2) + ' km';
  }
}

// W Gdyni przewoźnika wskazuje pierwsza cyfra czterocyfrowego numeru taborowego.
const GDY_CARRIERS = { 2: 'PKM Gdynia', 3: 'PKT Gdynia', 5: 'PKA Gdynia', 6: 'PKS Gdynia', 7: 'PA Gryf' };
const CARRIER_NAMES = { 'PKM Gdynia': 'Przedsiębiorstwo Komunikacji Miejskiej', 'PKT Gdynia': 'Przedsiębiorstwo Komunikacji Trolejbusowej',
  'PKA Gdynia': 'Przedsiębiorstwo Komunikacji Autobusowej', GAiT: 'Gdańskie Autobusy i Tramwaje' };

function carrierHtml(v, f) {
  const name = v.city === 'gda' ? f?.carrier : /^\d{4}$/.test(v.code) ? GDY_CARRIERS[v.code[0]] : null;
  const [organizer, site] = v.city === 'gda' ? ['ZTM w Gdańsku', 'ztm.gda.pl'] : ['ZKM w Gdyni', 'zkmgdynia.pl'];
  return `<div class="carrier"><span class="muted">Przewoźnik</span><b>${esc(name || 'brak danych')}</b>
    ${CARRIER_NAMES[name] ? `<span>${CARRIER_NAMES[name]}</span>` : ''}
    <span class="muted">Organizator: ${organizer} · <a href="https://${site}" target="_blank" rel="noopener">${site}</a></span></div>`;
}

function vehicleHtml(v) {
  const f = v.city === 'gda' ? fleet[v.code] : null;
  if (!f) return carrierHtml(v) + '<p>Brak danych o modelu pojazdu.</p>';
  const rows = [['Model', `${f.brand} ${f.model}`], ['Rok produkcji', f.productionYear], ['Długość (m)', f.length],
    ['Miejsca siedzące', f.seats], ['Miejsca stojące', f.standingPlaces]];
  for (const [n, k] of [['Klimatyzacja', 'airConditioning'], ['Rampa dla wózków', 'wheelchairsRamp'], ['USB', 'usb'], ['Biletomat', 'ticketMachine'], ['Uchwyty na rowery', 'bikeHolders']])
    rows.push([n, f[k] ? 'tak' : 'nie']);
  return carrierHtml(v, f) + rows.map(([a, b]) => `<div class="row"><span class="muted">${a}</span><span>${esc(b)}</span></div>`).join('') +
    (/^https:/.test(f.photo) ? `<p><img src="${esc(f.photo)}" alt="Zdjęcie pojazdu"></p>` : '');
}

async function renderVehicle(first) {
  const v = sel, mine = ++token;
  const age = Math.max(0, Math.round((Date.now() - new Date(v.time)) / 1000));
  const head = `<div class="stick"><div class="top"><div class="title"><span class="badge">${icons[kind(v)]} ${esc(v.line)}</span><span>${esc(v.headsign || '')}</span></div>
    <span class="muted">◉ ${age}s temu</span></div>
    <div class="top"><span class="chip ${late(v.delay) ? 'late' : ''}">↻ ${delayText(v.delay)}</span>
    <span class="muted">nr ${esc(v.code)}${v.service ? '/' + esc(v.service) : ''}${v.speed != null ? ', ' + esc(v.speed) + ' km/h' : ''}</span></div>
    <div class="tabs">${[['route', 'Trasa'], ['veh', 'Pojazd'], ['brig', 'Rozkład brygadowy']].map(([k, n]) => `<button class="${vtab === k ? 'on' : ''}" data-vtab="${k}">${n}</button>`).join('')}</div></div>`;
  const put = body => { if (mine !== token) return; const y = $('content').scrollTop; $('content').innerHTML = head + body; $('content').scrollTop = y; };
  if (vtab === 'veh') put(vehicleHtml(v));
  if (!v.routeId || !v.tripId) { if (vtab !== 'veh') put('<p>Ten pojazd nie ma teraz przypisanego kursu.</p>'); return; }
  if (first) drawShape(v, mine);
  if (vtab === 'veh') return;
  if (first) put('<p>Ładowanie…</p>');
  try {
    const d = await api(`gda-stoptimes?routeId=${v.routeId}&date=${v.date || today()}`);
    const runs = splitRuns(d.stopTimes || []);
    put(vtab === 'route' ? routeHtml(v, runs) : brigadeHtml(v, runs));
    if (vtab === 'brig' && mine === token) fillLengths(v);
  } catch (e) { console.error(e); put('<p>Nie udało się pobrać rozkładu.</p>'); }
}

async function drawShape(v, mine) {
  try {
    const d = await api(`gda-shape?routeId=${v.routeId}&tripId=${v.tripId}&date=${v.date || today()}`);
    if (sel?.key !== v.key) return;
    routeLayer.clearLayers();
    const points = d.coordinates.map(([a, b]) => a > 40 ? [a, b] : [b, a]);
    L.polyline(points, { color: '#3b82f6', weight: 5 }).addTo(routeLayer);
    map.panTo([v.lat, v.lon], { animate: false });
    map.panBy([0, map.getSize().y * 0.27], { animate: false });
  } catch (e) { console.error(e); }
}

$('content').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const { vtab: t, stop, time, more, jump, back } = b.dataset;
  if (t) { vtab = t; renderVehicle(false); }
  if (back && course) { const go = course.back; closePanel(); drawStops(); go?.(); }
  const nextTrip = jump && $('content').querySelector('.trip.next');
  // przewijamy tuż pod nieruchomy nagłówek
  if (nextTrip) $('content').scrollBy({ top: nextTrip.getBoundingClientRect().top - $('content').querySelector('.stick').getBoundingClientRect().bottom, behavior: 'smooth' });
  if (more !== undefined && sel) { const k = runKey(brigade[more]); openRuns.has(k) ? openRuns.delete(k) : openRuns.add(k); renderVehicle(false); }
  if (b.dataset.course !== undefined && sel) {
    const v = sel;
    openCourse({ run: brigade[b.dataset.course], line: v.line, type: kind(v) === 'tram' ? 'TRAM' : 'BUS', routeId: v.routeId,
      date: v.date || today(), brigade: v.service, back: () => openVehicle(vehicles.find(x => x.key === v.key) || v, 'brig') });
  }
  if (stop && stopById[stop]) focusStop(stopById[stop], time);
};

// ---------- zakładki ----------
const stopRow = s => `<button class="row" data-stop="${Number(s.stopId)}"><span>${esc(stopName(s))}</span><span>›</span></button>`;
const plain = html => new DOMParser().parseFromString(String(html ?? ''), 'text/html').body.textContent.trim();
let tab = 'map';

let vehicleQuery = '';
const plainText = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');

// Szuka po numerze bocznym, linii, brygadzie, kierunku i modelu.
function vehicleResults() {
  const q = plainText(vehicleQuery.trim()), box = $('vr');
  if (!box) return;
  if (!q) { box.innerHTML = `<p class="muted">Wpisz numer pojazdu, linię, brygadę, kierunek albo model. Teraz na trasie: ${vehicles.length}.</p>`; return; }
  const model = f => f ? `${f.brand} ${f.model}` : '';
  // trafienia w numer i linię idą na górę listy
  const rank = v => plainText(v.code) === q ? 0 : plainText(v.line) === q ? 1 : plainText(v.code).startsWith(q) ? 2 : 3;
  const found = vehicles.filter(v => (q.length < 3 ? plainText(v.code) === q : plainText(v.code).includes(q)) || plainText(v.line) === q ||
      plainText(`${v.service || ''}|${v.headsign || ''}|${model(fleetOf(v))}`).includes(q))
    .sort((x, y) => rank(x) - rank(y) || String(x.line).localeCompare(String(y.line), 'pl', { numeric: true }));
  const running = new Set(vehicles.filter(v => v.city === 'gda').map(v => v.code));
  const idle = q.length < 3 ? [] : Object.entries(fleet).filter(([code, f]) => !running.has(code) && (code.includes(q) || plainText(model(f)).includes(q)));
  box.innerHTML = found.slice(0, 80).map(v => `<button class="card" data-veh="${esc(v.key)}">
      <span class="badge">${icons[kind(v)]} ${esc(v.line)}</span>
      <span class="grow">${esc(v.headsign || 'brak kierunku')}<br><span class="muted">nr ${esc(v.code)}${v.service ? ' · brygada ' + esc(v.service) : ''}${fleetOf(v) ? '<br>' + esc(model(fleetOf(v))) : ''}</span></span>
      <span class="muted">${v.city === 'gda' ? 'Gdańsk' : 'Gdynia'}</span></button>`).join('') +
    (idle.length ? `<h3>Poza trasą (Gdańsk)</h3>${idle.slice(0, 20).map(([code, f]) => `<div class="row"><span>nr ${esc(code)}<br><span class="muted">${esc(model(f))}</span></span><span class="muted">nie jedzie teraz</span></div>`).join('')}` : '') ||
    '<p>Nic nie znaleziono.</p>';
}

function showVehicle(key) {
  const v = vehicles.find(x => x.key === key);
  if (!v) return;
  if (city !== 'all' && v.city !== city) { city = 'all'; save('city', city); }
  if (lineQuery() && lineQuery() !== String(v.line).toUpperCase()) { $('line').value = ''; $('search').hidden = true; }
  showTab('map');
  map.setView([v.lat, v.lon], 16, { animate: false });
  openVehicle(v);
}
$('find').onclick = () => { closePanel(); drawStops(); showTab('find'); $('vq').focus(); };
$('page').addEventListener('input', e => { if (e.target.id === 'vq') { vehicleQuery = e.target.value; vehicleResults(); } });

const pages = {
  find: () => `<h2>Szukaj pojazdu</h2><input id="vq" type="search" placeholder="np. 2001, N4, Pesa" value="${esc(vehicleQuery)}"><div id="vr"></div>`,
  favs: () => `<h2>Ulubione</h2><h3>Linie</h3>${favs.map(l => `<button class="row" data-line="${esc(l)}"><span><b class="badge">${esc(l)}</b></span><span>›</span></button>`).join('') || '<p class="muted">Otwórz filtr na mapie, wpisz linię i dotknij ☆.</p>'}
    <h3>Przystanki</h3>${favStops.map(id => stopById[id]).filter(Boolean).map(stopRow).join('') || '<p class="muted">Dotknij przystanku i dodaj go do ulubionych.</p>'}`,
  times: () => timesPage(),
  msgs: () => '<h2>Komunikaty ZTM Gdańsk</h2><div id="msgs">Ładowanie…</div>',
  menu: () => `<h2>Menu</h2>
    <button class="row" data-theme="1"><span>Ciemna mapa</span><span>${dark ? 'tak' : 'nie'}</span></button>
    <button class="row" data-city="1"><span>Pojazdy na mapie</span><span>${{ all: 'Gdańsk i Gdynia', gda: 'Gdańsk', gdy: 'Gdynia' }[city]}</span></button>
    <p class="muted">Dane: ZTM w Gdańsku i otwarte dane Gdyni (CC BY). Mapa: OpenStreetMap.</p>`,
};

async function showTab(t) {
  tab = t;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $('page').hidden = t === 'map';
  if (t === 'map') return map.invalidateSize();
  $('page').innerHTML = pages[t]();
  if (t === 'times') return renderTimes();
  if (t === 'find') return vehicleResults();
  if (t !== 'msgs') return;
  try {
    const d = await api('gda-messages');
    const html = (d.results || []).map(m => typeof m === 'string' ? `<article>${esc(plain(m))}</article>`
      : `<article><b>${esc(plain(m.title))}</b>\n${m.lineNumbers?.length ? 'Linie: ' + esc(m.lineNumbers.join(', ')) + '\n' : ''}${esc(plain(m.content || m.summary))}</article>`).join('');
    if (tab === 'msgs') $('msgs').innerHTML = html || 'Brak komunikatów.';
  } catch { if (tab === 'msgs') $('msgs').textContent = 'Nie udało się pobrać komunikatów.'; }
}
document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };
$('page').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (tab === 'times') return timesClick(d);
  if (d.veh) return showVehicle(d.veh);
  if (d.stop && stopById[d.stop]) { const s = stopById[d.stop]; showTab('map'); map.setView([s.lat, s.lon], 16); openStop(s); }
  if (d.line) { closePanel(); showTab('map'); $('search').hidden = false; $('line').value = d.line; map.setZoom(11); draw(); }
  if (d.theme) { dark = !dark; save('dark', dark); theme(); showTab('menu'); }
  if (d.city) { city = { all: 'gda', gda: 'gdy', gdy: 'all' }[city]; save('city', city); draw(); showTab('menu'); }
};

$('filter').onclick = () => { $('search').hidden = !$('search').hidden; if ($('search').hidden) { $('line').value = ''; draw(); } };
$('line').oninput = draw;
$('fav').onclick = () => {
  const q = lineQuery(); if (!q) return;
  favs = favs.includes(q) ? favs.filter(f => f !== q) : [...favs, q];
  save('favs', favs); draw();
};
$('layers').onclick = () => {
  showStops = !showStops; save('showStops', showStops); drawStops();
  $('status').textContent = showStops ? 'Przystanki włączone (widać je po przybliżeniu)' : 'Przystanki ukryte';
};
$('favbtn').onclick = () => showTab('favs');
$('zin').onclick = () => map.zoomIn();
$('zout').onclick = () => map.zoomOut();
let meDot;
$('me').onclick = () => map.locate({ setView: true, maxZoom: 16 });
map.on('locationfound', e => { meDot?.remove(); meDot = L.circleMarker(e.latlng, { radius: 8, color: '#fff', fillColor: '#3b82f6', fillOpacity: 1 }).addTo(map); });
map.on('locationerror', () => { $('status').textContent = 'Nie udało się ustalić lokalizacji'; });

async function loadStops() {
  try {
    const d = await api('gda-stops');
    stopById = Object.fromEntries(d.stops.map(x => [x.stopId, x]));
    stops = d.stops.filter(x => !x.hidden && x.lat && x.lon);
    drawStops();
    if (tab === 'favs') showTab('favs');
  } catch (e) {
    console.error(e);
    $('status').textContent = 'Nie udało się pobrać przystanków, ponawiam…';
    setTimeout(loadStops, 10000);
  }
}

async function init() {
  loadStops();
  api('gda-fleet').then(d => { fleet = Object.fromEntries(d.results.map(v => [String(v.vehicleCode), v])); draw(); }).catch(console.error);
  const tick = async () => {
    if (!document.hidden) {
      await loadVehicles().catch(console.error);
      if (sel && vtab !== 'veh') renderVehicle(false);
      if (selStop) renderStop();
      if (tab === 'find') vehicleResults();
    }
    setTimeout(tick, 15000);
  };
  tick();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
