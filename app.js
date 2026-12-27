const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const api = async name => { const r = await fetch('api/' + name); if (!r.ok) throw new Error(r.status); return r.json(); };

let favs = [];
try { favs = JSON.parse(localStorage.getItem('favs')) || []; } catch {}
let vehicles = [], fleet = {}, gdyRoutes = {}, open = null;
const markers = new Map();

const map = L.map('map').setView([54.42, 18.57], 11);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
const stopLayer = L.layerGroup().addTo(map);
let stops = [];

function delayText(s) {
  if (s == null) return '';
  const m = Math.round(s / 60);
  if (m > 0) return `<span class="late">opóźnienie ${m} min</span>`;
  if (m < 0) return `<span class="late">przed czasem ${-m} min</span>`;
  return '<span class="ok">punktualnie</span>';
}

function show(html) { $('content').innerHTML = html; $('panel').hidden = false; }
$('close').onclick = () => { $('panel').hidden = true; open = null; };

async function loadVehicles() {
  const [gda, gdy] = await Promise.allSettled([api('gda-vehicles'), api('gdy-vehicles')]);
  const next = [], failed = [];
  if (gda.status === 'fulfilled') for (const v of gda.value.vehicles || [])
    next.push({ key: 'gda' + v.vehicleId, city: 'gda', line: v.routeShortName, code: String(v.vehicleCode),
      lat: v.lat, lon: v.lon, delay: v.delay, headsign: v.headsign, speed: v.speed, time: v.generated });
  else failed.push('Gdańsk');
  if (gdy.status === 'fulfilled') for (const e of gdy.value.entity || []) {
    const v = e.vehicle;
    if (e.is_deleted || !v?.position) continue;
    const route = v.trip?.route_id;
    next.push({ key: 'gdy' + v.vehicle?.id, city: 'gdy', line: gdyRoutes[route] || '?', code: v.vehicle?.label,
      lat: v.position.latitude, lon: v.position.longitude, time: v.timestamp * 1000 });
  } else failed.push('Gdynia');
  vehicles = next;
  draw();
  $('status').textContent = `Pojazdy: ${vehicles.length} · ${new Date().toLocaleTimeString('pl-PL')}` +
    (failed.length ? ` · brak danych: ${failed.join(', ')}` : '');
}

function draw() {
  const q = $('line').value.trim().toUpperCase();
  const seen = new Set();
  for (const v of vehicles) {
    if (!v.lat || !v.lon || (q && String(v.line).toUpperCase() !== q)) continue;
    seen.add(v.key);
    const icon = L.divIcon({ className: '', iconSize: [34, 24],
      html: `<div class="veh ${v.city}" style="width:34px;height:24px">${esc(v.line)}</div>` });
    let m = markers.get(v.key);
    if (!m) { m = L.marker([v.lat, v.lon], { icon }).addTo(map); markers.set(v.key, m); }
    else { m.setLatLng([v.lat, v.lon]); m.setIcon(icon); }
    m.off('click').on('click', () => showVehicle(v));
  }
  for (const [k, m] of markers) if (!seen.has(k)) { m.remove(); markers.delete(k); }
  $('fav').textContent = favs.includes(q) ? '★' : '☆';
  $('favs').innerHTML = favs.map(f => `<button class="${f === q ? 'on' : ''}" data-l="${esc(f)}">${esc(f)}</button>`).join('');
}

function showVehicle(v) {
  open = null;
  const f = v.city === 'gda' ? fleet[v.code] : null;
  const yes = x => x ? 'tak' : 'nie';
  show(`<h2>Linia ${esc(v.line)} ${v.headsign ? '→ ' + esc(v.headsign) : ''}</h2>
    <p>Pojazd nr <b>${esc(v.code)}</b> ${delayText(v.delay)}<br>
    ${v.speed != null ? `Prędkość: ${esc(v.speed)} km/h<br>` : ''}
    Pozycja z ${esc(new Date(v.time).toLocaleTimeString('pl-PL'))}</p>
    ${f ? `<p><b>${esc(f.brand)} ${esc(f.model)}</b>, rok ${esc(f.productionYear)}<br>
      Klimatyzacja: ${yes(f.airConditioning)} · USB: ${yes(f.usb)} · Biletomat: ${yes(f.ticketMachine)}</p>
      ${/^https:/.test(f.photo) ? `<img src="${esc(f.photo)}" alt="Zdjęcie pojazdu">` : ''}`
      : '<p>Brak danych o modelu pojazdu.</p>'}`);
}

