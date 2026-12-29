// Panel przystanku i zakładka Rozkłady.
let routes = null, stopLineIds = null, miniMap = null;
let tableDeps = [], view = { name: 'lines' }, lineSearch = '', typeFilter = '', stopSearch = '', viewToken = 0, stopTab = 'dep';

// Jedna linia = jedna pozycja, nawet gdy w danych ma kilka numerów trasy.
const getRoutes = async () => {
  if (routes) return routes;
  const byLine = new Map();
  for (const r of (await api('gda-routes')).routes) {
    const k = (r.city || 'gda') + '|' + r.line;
    if (byLine.has(k)) byLine.get(k).ids.push(r.id);
    else byLine.set(k, { ...r, ids: [r.id] });
  }
  return routes = [...byLine.values()].sort((a, b) => a.line.localeCompare(b.line, 'pl', { numeric: true }));
};
const getStopLines = async () => stopLineIds ||= await api('gda-stoplines');
const getTimes = async (routeId, date) => (await api(`gda-stoptimes?routeId=${routeId}&date=${date}`)).stopTimes;
const typeIcon = t => t === 'TRAM' ? icons.tram : icons.bus;
const typeClass = t => t === 'TRAM' ? 't-tram' : t === 'FERRY' ? 't-ferry' : t === 'TROL' ? 't-trol' : 't-bus';

// ---------- daty rozkładowe ----------
const HOLIDAYS = ['2026-12-25', '2026-12-26', '2027-01-01', '2027-01-06', '2027-03-28', '2027-03-29', '2027-05-01',
  '2027-05-03', '2027-05-16', '2027-05-27', '2027-08-15', '2027-11-01', '2027-11-11', '2027-12-24', '2027-12-25', '2027-12-26'];
function dayType(date) {
  const day = new Date(date + 'T12:00:00Z').getUTCDay();
  return HOLIDAYS.includes(date) || day === 0 ? 'sun' : day === 6 ? 'sat' : 'work';
}
// Najbliższy dzień danego rodzaju, licząc od dzisiaj.
function nextDate(type) {
  const d = new Date(today() + 'T12:00:00Z');
  for (let i = 0; i < 14; i++, d.setUTCDate(d.getUTCDate() + 1)) {
    const s = d.toISOString().slice(0, 10);
    if (dayType(s) === type) return s;
  }
  return today();
}

// ---------- panel przystanku ----------
function toggleFavStop(id) {
  id = Number(id);
  favStops = favStops.includes(id) ? favStops.filter(x => x !== id) : [...favStops, id];
  save('favStops', favStops);
  $('pfav').textContent = favStops.includes(id) ? '★' : '☆';
}

function openStop(s) {
  closePanel(); selStop = s; stopTab = 'dep';
  $('panel').hidden = false; $('actions').hidden = false; $('content').innerHTML = '';
  $('pfav').textContent = favStops.includes(s.stopId) ? '★' : '☆';
  drawStops(); renderStop();
}

const features = f => !f ? '' : [['airConditioning', '❄', 'klimatyzacja'], ['wheelchairsRamp', '♿', 'rampa'], ['ticketMachine', '💳', 'biletomat'], ['usb', '🔌', 'USB'], ['bikeHolders', '🚲', 'uchwyty na rowery']]
  .filter(([k]) => f[k] === true || f[k] === 1).map(([, i, n]) => `<span title="${n}">${i}</span>`).join(' ');

function departureCard(x) {
  const live = x.status === 'REALTIME';
  const left = Math.max(0, Math.round((new Date(x.estimatedTime) - Date.now()) / 60000));
  const city = selStop?.stopId >= 5000000 ? 'gdy' : 'gda';
  const vehicle = vehicles.find(v => v.city === city && v.code === String(x.vehicleCode));
  const changed = live && x.theoreticalTime && hm(x.theoreticalTime) !== hm(x.estimatedTime);
  return `<button class="card" ${vehicle ? `data-vehicle="${esc(vehicle.key)}"` : ''}>
    <span class="badge ${typeClass(routes?.find(r => r.line === String(x.routeShortName) && (r.city || 'gda') === city)?.type)}">${esc(x.routeShortName)}</span>
    <span class="grow">${esc(x.headsign)}<br><span class="muted">${live ? `<em class="live">◉</em> ${delayText(x.delayInSeconds)}` : 'wg rozkładu'}${x.vehicleCode ? ' · nr ' + esc(x.vehicleCode) : ''}</span>
    <br><span class="muted">${features(city === 'gda' ? fleet[x.vehicleCode] : null)}</span></span>
    <span class="when"><big>${depMode === 'clock' ? hm(x.estimatedTime) : (left < 1 ? '&lt;1' : left) + ' min'}</big>${changed ? `<s>${hm(x.theoreticalTime)}</s>` : ''}<span class="chip ${late(x.delayInSeconds) ? 'late' : ''}">${depMode === 'clock' ? (left < 1 ? '&lt;1' : left) + ' min' : hm(x.estimatedTime)}</span></span></button>`;
}

