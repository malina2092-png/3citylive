const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const api = async path => { const r = await fetch('api/' + path, { signal: AbortSignal.timeout?.(20000) }); if (!r.ok) throw new Error(r.status); return r.json(); };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const hm = d => new Date(d).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Warsaw' });

let favVehs = load('favVehs', []);
const isFavVeh = v => favVehs.some(x => x.city === v.city && x.code === v.code);
let favs = load('favs', []), favStops = load('favStops', []), dark = load('dark', true), city = load('city', 'all');
const PALETTES = { green: 'czerń i zieleń', mint: 'grafit i mięta', pink: 'czerń i róż', violet: 'fiolet', navy: 'granat i bursztyn' };
// nowy zestaw włączamy raz także tym, którzy mieli już wybrany inny
if (!load('greenSeen', false)) { save('palette', 'green'); save('greenSeen', true); }
let palette = load('palette', 'green'), labels = load('labels', 'auto'), depMode = load('depMode', 'min'), startAt = load('startAt', null);
let vehicles = [], fleet = {}, stops = [], stopById = {};
let sel = null, selStop = null, vtab = 'route', token = 0;
const markers = new Map();
let showStops = load('showStops', true);
let showTickets = load('showTickets', false);
let awake = load('awake', false), wakeLock = null, wakePending = false;
let ahead = [];  // przystanki przed wybranym pojazdem
const svg = body => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const icons = {
  bus: svg('<path d="M5 4h14a1 1 0 011 1v12H4V5a1 1 0 011-1zm1 3v5h12V7zM6 18h3v2H6zm9 0h3v2h-3z"/>'),
  tram: svg('<path d="M8 2h8v2h-3v1h3a3 3 0 013 3v8a3 3 0 01-3 3l2 3h-2l-2-3h-4l-2 3H6l2-3a3 3 0 01-3-3V8a3 3 0 013-3h3V4H8zm-1 7v4h10V9z"/>'),
  train: svg('<path d="M7 2h10a3 3 0 013 3v10a3 3 0 01-3 3l2 4h-2.300l-1.500-3H8.800l-1.500 3H5l2-4a3 3 0 01-3-3V5a3 3 0 013-3zM6 6v5h12V6zm2.500 7.500a1.500 1.500 0 100 3 1.500 1.500 0 000-3zm7 0a1.500 1.500 0 100 3 1.500 1.500 0 000-3z"/>'),
  timetable: svg('<path d="M5 4h14v17H5zm2 5v2h10V9zm0 4v2h10v-2zm0 4v2h6v-2z"/>'),
};
// dane z bazy ZTM z nałożonymi poprawkami z panelu administratora
let fixes = load('sharedFixes', {});
function carOf(city, code) {
  const base = city === 'gda' ? fleet[code] : null, fix = fixes[`${city}:${code}`];
  return base || fix ? { ...base, ...fix } : null;
}
const fleetOf = v => carOf(v.city, v.code);
const kind = v => v.type === 'TRAM' || /tram/i.test(fleetOf(v)?.transportationType || '') ? 'tram' : 'bus';

// sam odnośnik do biblioteki map, bez domyślnej flagi
L.Control.Attribution.prototype.options.prefix = '<a href="https://leafletjs.com">Leaflet</a>';
// Safari na iPhonie ignoruje blokadę powiększania strony z nagłówka
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, e => e.preventDefault(), { passive: false });
// iPhone potrafi mimo blokad powiększyć całą aplikację po podwójnym stuknięciu, więc obsługujemy je sami.
let touchFrom = null, lastTap = null;
document.addEventListener('touchstart', e => {
  touchFrom = e.touches.length === 1 ? e.touches[0] : null;
  if (!touchFrom) lastTap = null;
}, { passive: true, capture: true });
document.addEventListener('touchend', e => {
  const t = e.changedTouches[0], far = (a, d) => Math.hypot(t.clientX - a.clientX, t.clientY - a.clientY) > d;
  if (!touchFrom || e.touches.length || far(touchFrom, 12)) { lastTap = null; return; }
  const double = lastTap && e.timeStamp - lastTap.time < 350 && !far(lastTap, 40);
  lastTap = double ? null : { clientX: t.clientX, clientY: t.clientY, time: e.timeStamp };
  if (!double || e.target.closest('input, select, textarea, label, a, summary') || !e.cancelable) return;
  e.preventDefault();
  const control = e.target.closest('button, .leaflet-marker-icon');
  if (control) control.click();
  else if (e.target.closest('#map')) map.setZoomAround(map.mouseEventToContainerPoint(t), map.getZoom() + 1);
}, { passive: false, capture: true });
const map = L.map('map', { zoomControl: false }).setView(startAt?.center || [54.40, 18.58], startAt?.zoom || 12);
if (startAt?.me) map.locate({ setView: true, maxZoom: 15 });
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
const stopLayer = L.layerGroup().addTo(map), routeLayer = L.layerGroup().addTo(map);
const theme = () => { document.body.classList.toggle('dark', dark); document.body.classList.toggle('light', !dark);
  for (const p in PALETTES) document.body.classList.toggle('p-' + p, p === palette);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', getComputedStyle(document.body).getPropertyValue('--bg').trim());
};
theme();

// Kolor opóźnienia (w minutach): do 5 zielony, 6–15 pomarańczowy, 16–25 czerwony, 26–40 bordowy, więcej czarny.
const late = s => {
  if (s == null) return '';
  const m = Math.round(s / 60);
  return m <= 5 ? 'd0' : m <= 15 ? 'd1' : m <= 25 ? 'd2' : m <= 40 ? 'd3' : 'd4';
};
function delayText(s) {
  if (s == null) return 'brak danych o opóźnieniu';
  const m = Math.round(s / 60);
  return m > 0 ? `${m} min opóźnienia` : m < 0 ? `${-m} min przed czasem` : 'punktualnie';
}
// Gdynia nie publikuje numerów brygad; jej v.service to wewnętrzny numer kursu.
const brigadeNo = v => v.city === 'gdy' ? '' : v.service || '';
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
  const waking = gdy.value?.loading;
  vehicles = next;
  if (sel) sel = vehicles.find(v => v.key === sel.key) || sel;
  draw();
  $('status').textContent = `Pojazdy: ${vehicles.length} · ${hm(Date.now())}` + (failed.length ? ` · brak danych: ${failed.join(', ')}` : '') + (waking ? ' · Gdynia się wczytuje…' : '');
}