async function showStop(s) {
  open = s;
  const title = `<h2>${esc(s.stopName || s.stopDesc)} ${esc(s.stopCode || s.subName)}</h2>`;
  if ($('panel').hidden || !$('content').innerHTML.startsWith('<h2>')) show(title + 'Ładowanie…');
  try {
    const d = await api('gda-departures?stopId=' + s.stopId);
    if (open !== s) return;
    const rows = (d.departures || []).slice(0, 15).map(x => `<tr><td><b>${esc(x.routeShortName)}</b></td>
      <td>${esc(x.headsign)}<br><small>${x.status === 'REALTIME' ? delayText(x.delayInSeconds) : 'wg rozkładu'}</small></td>
      <td>${new Date(x.estimatedTime).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</td></tr>`).join('');
    show(title + (rows ? `<table>${rows}</table>` : '<p>Brak najbliższych odjazdów.</p>'));
  } catch { if (open === s) show(title + '<p>Nie udało się pobrać odjazdów.</p>'); }
}

// Przystanki pokazujemy dopiero przy dużym przybliżeniu, tylko w widocznym obszarze.
function drawStops() {
  stopLayer.clearLayers();
  if (map.getZoom() < 15) return;
  const b = map.getBounds();
  for (const s of stops) if (b.contains([s.stopLat, s.stopLon]))
    L.circleMarker([s.stopLat, s.stopLon], { radius: 8, color: '#0b4f6c', fillColor: '#fff', fillOpacity: 1 })
      .on('click', () => { $('panel').hidden = true; showStop(s); }).addTo(stopLayer);
}
map.on('moveend', drawStops);

$('line').oninput = draw;
$('fav').onclick = () => {
  const q = $('line').value.trim().toUpperCase();
  if (!q) return;
  favs = favs.includes(q) ? favs.filter(f => f !== q) : [...favs, q];
  try { localStorage.setItem('favs', JSON.stringify(favs)); } catch {}
  draw();
};
$('favs').onclick = e => {
  const l = e.target.dataset.l;
  if (!l) return;
  $('line').value = $('line').value.toUpperCase() === l ? '' : l;
  draw();
};
let meDot;
$('me').onclick = () => map.locate({ setView: true, maxZoom: 16 });
map.on('locationfound', e => { meDot?.remove(); meDot = L.circleMarker(e.latlng, { radius: 7, color: '#fff', fillColor: '#06f', fillOpacity: 1 }).addTo(map); });
map.on('locationerror', () => { $('status').textContent = 'Nie udało się ustalić lokalizacji'; });

async function init() {
  api('gda-stops').then(d => {
    const day = d.stops ? d : d[Object.keys(d).filter(k => d[k].stops).sort().pop()];
    stops = day.stops.filter(s => !s.virtual && !s.nonpassenger && !s.depot);
    drawStops();
  }).catch(() => {});
  api('gda-fleet').then(d => { fleet = Object.fromEntries(d.results.map(v => [String(v.vehicleCode), v])); }).catch(() => {});
  try {
    const d = await api('gdy-routes');
    for (const r of Array.isArray(d) ? d : d.routes || []) gdyRoutes[r.routeId ?? r.route_id] = r.routeShortName ?? r.route_short_name;
  } catch {}
  const tick = async () => {
    if (!document.hidden) { await loadVehicles().catch(console.error); if (open) showStop(open); }
    setTimeout(tick, 15000);
  };
  tick();
}
init();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