async function renderStop() {
  const s = selStop, mine = ++token;
  const head = `<div class="stick"><div class="top"><div class="title"><span class="badge">${icons.timetable}</span><span>${esc(stopName(s))}</span></div><span class="muted">ID: ${Number(s.stopId)}</span></div>
    <div class="tabs"><button data-stab="dep" class="${stopTab === 'dep' ? 'on' : ''}">Odjazdy</button><button data-stab="table" class="${stopTab === 'table' ? 'on' : ''}">Rozkład</button></div></div>`;
  if (!$('content').innerHTML) $('content').innerHTML = head + '<p>Ładowanie…</p>';
  if (stopTab === 'table') { showTab('times'); view = { name: 'table', stopId: s.stopId, type: dayType(today()) }; stopTab = 'dep'; return renderTimes(); }
  try {
    const d = await api('gda-departures?stopId=' + s.stopId);
    if (mine !== token) return;
    $('content').innerHTML = head + ((d.departures || []).slice(0, 20).map(departureCard).join('') || '<p>Brak najbliższych odjazdów.</p>');
  } catch { if (mine === token) $('content').innerHTML = head + '<p>Nie udało się pobrać odjazdów.</p>'; }
}

$('content').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.stab) { stopTab = b.dataset.stab; renderStop(); }
  const v = vehicles.find(x => x.key === b.dataset.vehicle);
  if (v) { map.setView([v.lat, v.lon], 15); openVehicle(v); }
});

// ---------- zakładka Rozkłady ----------
function timesPage() { return '<div id="tv">Ładowanie…</div>'; }

const subTabs = on => `<div class="tabs wide"><button data-view="lines" class="${on === 'lines' ? 'on' : ''}">Linie</button><button data-view="stops" class="${on === 'stops' ? 'on' : ''}">Przystanki</button></div>`;

async function renderTimes() {
  const mine = ++viewToken, v = view;
  if (!$('tv')) $('page').innerHTML = timesPage();
  const put = html => {
    if (mine !== viewToken || tab !== 'times') return false;
    miniMap?.remove(); miniMap = null;
    $('tv').innerHTML = html; return true;
  };
  try {
    if (v.name === 'stops') {
      put(subTabs('stops') + `<input id="q" type="search" placeholder="Nazwa przystanku" value="${esc(stopSearch)}"><div id="results"></div>`);
      stopResults();
    } else if (v.name === 'lines') {
      const list = await getRoutes();
      if (put(subTabs('lines') + `<input id="lq" type="search" placeholder="Wpisz linię" value="${esc(lineSearch)}">
        <div class="types">${[['TRAM', icons.tram + ' Tramwaje'], ['BUS', icons.bus + ' Autobusy'], ['TROL', 'Trolejbusy'], ['FERRY', 'Promy']].map(([k, n]) => `<button data-type="${k}" class="${typeFilter === k ? 'on' : ''}">${n}</button>`).join('')}</div>
        <div class="grid" id="grid"></div>`)) lineGrid(list);
    } else if (v.name === 'line') await renderLine(v, put);
    else await renderTable(v, put);
  } catch (e) {
    console.error(e);
    put(subTabs(v.name) + '<p>Nie udało się pobrać rozkładu. Spróbuj za chwilę.</p>');
  }
}

function lineGrid(list) {
  const q = lineSearch.trim().toUpperCase();
  $('grid').innerHTML = list.filter(r => (!typeFilter || r.type === typeFilter) && r.line.toUpperCase().startsWith(q))
    .map(r => `<button class="${typeClass(r.type)}" data-route="${Number(r.id)}">${typeIcon(r.type)} ${esc(r.line)}</button>`).join('') || '<p>Brak takiej linii.</p>';
}

function stopResults() {
  const q = stopSearch.trim().toLowerCase();
  $('results').innerHTML = q.length < 2 ? '<p class="muted">Wpisz co najmniej 2 litery.</p>' :
    stops.filter(s => stopName(s).toLowerCase().includes(q)).slice(0, 60).map(s => `<div class="row"><span>${esc(stopName(s))}</span>
      <button data-table="${Number(s.stopId)}">Rozkład</button><button data-live="${Number(s.stopId)}">Odjazdy</button></div>`).join('') || '<p>Nic nie znaleziono.</p>';
}

