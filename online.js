// Pojazdy na linii: siatka linii, a po wybraniu tabela pojazd – brygada – godziny brygady.
let onLine = null; // { city, line }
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

function onlineTable() {
  if (!onLine) return '<p class="muted">Wybierz linię, aby zobaczyć jej pojazdy.</p>';
  const list = vehicles.filter(v => v.city === onLine.city && String(v.line) === onLine.line)
    .sort((x, y) => brigadeNo(x).localeCompare(brigadeNo(y), 'pl', { numeric: true }) || x.code.localeCompare(y.code, 'pl', { numeric: true }));
  const rows = list.map(v => {
    const [from, to] = dutyOf(v);
    return `<button class="orow" data-veh="${esc(v.key)}"><span>${esc(v.code)}</span><b>${esc(shortBrigade(brigadeNo(v)))}</b><span>${from}</span><span>${to}</span></button>`;
  }).join('');
  return `<h2 class="otitle">Linia ${esc(onLine.line)}</h2>
    <div class="otable"><div class="ohead"><b>Pojazd</b><b>Brygada</b><b>Od</b><b>Do</b></div>${rows || '<p class="muted">Na tej linii nie ma teraz pojazdów.</p>'}</div>
    <p class="muted">${onLine.city === 'gda' ? 'Godziny to pierwszy i ostatni kurs brygady na tej linii według rozkładu. Dotknij wiersza, aby zobaczyć pojazd na mapie.' : 'Gdynia nie podaje brygad ani ich godzin. Dotknij wiersza, aby zobaczyć pojazd na mapie.'}</p>`;
}

let onlineRoutes = null;
function onlineGrid() {
  if (!onlineRoutes) return '<p class="muted">Ładowanie linii…</p>';
  const running = new Set(vehicles.map(v => v.city + '|' + v.line));
  return [['gda', 'Gdańsk'], ['gdy', 'Gdynia']].filter(([c]) => city === 'all' || city === c).map(([c, name]) => {
    const list = onlineRoutes.filter(r => (r.city || 'gda') === c && r.type !== 'RAIL');
    return list.length ? `<h3>${name}</h3><div class="ogrid">${list.map(r =>
      `<button data-on="${c}" data-name="${esc(r.line)}" class="${typeClass(r.type)}${running.has(c + '|' + r.line) ? '' : ' idle'}${onLine?.city === c && onLine.line === r.line ? ' on' : ''}">${esc(r.line)}</button>`).join('')}</div>` : '';
  }).join('');
}

function showOnline() {
  const table = $('otable');
  if (tab !== 'online' || !table) return;
  table.innerHTML = onlineTable();
  $('ogrid').innerHTML = onlineGrid();
}

pages.online = () => {
  getRoutes().then(list => { onlineRoutes = list; showOnline(); }).catch(e => { console.error(e); const g = $('ogrid'); if (g) g.innerHTML = '<p>Nie udało się pobrać listy linii.</p>'; });
  return back('Pojazdy na linii') + `<div id="otable">${onlineTable()}</div><div id="ogrid">${onlineGrid()}</div>`;
};
$('page').addEventListener('click', e => {
  const b = e.target.closest('button[data-on]');
  if (!b) return;
  onLine = { city: b.dataset.on, line: b.dataset.name };
  showOnline();
  $('page').scrollTop = 0;
});
