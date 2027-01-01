// Pojazdy na linii: siatka linii, a po wybraniu tabela pojazd – brygada – godziny brygady.
let onLine = null; // numer linii
const dutyCache = new Map(); // "linia|dzień" → { at, map: brygada → [od, do] } lub null w trakcie

// Godziny brygady z rozkładu: od pierwszego odjazdu do ostatniego przyjazdu na tej linii.
function duties(routeId, date) {
  const k = routeId + '|' + date, hit = dutyCache.get(k);
  if (hit && (hit.map === null || Date.now() - hit.at < (hit.failed ? 30e3 : 3600e3))) return hit.map;
  dutyCache.set(k, { at: Date.now(), map: null });
  brigadeTimes(routeId, date).then(rows => {
    const map = new Map();
    for (const run of splitRuns(rows)) {
      const r = served(run), name = run[0].busServiceName;
      if (r.length < 2 || !name) continue;
      const from = mins(r[0].departureTime), to = mins(r.at(-1).arrivalTime), d = map.get(name);
      map.set(name, d ? [Math.min(d[0], from), Math.max(d[1], to)] : [from, to]);
    }
    dutyCache.set(k, { at: Date.now(), map });
    showOnline();
  }).catch(e => { console.error(e); dutyCache.set(k, { at: Date.now(), map: new Map(), failed: true }); showOnline(); });
  return null;
}

const onlineDates = new Map(); // pojazd+kurs → dzień rozkładu
function dutyOf(v) {
  if (v.city !== 'gda' || !v.service || !v.routeId) return ['–', '–'];
  const k = v.key + '|' + v.tripId + '|' + v.start, date = onlineDates.get(k);
  if (!date) {
    if (date === undefined) { onlineDates.set(k, ''); serviceDate(v).then(d => { onlineDates.set(k, d); showOnline(); }); }
    return ['…', '…'];
  }
  const map = duties(v.routeId, date);
  if (!map) return ['…', '…'];
  return map.get(v.service)?.map(clock) || ['–', '–'];
}

const shortBrigade = s => String(s || '–').replace(/^0+(?=\d)/, '');

// Jedna linia to jedna kratka, także gdy jeździ w obu miastach.
const onlineCity = c => city === 'all' || city === c;

function onlineTable() {
  if (!onLine) return '';
  const list = vehicles.filter(v => onlineCity(v.city) && String(v.line) === onLine)
    .sort((x, y) => brigadeNo(x).localeCompare(brigadeNo(y), 'pl', { numeric: true }) || x.code.localeCompare(y.code, 'pl', { numeric: true }));
  const rows = list.map(v => {
    const [from, to] = dutyOf(v);
    return `<button class="orow" data-veh="${esc(v.key)}"><span>${esc(v.code)}</span><b>${esc(shortBrigade(brigadeNo(v)))}</b><span>${from}</span><span>${to}</span></button>`;
  }).join('');
  return `<h2 class="otitle">Linia ${esc(onLine)}</h2>
    <div class="otable"><div class="ohead"><b class="c1">Pojazd<small>Numer pojazdu</small></b><b class="c2">Brygada</b><b class="c3">Godziny</b><small class="c4">Od</small><small class="c5">Do</small></div>
    ${rows || '<p>Na tej linii nie ma teraz pojazdów.</p>'}</div>`;
}

// Kolejność jak w tabeli linii: najpierw literowe, potem numery, nocne na końcu.
const onlineRank = line => /^N\d/.test(line) ? 2 : /^\d/.test(line) ? 1 : 0;
const onlineColor = line => /^M/.test(line) ? 'om' : /^T/.test(line) ? 'ot' : /^\D/.test(line) && !/^N\d/.test(line) ? 'ol' : '';

let onlineRoutes = null;
function onlineGrid() {
  if (!onlineRoutes) return '<p class="muted">Ładowanie linii…</p>';
  const lines = [...new Set(onlineRoutes.filter(r => r.type !== 'RAIL' && onlineCity(r.city || 'gda')).map(r => r.line))]
    .sort((a, b) => onlineRank(a) - onlineRank(b) || a.localeCompare(b, 'pl', { numeric: true }));
  return `<div class="ogrid">${lines.map(l => `<button data-on="${esc(l)}" class="${onlineColor(l)}${onLine === l ? ' on' : ''}">${esc(l)}</button>`).join('')}</div>`;
}

function showOnline() {
  const table = $('otable');
  if (tab !== 'online' || !table) return;
  table.innerHTML = onlineTable();
  $('ogrid').innerHTML = onlineGrid();
}

pages.online = () => {
  getRoutes().then(list => { onlineRoutes = list; showOnline(); }).catch(e => { console.error(e); const g = $('ogrid'); if (g) g.innerHTML = '<p>Nie udało się pobrać listy linii.</p>'; });
  return `<button class="ghost" data-go="menu">‹ Menu</button><div class="onl"><h2 class="obar">Pojazdy na linii</h2><div id="otable">${onlineTable()}</div><div id="ogrid">${onlineGrid()}</div></div>`;
};
$('page').addEventListener('click', e => {
  const b = e.target.closest('button[data-on]');
  if (!b) return;
  onLine = b.dataset.on;
  showOnline();
  $('page').scrollTop = 0;
});