function draw() {
  const q = lineQuery(), seen = new Set(), full = labels === 'full' || (labels === 'auto' && map.getZoom() >= 15), view = map.getBounds().pad(0.2);
  for (const v of vehicles) {
    if (!v.lat || !v.lon || !view.contains([v.lat, v.lon])) continue;
    // przy otwartej karcie pojazdu inne pojazdy są schowane
    // w karcie kursu zostaje tylko wóz, który ten kurs wykonuje (jeśli jedzie)
    if (course ? !(v.routeId === course.routeId && v.tripId === course.rows[0].tripId)
      : sel ? v.key !== sel.key : (q && String(v.line).toUpperCase() !== q) || (city !== 'all' && v.city !== city)) continue;
    seen.add(v.key);
    const brigade = brigadeNo(v).split('-')[1];
    const html = `<div class="veh ${v.city} ${late(v.delay)} ${sel?.key === v.key ? 'sel' : ''}">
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

const inTown = s => city === 'all' || s.stopId >= 8000000 || (s.stopId >= 5000000 ? 'gdy' : 'gda') === city;
function drawStops() {
  stopLayer.clearLayers();
  if (course || (!sel && (map.getZoom() < 14 || !showStops))) return;
  const b = map.getBounds(), icon = L.divIcon({ className: '', iconSize: [28, 28], html: `<div class="stop">${icons.timetable}</div>` });
  const list = sel ? ahead.map(id => stopById[id]).filter(Boolean) : stops.filter(inTown);
  for (const s of list) if (b.contains([s.lat, s.lon]))
    L.marker([s.lat, s.lon], { icon }).on('click', () => openStop(s)).addTo(stopLayer);
}
map.on('moveend', () => { drawStops(); draw(); });

const stopName = s => s ? `${s.name} ${s.code}` : 'Przystanek';
// oznaczenie bywa tylko w rozkładzie albo tylko na liście przystanków
const onDemand = r => r.onDemand || stopById[r.stopId]?.onDemand;

function closePanel() { course = null; map.closePopup(); $('panel').classList.remove('big', 'small'); sel = selStop = null; ahead = []; token++; $('panel').hidden = true; routeLayer.clearLayers(); draw(); }
const vehStar = () => {
  $('vfav').hidden = !sel;
  if (!sel) return;
  const on = isFavVeh(sel);
  $('vfav').textContent = on ? '★' : '☆';
  $('vfav').classList.toggle('on', on);
  $('vfav').setAttribute('aria-label', on ? 'Usuń pojazd z ulubionych' : 'Dodaj pojazd do ulubionych');
};
$('vfav').onclick = () => {
  const v = sel;
  if (!v) return;
  favVehs = isFavVeh(v) ? favVehs.filter(x => !(x.city === v.city && x.code === v.code)) : [...favVehs, { city: v.city, code: v.code }];
  save('favVehs', favVehs); vehStar();
};
const syncStar = () => { $('pfav').dataset.label = 'linia'; vehStar(); $('pfav').textContent = favs.includes(String((course || sel)?.line).toUpperCase()) ? '★' : '☆'; };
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
  $('content').innerHTML = `<div class="stick"><div class="top"><div class="title"><span class="badge">${c.type === 'TRAM' ? icons.tram : icons.bus} ${esc(c.line)}</span><span>${esc(last?.name || '')}</span></div><button class="x" data-close="1" aria-label="Zamknij">✕</button></div>
    <div class="top"><button class="ghost" data-back="1">‹ Wróć</button><span class="muted">${esc(c.date)}${c.brigade ? ' · brygada ' + esc(c.brigade) : ''}</span></div></div>
    <div class="course">${rows.map((r, i) => `<button class="row" data-stop="${Number(r.stopId)}" data-time="${clock(mins(r.departureTime))}">
      <i>${i + 1}</i><span>${onDemand(r) ? '✋ ' : ''}${esc(stopName(stopById[r.stopId]))}</span><span class="chip">${clock(mins(r.departureTime))}</span></button>`).join('')}</div>`;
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
  L.polyline(line, { className: 'route', weight: 5 }).addTo(routeLayer);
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
  const row = (r, passed, tag = '', target = false) => {
    const t = mins(r.departureTime), left = t + d - now;
    return `<button class="row ${passed ? 'past' : ''} ${target ? 'target' : ''}" data-stop="${Number(r.stopId)}" data-time="${clock(t + d)}">
      <i></i><span>${tag ? `<small class="tag">${tag}</small>` : ''}${esc(stopName(stopById[r.stopId]))}${onDemand(r) ? ' <small class="muted">✋ na żądanie</small>' : ''}</span>
      <span class="when">${!passed && left < 30 && (left >= 0 || target) ? `<b>${left < 0 ? 'teraz' : (left < 1 ? '&lt;1' : left) + ' min'}</b>` : ''}
      <span>${d && !passed ? `<s>${clock(t)}</s>` : ''}<span class="chip ${late(v.delay)}">${clock(t + d)}</span></span></span></button>`;
  };
  // ikona jedzie po linii: 0 = poprzedni przystanek, 1 = następny
  const stands = at?.atStop && next.length;
  const part = !next.length ? 0 : stands || from < 0 ? 1 : at?.part ?? .5;
  const move = travel(v, from, part, !stands && from >= 0 ? at?.length : 0);
  const bus = `<div class="here"><span data-to="${move.to}" data-ms="${move.ms}" style="top:${iconTop(move.from)}">${icons[kind(v)]}</span>${at ? '' : '<small>szacunek z rozkładu</small>'}</div>`;
  return '<div class="line">' + (from >= 0 ? row(all[from], true, 'Poprzedni') : '') + bus +
    next.map((r, i) => row(r, false, i || stands ? '' : 'Następny', !i)).join('') + '</div>';
}

// Między odczytami GPS ikona posuwa się dalej w tempie pojazdu, nie cofając się.
const motion = {};
const iconTop = p => `${Math.round(p * 114 - 25)}px`;
function travel(v, segment, part, length) {
  const old = motion[v.key], now = Date.now();
  let start = part;
  if (old) start = old.segment === segment ? old.from + (old.to - old.from) * Math.min(1, (now - old.t0) / old.ms) : 0;
  let to = part;
  // na najbliższe 15 s, ale bez „dojechania” przed potwierdzeniem z GPS
  if (length && v.speed > 3) to = Math.max(part, Math.min(.9, part + v.speed / 3.6 * 15 / length));
  to = Math.max(to, start);
  const ms = length ? 15000 : 1500;
  motion[v.key] = { segment, from: start, to, t0: now, ms };
  return { from: start, to, ms };
}

function animateBus() {
  const el = $('content').querySelector('.here span[data-to]');
  if (!el) return;
  el.getBoundingClientRect();  // najpierw pozycja początkowa, potem ruch
  el.style.transition = `top ${Number(el.dataset.ms)}ms linear`;
  el.style.top = iconTop(Number(el.dataset.to));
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
  return { from: best.i, part: best.a / (best.a + best.b || 1), length: best.a + best.b };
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

// Przewijanie listy przystanków przesuwa mapę na ten, który jest na górze listy.
let byHand = false, scrollTimer, scrollDot;
for (const e of ['touchstart', 'wheel']) $('content').addEventListener(e, () => byHand = true, { passive: true });
$('content').addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  if (byHand) scrollTimer = setTimeout(followList, 120);
}, { passive: true });
function followList() {
  const head = $('content').querySelector('.stick');
  if ((!sel && !course) || $('panel').classList.contains('big')) return;
  const top = head ? head.getBoundingClientRect().bottom : $('content').getBoundingClientRect().top;
  const row = [...$('content').querySelectorAll('[data-stop]')].find(r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2 > top; });
  const s = row && stopById[row.dataset.stop];
  if (!s) return;
  const zoom = Math.max(map.getZoom(), 15), size = map.getSize();
  // środek widocznej części mapy, nad panelem
  const free = Math.max(80, $('panel').getBoundingClientRect().top - $('map').getBoundingClientRect().top);
  map.setView(map.unproject(map.project([s.lat, s.lon], zoom).add([0, (size.y - free) / 2]), zoom), zoom, { animate: true });
  scrollDot?.remove();
  scrollDot = L.circleMarker([s.lat, s.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#a3003f', fillOpacity: 1, interactive: false }).addTo(routeLayer);
}

const openRuns = new Set(), lengths = {};
let brigade = [];
const duration = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
const nz = r => onDemand(r) ? ' <small class="muted">✋ na żądanie</small>' : '';
const runKey = run => `${run[0].tripId}|${run[0].departureTime}`;

// Gdynia nie podaje brygad, więc dalsze kursy szacujemy: z pętli wóz, który czeka
// najdłużej, bierze następny odjazd tej linii (przerwa od 1 do 45 minut).
function chainRuns(runs, service) {
  const place = r => (stopById[r.stopId]?.name || String(r.stopId)).replace(/\s+\d{2}$/, '');
  const all = runs.map(served).filter(r => r.length > 1).sort((x, y) => mins(x[0].departureTime) - mins(y[0].departureTime));
  const next = new Map(), prev = new Map(), waiting = {};
  const ends = [...all].sort((x, y) => mins(x.at(-1).arrivalTime) - mins(y.at(-1).arrivalTime));
  let e = 0;
  for (const run of all) {
    const start = mins(run[0].departureTime);
    for (; e < ends.length && mins(ends[e].at(-1).arrivalTime) <= start - 1; e++) (waiting[place(ends[e].at(-1))] ||= []).push(ends[e]);
    const queue = waiting[place(run[0])] || [];
    while (queue.length && start - mins(queue[0].at(-1).arrivalTime) > 45) queue.shift();
    const before = queue.shift();
    if (before) { next.set(before, run); prev.set(run, before); }
  }
  let run = all.find(r => r[0].busServiceName === service);
  if (!run) return [];
  while (prev.has(run)) run = prev.get(run);
  const chain = [run];
  while (next.has(run)) chain.push(run = next.get(run));
  return chain;
}

function brigadeHtml(v, runs) {
  const guess = v.city === 'gdy';
  brigade = guess ? chainRuns(runs, v.service) : runs.filter(r => r[0].busServiceName === v.service).map(served).filter(r => r.length > 1)
    .sort((x, y) => mins(x[0].departureTime) - mins(y[0].departureTime));
  if (!brigade.length) return '<p>Brak rozkładu brygady.</p>';
  const note = guess ? '<p class="muted"><b>Przewidywane kursy (szacunek).</b> Gdynia nie podaje brygad, więc łączymy kursy z rozkładu. Wóz może zmienić linię lub zjechać do zajezdni.</p>' : '';
  let now = mins('1899-12-30T' + hm(Date.now()));
  if (mins(brigade[0][0].departureTime) - now > 720) now += 1440;
  let next = brigade.findIndex(r => mins(r.at(-1).arrivalTime) >= now);
  if (next < 0) next = brigade.length - 1;
  const point = (time, r, extra = '') => `<div class="end"><time>${clock(time)}</time><i></i><div><b>${esc(stopName(stopById[r.stopId]))}</b>${nz(r)}${extra}</div></div>`;
  return note + '<button class="primary" data-jump="1">Przenieś do najbliższego kursu ↓</button>' + brigade.map((run, i) => {
    const start = mins(run[0].departureTime), end = mins(run.at(-1).arrivalTime), key = runKey(run), open = openRuns.has(key);
    const rest = i ? start - mins(brigade[i - 1].at(-1).arrivalTime) : 0;
    const km = lengths[`${v.routeId}|${run[0].tripId}`];
    const stopsList = open ? `<ul>${run.slice(1, -1).map(r => `<li><span>${clock(mins(r.departureTime))}</span> ${esc(stopName(stopById[r.stopId]))}${nz(r)}</li>`).join('')}</ul>` : '';
    return (rest > 0 ? `<div class="pause"><time>${duration(rest)}</time><span>Przerwa</span></div>` : '') +
      `<div class="trip ${end < now ? 'past' : ''} ${i === next ? 'next' : ''}">` +
      point(start, run[0], `<small>Czas przejazdu: ${duration(end - start)}<br>Dystans: <span data-km="${Number(run[0].tripId)}">${km ? km.toFixed(2) + ' km' : '…'}</span></small>
        <button class="ghost" data-course="${i}">🗺 Kurs na mapie</button> <button class="ghost" data-more="${i}">${open ? 'Zwiń ▴' : 'Rozwiń ▾'}</button>${stopsList}`) +
      point(end, run.at(-1)) + '</div>';
  }).join('');
}

// Długości tras liczone z ich przebiegu; dopisywane, gdy dane dotrą.
async function fillLengths(v) {
  const date = await serviceDate(v);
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
  // w bazie ZTM pole nazywa się z literówką: "carrirer"
  const name = f?.carrirer || f?.carrier || (v.city === 'gdy' && /^\d{4}$/.test(v.code) ? GDY_CARRIERS[v.code[0]] : null);
  const [organizer, site] = v.city === 'gda' ? ['ZTM w Gdańsku', 'ztm.gda.pl'] : ['ZKM w Gdyni', 'zkmgdynia.pl'];
  return `<div class="carrier"><span class="muted">Przewoźnik</span><b>${esc(name || 'brak danych')}</b>
    ${CARRIER_NAMES[name] ? `<span>${CARRIER_NAMES[name]}</span>` : ''}
    <span class="muted">Organizator: ${organizer} · <a href="https://${site}" target="_blank" rel="noopener">${site}</a></span></div>`;
}

function vehicleHtml(v) {
  const f = carOf(v.city, v.code);
  const fixButton = canFix() ? `<button class="ghost" data-fixcar="${esc(v.city + ':' + v.code)}">✎ Popraw dane pojazdu</button>` : '';
  const hero = (title, sub) => `<div class="vhero"><span class="vnum">${esc(v.code)}</span><span><b>${esc(title)}</b><small>${esc(sub)}</small></span></div>`;
  if (!f) return hero(v.city === 'gdy' ? 'Pojazd ZKM Gdynia' : 'Pojazd ZTM Gdańsk', 'Brak danych o modelu') + carrierHtml(v) + fixButton;
  const stats = [['Siedzące', f.seats], ['Stojące', f.standingPlaces], ['Długość', f.length && f.length + ' m']].filter(([, x]) => x);
  const kit = [['airConditioning', '❄', 'Klimatyzacja'], ['wheelchairsRamp', '♿', 'Rampa'], ['usb', '🔌', 'USB'], ['ticketMachine', '💳', 'Biletomat'], ['bikeHolders', '🚲', 'Rowery']];
  return hero(`${f.brand || ''} ${f.model || ''}`.trim() || 'Pojazd', f.productionYear ? `rok produkcji ${f.productionYear}` : '') +
    (/^https:/.test(f.photo) ? `<img class="vphoto" src="${esc(f.photo)}" alt="Zdjęcie pojazdu">` : '') +
    `<div class="vstats">${stats.map(([n, x]) => `<div><b>${esc(x)}</b><small>${n}</small></div>`).join('')}</div>` +
    `<div class="vkit">${kit.map(([k, icon, n]) => `<span class="${f[k] ? 'yes' : 'no'}">${icon} ${n}</span>`).join('')}</div>` + carrierHtml(v, f) + fixButton;
}

const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
// Nocne brygady ZTM: kursy po północy bywają opisane jak poranne, a ich dalszy ciąg jest w rozkładzie
// następnego dnia. Składamy więc jedną noc: wieczór z wybranego dnia i ranek z następnego.
async function brigadeTimes(routeId, date) {
  const get = async day => (await api(`gda-stoptimes?routeId=${routeId}&date=${day}`)).stopTimes || [];
  const rows = await get(date);
  if (routeId >= 5000000) return rows;
  const runs = splitRuns(rows), start = run => mins(run[0].departureTime), nightOnly = list => list.every(r => start(r) < 420 || start(r) >= 1260);
  const named = (list, name) => list.filter(r => r[0].busServiceName === name);
  const names = [...new Set(runs.map(r => r[0].busServiceName))]
    .filter(n => nightOnly(named(runs, n)) && named(runs, n).some(r => start(r) >= 1260));
  if (!names.length) return rows;
  const next = splitRuns(await get(addDays(date, 1))), pureNight = nightOnly(runs);
  const late = time => time && time.slice(8, 10) === '30' ? time.slice(0, 8) + '31' + time.slice(10) : time;
  const out = runs.filter(r => !names.includes(r[0].busServiceName) && !(pureNight && start(r) < 720));
  for (const n of names) {
    let early = named(next, n).filter(r => start(r) < 720);
    if (!early.length) early = named(runs, n).filter(r => start(r) < 720);
    out.push(...named(runs, n).filter(r => start(r) >= 720),
      ...early.map(run => run.map(r => ({ ...r, departureTime: late(r.departureTime), arrivalTime: late(r.arrivalTime) }))));
  }
  return out.flat();
}

// Rozkład ZTM jest układany na „dobę przewozową”: kurs po północy bywa wpisany w dzień poprzedni.
// Dzień bierzemy z godziny rozpoczęcia kursu pojazdu, a nie z dzisiejszej daty.
const serviceDates = new Map();
function serviceDate(v) {
  if (v.date) return Promise.resolve(v.date);
  if (!v.start) return Promise.resolve(today());
  const [day, time] = new Date(v.start).toLocaleString('sv-SE', { timeZone: 'Europe/Warsaw' }).split(' ');
  const start = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  if (start >= 7 * 60) return Promise.resolve(day);
  const key = [v.routeId, v.tripId, v.service, v.start].join('|');
  if (!serviceDates.has(key)) {
    const before = new Date(Date.parse(day + 'T12:00:00Z') - 86400e3).toISOString().slice(0, 10);
    serviceDates.set(key, brigadeTimes(v.routeId, before).then(rows =>
      splitRuns(rows).some(run => run[0].tripId === v.tripId && run[0].busServiceName === v.service &&
        [run[0], served(run)[0]].some(r => r && Math.abs(mins(r.departureTime) - 1440 - start) <= 2)) ? before : day)
      .catch(e => { console.error(e); serviceDates.delete(key); return day; }));
  }
  return serviceDates.get(key);
}

async function renderVehicle(first) {
  const v = sel, mine = ++token;
  const age = Math.max(0, Math.round((Date.now() - new Date(v.time)) / 1000));
  const head = `<div class="stick"><div class="top"><div class="title"><span class="badge">${icons[kind(v)]} ${esc(v.line)}</span><span>${esc(v.headsign || '')}</span></div>
    <span class="muted">◉ ${age}s temu</span>
    <button class="x" data-close="1" aria-label="Zamknij">✕</button></div>
    <div class="top"><span class="chip ${late(v.delay)}">↻ ${delayText(v.delay)}</span>
    <span class="muted">nr ${esc(v.code)}${brigadeNo(v) ? '/' + esc(brigadeNo(v)) : ''}${v.speed != null ? ', ' + esc(v.speed) + ' km/h' : ''}</span></div>
    <div class="tabs">${[['route', 'Trasa'], ['veh', 'Pojazd'], ['brig', 'Brygada']].map(([k, n]) => `<button class="${vtab === k ? 'on' : ''}" data-vtab="${k}">${n}</button>`).join('')}</div></div>`;
  const put = body => { if (mine !== token) return; const y = $('content').scrollTop; byHand = false; $('content').innerHTML = head + body; $('content').scrollTop = y; animateBus(); };
  if (vtab === 'veh') put(vehicleHtml(v));
  if (!v.routeId || !v.tripId) { if (vtab !== 'veh') put('<p>Ten pojazd nie ma teraz przypisanego kursu.</p>'); return; }
  if (first) drawShape(v, mine);
  if (vtab === 'veh') return;
  if (first) put('<p>Ładowanie…</p>');
  try {
    const rows = await brigadeTimes(v.routeId, await serviceDate(v));
    if (!stops.length) return put('<p>Ładowanie nazw przystanków…</p>');
    const runs = splitRuns(rows);
    put(vtab === 'route' ? routeHtml(v, runs) : brigadeHtml(v, runs));
    if (vtab === 'brig' && mine === token) fillLengths(v);
  } catch (e) { console.error(e); put('<p>Nie udało się pobrać rozkładu.</p>'); }
}

async function drawShape(v, mine) {
  try {
    const d = await api(`gda-shape?routeId=${v.routeId}&tripId=${v.tripId}&date=${await serviceDate(v)}`);
    if (sel?.key !== v.key) return;
    routeLayer.clearLayers();
    const points = d.coordinates.map(([a, b]) => a > 40 ? [a, b] : [b, a]);
    L.polyline(points, { className: 'route', weight: 5 }).addTo(routeLayer);
    map.panTo([v.lat, v.lon], { animate: false });
    map.panBy([0, map.getSize().y * 0.27], { animate: false });
  } catch (e) { console.error(e); }
}

$('content').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const { vtab: t, stop, time, more, jump, back } = b.dataset;
  if (t) { vtab = t; renderVehicle(false); }
  if (b.dataset.close) { closePanel(); drawStops(); return; }
  if (back && course) { const go = course.back; closePanel(); drawStops(); go?.(); }
  const nextTrip = jump && $('content').querySelector('.trip.next');
  // przewijamy tuż pod nieruchomy nagłówek
  if (nextTrip) $('content').scrollBy({ top: nextTrip.getBoundingClientRect().top - $('content').querySelector('.stick').getBoundingClientRect().bottom, behavior: 'smooth' });
  if (more !== undefined && sel) { const k = runKey(brigade[more]); openRuns.has(k) ? openRuns.delete(k) : openRuns.add(k); renderVehicle(false); }
  if (b.dataset.course !== undefined && sel) {
    const v = sel;
    const run = brigade[b.dataset.course];
    serviceDate(v).then(date => openCourse({ run, line: v.line, type: kind(v) === 'tram' ? 'TRAM' : 'BUS', routeId: v.routeId,
      date, brigade: brigadeNo(v), back: () => openVehicle(vehicles.find(x => x.key === v.key) || v, 'brig') }));
  }
  if (stop && stopById[stop]) focusStop(stopById[stop], time);
};

// ---------- zakładki ----------
const stopRow = s => `<button class="row" data-stop="${Number(s.stopId)}"><span>${esc(stopName(s))}</span><span>›</span></button>`;
const plain = html => new DOMParser().parseFromString(String(html ?? ''), 'text/html').body.textContent.trim();
let tab = 'map';

let vehicleQuery = '';

const tileIcons = {
  map: '<path d="M12 2a7 7 0 017 7c0 5-7 13-7 13S5 14 5 9a7 7 0 017-7zm0 4.5a2.500 2.500 0 100 5 2.500 2.500 0 000-5z"/>',
  star: '<path d="M12 2l3 6.500 7 .8-5.200 4.8L18.200 21 12 17.500 5.800 21l1.400-6.900L2 9.300l7-.8z"/>',
  alert: '<path d="M12 2a10 10 0 110 20 10 10 0 010-20zm-1.300 5v7h2.600V7zm0 8.500V18h2.600v-2.500z"/>',
  table: '<path d="M7 2h2v2h6V2h2v2h3v18H4V4h3zm-1 7v11h12V9zm2 2h8v2H8zm0 4h5v2H8z"/>',
  search: '<path d="M10 2a8 8 0 016.300 12.900l5.400 5.400-1.400 1.4-5.4-5.400A8 8 0 1110 2zm0 2.500a5.500 5.500 0 100 11 5.500 5.500 0 000-11z"/>',
  clock: '<path d="M12 2a10 10 0 110 20 10 10 0 010-20zm0 2.500a7.500 7.500 0 100 15 7.500 7.500 0 000-15zM11 7h2.200v5l3.800 2.200-1.100 1.900L11 13.300z"/>',
  bus: '<path d="M5 3h14a1 1 0 011 1v15h-2v2h-3v-2H9v2H6v-2H4V4a1 1 0 011-1zm1 3v6h12V6zm1 8.500v2.500h3v-2.500zm7 0v2.500h3v-2.500z"/>',
  chart: '<path d="M4 10h4v11H4zm6-7h4v18h-4zm6 11h4v7h-4z"/>',
  city: '<path d="M3 21V9h6V3h9v8h3v10zm2-2h2v-2H5zm0-4h2v-2H5zm6 4h2v-2h-2zm0-4h2v-2h-2zm0-4h2V9h-2zm0-4h2V5h-2zm5 12h2v-2h-2zm0-4h2v-2h-2z"/>',
  home: '<path d="M12 3l10 9h-3v9h-5v-6h-4v6H5v-9H2z"/>',
  label: '<path d="M3 5h13l6 7-6 7H3zm4 5v4h7v-4z"/>',
  time: '<path d="M6 2h12v4l-4 6 4 6v4H6v-4l4-6-4-6z"/>',
  theme: '<path d="M12 3a9 9 0 109 9 7 7 0 01-9-9z"/>',
  stop: '<path d="M6 2h12v12h-5v8h-2v-8H6zm3 3v2h6V5zm0 4v2h6V9z"/>',
};
const cityName = () => ({ all: 'Gdańsk i Gdynia', gda: 'Gdańsk', gdy: 'Gdynia' })[city];
// Blokada wygaszania ekranu; system zdejmuje ją po wyjściu z aplikacji, więc bierzemy ją od nowa.
async function keepAwake() {
  if (!('wakeLock' in navigator) || wakePending) return;
  wakePending = true;
  try {
    if (awake && !document.hidden && (!wakeLock || wakeLock.released)) wakeLock = await navigator.wakeLock.request('screen');
    if (!awake && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { console.error(e); }
  wakePending = false;
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('click', keepAwake);
keepAwake();

// Automaty biletowe ZTM na mapie, widoczne po przybliżeniu.
const ticketLayer = L.layerGroup().addTo(map);
let tickets = null;
async function drawTickets() {
  if (showTickets && !tickets) {
    try { tickets = await api('gda-tickets'); }
    catch (e) { console.error(e); $('status').textContent = 'Nie udało się pobrać automatów biletowych'; return; }
  }
  ticketLayer.clearLayers();
  if (!showTickets || map.getZoom() < 13) return;
  const area = map.getBounds().pad(.2);
  for (const t of tickets.filter(t => area.contains([t.lat, t.lon])))
    L.marker([t.lat, t.lon], { icon: L.divIcon({ className: '', html: `<div class="ticket ${t.damaged ? 'off' : ''}">🎫</div>`, iconSize: [26, 26] }) })
      .bindPopup(`<b>Automat biletowy</b><br>${esc(t.address)}${t.description ? '<br>' + esc(t.description) : ''}${t.payment ? '<br>Płatność: ' + esc(t.payment) : ''}${t.damaged ? '<br><b>Zgłoszona awaria</b>' : ''}`)
      .addTo(ticketLayer);
}
map.on('moveend', drawTickets);
drawTickets();

function menuHtml() {
  const tile = (icon, name, attr, value) => `<button class="tile" ${attr}>${svg(tileIcons[icon])}<span>${name}</span>${value ? `<small>${value}</small>` : ''}</button>`;
  return `<h2 class="big">Menu</h2><p class="muted">Trójmiasto – autobusy, tramwaje, trolejbusy i SKM</p>
    <div class="tiles">${[['map', 'Mapa', 'map'], ['star', 'Ulubione', 'favs'], ['alert', 'Komunikaty', 'msgs'], ['table', 'Rozkład jazdy', 'times'],
      ['search', 'Połączenia', 'plan'], ['search', 'Szukaj pojazdu', 'find'], ['clock', 'Opóźnienia', 'delays'], ['bus', 'Rozkład brygad', 'brigades'], ['table', 'Pojazdy na linii', 'online'], ['star', account ? 'Konto' : 'Zaloguj się', 'account'],
      ...account?.role === 'admin' ? [['bus', 'Panel administratora', 'admin']] : account?.role === 'mod' ? [['bus', 'Panel moderatora', 'mod']] : [], ['chart', 'Statystyki', 'stats']]
      .map(([i, n, go]) => tile(i, n, `data-go="${go}"`)).join('')}</div>
    <h2 class="big">Ustawienia</h2><div class="tiles">
      ${tile('city', 'Miasto', 'data-set="city"', cityName())}
      ${tile('home', 'Start mapy', 'data-set="start"', startAt?.me ? 'moje położenie' : startAt ? 'zapisany widok' : 'całe Trójmiasto')}
      ${tile('label', 'Znaczniki pojazdów', 'data-set="labels"', { auto: 'automatyczne', line: 'sama linia', full: 'pełne' }[labels])}
      ${tile('time', 'Odjazdy', 'data-set="dep"', depMode === 'min' ? 'za ile minut' : 'godzina')}
      ${tile('theme', 'Kolory', 'data-set="palette"', PALETTES[palette])}
      ${tile('theme', 'Motyw', 'data-set="theme"', dark ? 'ciemny' : 'jasny')}
      ${tile('stop', 'Przystanki na mapie', 'data-set="stops"', showStops ? 'widoczne' : 'ukryte')}
      ${tile('label', 'Automaty biletowe', 'data-set="tickets"', showTickets ? 'widoczne' : 'ukryte')}
      ${tile('time', 'Nie wygaszaj ekranu', 'data-set="awake"', !('wakeLock' in navigator) ? 'niedostępne' : awake ? 'włączone' : 'wyłączone')}
    </div>
    <p class="muted">Dane: ZTM w Gdańsku, otwarte dane Gdyni i PKP SKM w Trójmieście (CC BY). Mapa: OpenStreetMap.</p>
    <p class="muted">Wersja aplikacji: 72</p>`;
}

function changeSetting(k) {
  if (k === 'city') { city = { all: 'gda', gda: 'gdy', gdy: 'all' }[city]; save('city', city); }
  if (k === 'labels') { labels = { auto: 'line', line: 'full', full: 'auto' }[labels]; save('labels', labels); }
  if (k === 'dep') { depMode = depMode === 'min' ? 'clock' : 'min'; save('depMode', depMode); }
  if (k === 'palette') { const all = Object.keys(PALETTES); palette = all[(all.indexOf(palette) + 1) % all.length]; save('palette', palette); theme(); }
  if (k === 'awake') { awake = !awake; save('awake', awake); keepAwake(); }
  if (k === 'tickets') { showTickets = !showTickets; save('showTickets', showTickets); drawTickets(); }
  if (k === 'theme') { dark = !dark; save('dark', dark); theme(); }
  if (k === 'stops') { showStops = !showStops; save('showStops', showStops); drawStops(); }
  // całe Trójmiasto → bieżący widok mapy → moje położenie
  if (k === 'start') {
    const c = map.getCenter();
    startAt = !startAt ? { center: [c.lat, c.lng], zoom: map.getZoom() } : startAt.me ? null : { me: true };
    save('startAt', startAt);
  }
  draw();
}

const back = title => `<button class="ghost" data-go="menu">‹ Menu</button><h2 class="big">${title}</h2>`;
const vehicleCard = (v, right, extra = '') => `<button class="card" data-veh="${esc(v.key)}" ${extra}>
  <span class="badge">${icons[kind(v)]} ${esc(v.line)}</span>
  <span class="grow">${esc(v.headsign || 'brak kierunku')}<br><span class="muted">nr ${esc(v.code)}${brigadeNo(v) ? ' · brygada ' + esc(brigadeNo(v)) : ''}</span></span>${right}</button>`;
const inCity = v => city === 'all' || v.city === city;
const byLine = (x, y) => String(x.line).localeCompare(String(y.line), 'pl', { numeric: true });
const timed = () => vehicles.filter(v => inCity(v) && v.delay != null);

function delaysHtml() {
  const list = timed().filter(v => Math.abs(v.delay) >= 90).sort((x, y) => y.delay - x.delay);
  const card = v => vehicleCard(v, `<span class="chip ${late(v.delay)}">${v.delay > 0 ? '+' : ''}${Math.round(v.delay / 60)} min</span>`);
  return back('Opóźnienia') + '<p class="muted">Pojazdy spóźnione lub przed czasem o co najmniej 2 minuty. Na żywo tylko dla Gdańska.</p>' +
    (list.map(card).join('') || '<p>Teraz nie ma takich pojazdów.</p>');
}

function statsHtml() {
  const list = vehicles.filter(inCity), known = timed();
  const share = n => known.length ? Math.round(n / known.length * 100) + '%' : '–';
  const box = (value, name) => `<div><b>${value}</b><span class="muted">${name}</span></div>`;
  const lines = new Map();
  for (const v of known) { if (!lines.has(v.line)) lines.set(v.line, []); lines.get(v.line).push(v.delay); }
  const rank = [...lines].map(([line, d]) => ({ line, n: d.length, avg: d.reduce((s, x) => s + x, 0) / d.length }))
    .sort((x, y) => y.avg - x.avg).slice(0, 10).filter(r => r.avg >= 30);
  return back('Statystyki') + `<p class="muted">Stan na ${hm(Date.now())}</p><div class="stats">
    ${box(list.length, 'pojazdów na trasie')}${box(list.filter(v => v.city === 'gda').length, 'w Gdańsku')}${box(list.filter(v => v.city === 'gdy').length, 'w Gdyni')}
    ${box(share(known.filter(v => Math.abs(v.delay) < 90).length), 'punktualnie')}${box(share(known.filter(v => v.delay >= 90).length), 'spóźnionych')}${box(share(known.filter(v => v.delay <= -90).length), 'przed czasem')}</div>
    <h3>Najbardziej spóźnione linie (Gdańsk)</h3>${rank.map((r, i) => `<div class="row"><span>${i + 1}. <b class="badge">${esc(r.line)}</b><span class="muted">pojazdów: ${r.n}</span></span><span class="chip ${late(r.avg)}">śr. +${(r.avg / 60).toFixed(1).replace('.', ',')} min</span></div>`).join('') || '<p>Żadna linia nie ma teraz wyraźnych opóźnień.</p>'}`;
}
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
      plainText(`${brigadeNo(v)}|${v.headsign || ''}|${model(fleetOf(v))}`).includes(q))
    .sort((x, y) => rank(x) - rank(y) || String(x.line).localeCompare(String(y.line), 'pl', { numeric: true }));
  const running = new Set(vehicles.filter(v => v.city === 'gda').map(v => v.code));
  const idle = q.length < 3 ? [] : Object.entries(fleet).filter(([code, f]) => !running.has(code) && (code.includes(q) || plainText(model(f)).includes(q)));
  box.innerHTML = found.slice(0, 80).map(v => `<button class="card" data-veh="${esc(v.key)}">
      <span class="badge">${icons[kind(v)]} ${esc(v.line)}</span>
      <span class="grow">${esc(v.headsign || 'brak kierunku')}<br><span class="muted">nr ${esc(v.code)}${brigadeNo(v) ? ' · brygada ' + esc(brigadeNo(v)) : ''}${fleetOf(v) ? '<br>' + esc(model(fleetOf(v))) : ''}</span></span>
      <span class="muted">${v.city === 'gda' ? 'Gdańsk' : 'Gdynia'}</span></button>`).join('') +
    (idle.length ? `<h3>Poza trasą (Gdańsk)</h3>${idle.slice(0, 20).map(([code, f]) => `<div class="row"><span>nr ${esc(code)}<br><span class="muted">${esc(model(f))}</span></span><span class="muted">nie jedzie teraz</span></div>`).join('')}` : '') ||
    '<p>Nic nie znaleziono.</p>';
}

function showVehicle(key, view) {
  const v = vehicles.find(x => x.key === key);
  if (!v) return;
  if (city !== 'all' && v.city !== city) { city = 'all'; save('city', city); }
  if (lineQuery() && lineQuery() !== String(v.line).toUpperCase()) { $('line').value = ''; $('search').hidden = true; }
  showTab('map');
  map.setView([v.lat, v.lon], 16, { animate: false });
  openVehicle(v, view);
}
$('find').onclick = () => { closePanel(); drawStops(); showTab('find'); $('vq').focus(); };
$('page').addEventListener('input', e => { if (e.target.id === 'vq') { vehicleQuery = e.target.value; vehicleResults(); } });

const pages = {
  find: () => `<h2>Szukaj pojazdu</h2><input id="vq" type="search" placeholder="np. 2001, N4, Pesa" value="${esc(vehicleQuery)}"><div id="vr"></div>`,
  favs: () => favsHtml(),
  times: () => timesPage(),
  msgs: () => '<h2>Komunikaty</h2><div id="msgs">Ładowanie…</div>',
  menu: () => menuHtml(),
  delays: () => delaysHtml(),
  stats: () => statsHtml(),
};

async function showTab(t) {
  tab = t;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $('page').hidden = t === 'map';
  if (t === 'map') return map.invalidateSize();
  $('page').innerHTML = pages[t]();
  if (t === 'times') return renderTimes();
  if (t === 'find') return vehicleResults();
  if (t === 'favs') return groupResults();
  if (t !== 'msgs') return;
  // komunikaty ze strony ZTM i napisy z tablic na przystankach
  const [news, boards, changed] = await Promise.allSettled([api('gda-messages'), api('gda-boards'), api('gda-changes')]);
  if (tab !== 'msgs') return;
  const own = news.status !== 'fulfilled' ? '<p>Nie udało się pobrać komunikatów.</p>'
    : news.value.results.map(m => `<article>${m.title ? `<b>${esc(plain(m.title))}</b>\n` : ''}${m.lineNumbers.length ? 'Linie: ' + esc(m.lineNumbers.join(', ')) + '\n' : ''}${esc(plain(m.content))}</article>`).join('')
      || '<p class="muted">ZTM nie ma teraz żadnych komunikatów o utrudnieniach.</p>';
  const routes = changed.status !== 'fulfilled' ? '<p>Nie udało się pobrać zmian na trasach.</p>' : changed.value.results.map(m => {
    const body = plain(m.content).trim(), lead = plain(m.summary).trim();
    return `<article><b>${esc(plain(m.title))}</b>${m.lineNumbers.length ? '\nLinie: ' + esc(m.lineNumbers.join(', ')) : ''}${lead ? '\n' + esc(lead) : ''}${body && body !== lead ? `<details><summary>Czytaj więcej</summary>${esc(body)}</details>` : ''}${m.url ? `\n<a href="${esc(m.url)}" target="_blank" rel="noopener">Strona ZTM ›</a>` : ''}</article>`;
  }).join('') || '<p class="muted">Brak zmian na trasach.</p>';
  const texts = new Map();
  if (boards.status === 'fulfilled') for (const [id, list] of Object.entries(boards.value))
    for (const text of list) {
      if (!texts.has(text)) texts.set(text, new Set());
      if (stopById[id]) texts.get(text).add(stopById[id].name.replace(/\s+\d\d$/, ''));
    }
  const shown = [...texts].map(([text, names]) => {
    const list = [...names].sort((a, b) => a.localeCompare(b, 'pl'));
    return `<article>${esc(plain(text))}${list.length ? `\n<span class="muted">${esc(list.slice(0, 5).join(', '))}${list.length > 5 ? ` i ${list.length - 5} innych` : ''}</span>` : ''}</article>`;
  }).join('');
  $('msgs').innerHTML = '<h3>Utrudnienia w Gdańsku</h3>' + own + (shown ? '<h3>Na tablicach przystankowych</h3>' + shown : '') +
    '<h3>Zmiany na trasach w Gdańsku</h3>' + routes;
}
document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };
$('page').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (tab === 'times') return timesClick(d);
  if (tab === 'plan' && d.p) return planClick(d);
  if (tab === 'brigades' && d.b) return brigClick(d);
  if (d.f) return favClick(d);
  if (d.veh) return showVehicle(d.veh, d.brig ? 'brig' : undefined);
  if (d.go) { showTab(d.go); $('page').scrollTop = 0; return; }
  if (d.set) { changeSetting(d.set); return showTab('menu'); }
  if (d.stop && stopById[d.stop]) { const s = stopById[d.stop]; showTab('map'); map.setView([s.lat, s.lon], 16); openStop(s); }
  if (d.line) { closePanel(); showTab('map'); $('search').hidden = false; $('line').value = d.line; map.setZoom(11); draw(); }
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

// Ten sam słupek bywa na liście ZTM i Gdyni: zostaje gdyński, drugi jest ukryty i na niego wskazuje.
function dedupeStops(byId) {
  const key = s => `${s.name} ${s.code}`.toLowerCase().replace(/\s+/g, ' ').trim(), gdy = new Map();
  for (const s of Object.values(byId)) if (!s.hidden && s.stopId >= 5000000 && s.stopId < 8000000) {
    if (!gdy.has(key(s))) gdy.set(key(s), []);
    gdy.get(key(s)).push(s);
  }
  for (const s of Object.values(byId)) {
    if (s.hidden || s.stopId >= 5000000) continue;
    const twin = gdy.get(key(s))?.find(g => Math.abs(g.lat - s.lat) < 0.002 && Math.abs(g.lon - s.lon) < 0.003);
    if (twin) byId[s.stopId] = { ...s, hidden: true, same: twin.stopId };
  }
  return byId;
}

function setStops(list) {
  stopById = dedupeStops(Object.fromEntries(list.map(x => [x.stopId, x])));
  list = Object.values(stopById);
  stops = list.filter(x => !x.hidden && x.lat && x.lon);
  drawStops();
  if (tab === 'favs') renderFavs();
  if (sel && vtab !== 'veh') renderVehicle(false);
}

async function loadStops() {
  // zapamiętana lista daje nazwy od razu, zanim serwer odpowie
  if (!stops.length) { const saved = load('stops', null); if (saved?.length) setStops(saved); }
  try {
    const d = await api('gda-stops');
    // niepełna odpowiedź (bez Gdyni) nie może zastąpić pełnej
    // niepełna lista ma gdyńskie kopie ZTM jako widoczne: nie mogą nadpisać już ukrytych
    setStops(d.partial ? Object.values({ ...stopById, ...Object.fromEntries(d.stops.filter(x => !stopById[x.stopId]?.hidden).map(x => [x.stopId, x])) }) : d.stops);
    if (d.partial) setTimeout(loadStops, 15000);
    else save('stops', d.stops);
  } catch (e) {
    console.error(e);
    $('status').textContent = 'Nie udało się pobrać przystanków, ponawiam…';
    setTimeout(loadStops, 10000);
  }
}

async function init() {
  loadStops();
  api('gda-fleet').then(d => { fleet = Object.fromEntries(d.results.map(v => [String(v.vehicleCode), v])); draw(); }).catch(console.error);
  let timer, busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    if (!document.hidden) try {
      await loadVehicles().catch(console.error);
      if (sel && vtab !== 'veh') renderVehicle(false);
      if (selStop) renderStop();
      if (tab === 'find') vehicleResults();
      if (tab === 'favs' && !draft) renderFavs();
      if (['delays', 'stats'].includes(tab)) $('page').innerHTML = pages[tab]();
      // tylko lista pod polem, żeby nie przerywać pisania
      if (tab === 'brigades' && !brigQuery.trim()) showBrig();
      if (tab === 'online') showOnline();
    } catch (e) { console.error(e); }
    busy = false;
    timer = setTimeout(tick, 15000);
  };
  tick();
  // po powrocie do aplikacji świeże dane od razu, bez czekania na zegar
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  addEventListener('pageshow', e => { if (e.persisted) tick(); });
  addEventListener('online', tick);
}
// nowa wersja włącza się sama: po jej pobraniu odświeżamy aplikację raz
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(console.error); });
  }).catch(console.error);
}