// Łączy warianty trasy w jeden wykaz przystanków na każdy kierunek.
// variants: [{ run, count, routeId, tripId }]
function mergeVariants(variants) {
  const groups = [];
  const sorted = [...variants].sort((a, b) => b.count * b.run.length - a.count * a.run.length);
  for (const v of sorted) {
    const ids = v.run.map(r => r.stopId);
    // ten sam kierunek = wspólne przystanki w tej samej kolejności
    let group = null, best = 0;
    for (const g of groups) {
      const at = ids.map(id => g.stops.findIndex(x => x.id === id)).filter(j => j >= 0);
      let forward = 0;
      for (let k = 1; k < at.length; k++) forward += at[k] > at[k - 1] ? 1 : -1;
      if (forward > best) { best = forward; group = g; }
    }
    if (!group) groups.push(group = { stops: [], variants: [], total: 0 });
    group.variants.push(v); group.total += v.count;
    const time = v.run.map(r => mins(r.departureTime));
    const shared = v.run.findIndex(r => group.stops.some(x => x.id === r.stopId));
    const shift = shared < 0 ? -time[0] : group.stops.find(x => x.id === v.run[shared].stopId).min - time[shared];
    let pos = -1, pending = [];
    const seen = new Set();
    v.run.forEach((r, k) => {
      if (seen.has(r.stopId)) return;
      seen.add(r.stopId);
      const j = group.stops.findIndex(x => x.id === r.stopId);
      if (j < 0) return pending.push({ id: r.stopId, min: time[k] + shift, count: v.count });
      group.stops[j].count += v.count;
      group.stops.splice(j, 0, ...pending);
      pos = j + pending.length; pending = [];
    });
    group.stops.splice(pos < 0 ? group.stops.length : pos + 1, 0, ...pending);
  }
  return groups.sort((a, b) => b.total - a.total);
}

async function renderLine(v, put) {
  const route = (await getRoutes()).find(r => r.ids.includes(v.routeId));
  const back = `<button data-view="lines">‹ Linie</button><h2><span class="badge ${typeClass(route.type)}">${esc(route.line)}</span>${esc(route.name)}</h2>`;
  put(back + '<p>Ładowanie trasy…</p>');
  // dni robocze, sobota i niedziela razem, żeby nie zgubić żadnego wariantu
  const dates = [...new Set(['work', 'sat', 'sun'].map(nextDate))];
  const results = await Promise.allSettled(route.ids.flatMap(id => dates.map(async date => ({ id, date, rows: await getTimes(id, date) }))));
  if (results.every(r => r.status === 'rejected')) throw new Error('brak rozkładu');
  const found = new Map();
  for (const { value } of results) {
    if (!value) continue;
    for (const run of splitRuns(value.rows.filter(r => !r.nonpassenger && !r.virtual))) {
      const key = run.map(r => r.stopId).join();
      if (!found.has(key)) found.set(key, { run, count: 0, routeId: value.id, tripId: run[0].tripId, date: value.date });
      found.get(key).count++;
    }
  }
  const dirs = mergeVariants([...found.values()]);
  if (!dirs.length) return put(back + '<p>Ta linia nie ma teraz kursów w rozkładzie.</p>');
  const dir = dirs[v.dir] || dirs[0];
  const name = id => esc(stopName(stopById[id]));
  const first = dir.stops[0].min;
  const label = d => `${name(d.variants[0].run.at(-1).stopId)} (od: ${name(d.variants[0].run[0].stopId)})`;
  const ok = put(back + `<label class="muted">Kierunek<select id="dir">${dirs.map((d, i) => `<option value="${i}" ${d === dir ? 'selected' : ''}>${label(d)}</option>`).join('')}</select></label>
    <div id="mini"></div><p class="muted">Wszystkie warianty trasy razem.</p><div class="line">${dir.stops.map((x, i) => `<div class="row"><span class="off">${x.min - first} min</span><i></i>
      <span class="grow">${name(x.id)}${x.count < dir.total ? '<small class="some">tylko część kursów</small>' : ''}</span>
      <button data-table="${Number(x.id)}" data-only="${Number(route.ids[0])}">Rozkład</button><button data-live="${Number(x.id)}">Odjazdy</button></div>`).join('')}</div>`);
  if (!ok) return;
  $('dir').onchange = e => { view = { ...v, dir: Number(e.target.value) }; renderTimes(); };
  const coords = run => run.map(r => stopById[r.stopId]).filter(Boolean).map(s => [s.lat, s.lon]);
  const points = dir.variants.flatMap(x => coords(x.run));
  if (!points.length) return;
  const mini = miniMap = L.map('mini').fitBounds(points);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap' }).addTo(mini);
  for (const x of dir.variants.slice(0, 8)) {
    let shape = coords(x.run);
    try {
      const d = await api(`gda-shape?routeId=${x.routeId}&tripId=${x.tripId}&date=${x.date}`);
      shape = d.coordinates.map(([a, b]) => a > 40 ? [a, b] : [b, a]);
    } catch (e) { console.error(e); }
    if (miniMap !== mini) return;
    L.polyline(shape, { className: 'route', weight: 5 }).addTo(mini);
  }
}

async function renderTable(v, put) {
  const stop = stopById[v.stopId];
  const head = `<button data-view="${v.only ? 'back' : 'stops'}">‹ Wróć</button><h2>${esc(stopName(stop))}</h2>
    <div class="tabs wide">${[['work', 'Dni robocze'], ['sat', 'Soboty'], ['sun', 'Niedziele i święta']].map(([k, n]) => `<button data-day="${k}" class="${v.type === k ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  put(head + '<p>Ładowanie rozkładu…</p>');
  const [all, byStop] = await Promise.all([getRoutes(), getStopLines()]);
  const ids = v.only ? all.find(r => r.ids.includes(v.only))?.ids || [v.only] : byStop[v.stopId] || [];
  const date = nextDate(v.type);
  const results = await Promise.allSettled(ids.map(async id => {
    const route = all.find(r => r.ids.includes(id)), line = route?.line || id;
    const found = [];
    for (const run of splitRuns(await getTimes(id, date))) run.forEach((r, i) => {
      // ostatni przystanek kursu to przyjazd, nie odjazd
      if (r.stopId === v.stopId && i < run.length - 1 && !r.nonpassenger && !r.virtual)
        found.push({ t: mins(r.departureTime), line, routeId: id, type: route?.type, run, from: r.stopSequence, date, brigade: id >= 5000000 ? '' : r.busServiceName, to: stopName(stopById[run.at(-1).stopId]) });
    });
    return found;
  }));
  const deps = results.flatMap(r => r.value || []).sort((a, b) => a.t - b.t);
  tableDeps = deps;
  const failed = results.filter(r => r.status === 'rejected').length;
  const hours = new Map();
  for (const d of deps) { const h = Math.floor(d.t / 60) % 24; if (!hours.has(h)) hours.set(h, []); hours.get(h).push(d); }
  const many = new Set(deps.map(d => d.line)).size > 1;
  let n = 0;
  put(head + `<p class="muted">Rozkład na ${date}${failed ? ` · nie pobrano linii: ${failed}` : ''} · dotknij godziny, aby zobaczyć kurs</p>` + (deps.length ? `<table><tr><th>Godzina</th><th>Minuty</th></tr>${[...hours].map(([h, list]) =>
    `<tr><th>${h}</th><td><div class="mins">${list.map(d => `<button data-course="${n++}"><b>${String(d.t % 60).padStart(2, '0')}</b><small>${many ? esc(d.line) + ' · ' : ''}${esc(d.brigade || '')} → ${esc(d.to)}</small></button>`).join('')}</div></td></tr>`).join('')}</table>` : '<p>Brak odjazdów w tym dniu.</p>'));
}

let previousLine = null;
function timesClick(d) {
  if (d.course !== undefined) {
    const c = tableDeps[d.course];
    showTab('map');
    openCourse({ ...c, back: () => showTab('times') });
    return;
  }
  if (d.view) view = d.view === 'back' && previousLine ? previousLine : { name: d.view === 'stops' ? 'stops' : 'lines' };
  else if (d.type) typeFilter = typeFilter === d.type ? '' : d.type;
  else if (d.route) view = { name: 'line', routeId: Number(d.route) };
  else if (d.day) view = { ...view, type: d.day };
  else if (d.table) {
    previousLine = view.name === 'line' ? view : null;
    view = { name: 'table', stopId: Number(d.table), type: dayType(today()), only: d.only ? Number(d.only) : null };
  } else if (d.live) {
    const s = stopById[d.live];
    if (s) { showTab('map'); map.setView([s.lat, s.lon], 16); openStop(s); }
    return;
  } else return;
  renderTimes();
  $('page').scrollTop = 0;
}

$('page').addEventListener('input', e => {
  if (e.target.id === 'q') { stopSearch = e.target.value; stopResults(); }
  if (e.target.id === 'lq') { lineSearch = e.target.value; lineGrid(routes); }
});

getRoutes().catch(console.error);
init();
