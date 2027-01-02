// Panel przystanku i zakładka Rozkłady.
let routes = null, routesPartial = false, stopLineIds = null, miniMap = null;
let tableDeps = [], view = { name: 'lines' }, lineSearch = '', typeFilter = 'TRAM', stopSearch = '', viewToken = 0, stopTab = 'dep';

// Jedna linia = jedna pozycja, nawet gdy w danych ma kilka numerów trasy.
const getRoutes = async () => {
  // niepełnej listy (bez jednego z miast) nie zapamiętujemy na stałe
  if (routes && !routesPartial) return routes;
  const byLine = new Map(), data = await api('gda-routes');
  routesPartial = !!data.partial;
  for (const r of data.routes) {
    if (r.line === 'N0') continue; // zlikwidowana linia, wciąż jest w danych
    const k = (r.city || 'gda') + '|' + r.line + '|' + r.type; // ta sama linia autobusowa i trolejbusowa osobno
    if (byLine.has(k)) byLine.get(k).ids.push(r.id);
    else byLine.set(k, { ...r, ids: [r.id] });
  }
  return routes = [...byLine.values()].sort((a, b) => a.line.localeCompare(b.line, 'pl', { numeric: true }));
};
const getStopLines = async () => {
  if (stopLineIds) return stopLineIds;
  const data = await api('gda-stoplines');
  if (!data.partial) stopLineIds = data;
  return data;
};
const getTimes = async (routeId, date) => (await api(`gda-stoptimes?routeId=${routeId}&date=${date}`)).stopTimes;
const stopTimesCache = new Map();
function getStopTimes(routeId, date, stopId) {
  const k = `${routeId}|${date}|${stopId}`, hit = stopTimesCache.get(k);
  if (hit && Date.now() - hit.at < 3600e3) return hit.rows;
  const rows = api(`gda-stoptimes?routeId=${routeId}&date=${date}&stopId=${stopId}`).then(d => d.stopTimes);
  stopTimesCache.set(k, { at: Date.now(), rows });
  rows.catch(() => stopTimesCache.delete(k));
  return rows;
}
// Odjazdy z przystanku według rozkładu; onPart dostaje wyniki po każdej pobranej linii.
async function scheduledAt(stopId, date, only, onPart) {
  const [all, byStop] = await Promise.all([getRoutes(), getStopLines()]);
  const ids = only ? all.find(r => r.ids.includes(only))?.ids || [only] : byStop[stopId] || [];
  const deps = [];
  let failed = 0, done = 0;
  await Promise.all(ids.map(async id => {
    try {
      const route = all.find(r => r.ids.includes(id)), line = route?.line || id;
      for (const run of splitRuns(await getStopTimes(id, date, stopId))) run.forEach((r, i) => {
        // ostatni przystanek kursu to przyjazd, nie odjazd
        if (r.stopId === stopId && i < run.length - 1 && !r.nonpassenger && !r.virtual)
          deps.push({ t: mins(r.departureTime), line, routeId: id, type: route?.type, run, from: r.stopSequence, date, brigade: id >= 5000000 ? '' : r.busServiceName, to: stopName(stopById[run.at(-1).stopId]) });
      });
    } catch (e) { failed++; console.error(e); }
    deps.sort((a, b) => a.t - b.t);
    if (++done < ids.length) onPart?.(deps, failed, ids.length - done);
  }));
  return { deps, failed };
}
const typeIcon = t => t === 'RAIL' ? icons.train : t === 'TRAM' ? icons.tram : icons.bus;
const typeClass = t => t === 'RAIL' ? 't-rail' : t === 'TRAM' ? 't-tram' : t === 'FERRY' ? 't-ferry' : t === 'TROL' ? 't-trol' : 't-bus';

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
  if (s.same && stopById[s.same]) s = stopById[s.same];
  closePanel(); selStop = s; stopTab = 'dep';
  $('panel').hidden = false; $('actions').hidden = false; $('content').innerHTML = '';
  $('pfav').dataset.label = ''; $('vfav').hidden = true;
  $('pfav').textContent = favStops.includes(s.stopId) ? '★' : '☆';
  drawStops(); renderStop();
}

const features = f => !f ? '' : [['airConditioning', '❄', 'klimatyzacja'], ['wheelchairsRamp', '♿', 'rampa'], ['ticketMachine', '💳', 'biletomat'], ['usb', '🔌', 'USB'], ['bikeHolders', '🚲', 'uchwyty na rowery']]
  .filter(([k]) => f[k] === true || f[k] === 1).map(([, i, n]) => `<span title="${n}">${i}</span>`).join(' ');

const until = m => m < 1 ? '&lt;1 min' : m < 60 ? m + ' min' : `${Math.floor(m / 60)}h ${m % 60}m`;

function departureCard(x) {
  const live = x.status === 'REALTIME';
  const left = Math.max(0, Math.round((new Date(x.estimatedTime) - Date.now()) / 60000));
  const city = cityOf(selStop?.stopId);
  const code = String(x.vehicleCode);
  // linia ZTM na gdyńskim przystanku (i odwrotnie) ma pojazd z drugiego miasta
  const vehicle = vehicles.find(v => v.city === city && v.code === code) || vehicles.find(v => v.code === code && String(v.line) === String(x.routeShortName));
  const changed = live && x.theoreticalTime && hm(x.theoreticalTime) !== hm(x.estimatedTime);
  // brygady podaje tylko ZTM Gdańsk: z odjazdu, z pojazdu albo z rozkładu
  const brigade = x.brigade || x.vehicleService || (vehicle?.city === 'gda' ? vehicle.service : '');
  return `<button class="card dep" ${vehicle ? `data-vehicle="${esc(vehicle.key)}"` : ''}>
    <span class="badge ${typeClass(routes?.find(r => r.line === String(x.routeShortName) && (r.city || 'gda') === city)?.type)}">${esc(x.routeShortName)}</span>
    <span class="grow">${esc(x.headsign)}${brigade ? ` <span class="brig">bryg. ${esc(brigade)}</span>` : ''}
    <br><span class="muted">${live ? `<em class="live">◉</em> ${delayText(x.delayInSeconds)}` : 'wg rozkładu'}${x.vehicleCode ? ' · nr ' + esc(x.vehicleCode) : ''} ${features(carOf(city, x.vehicleCode))}</span></span>
    <span class="when"><big>${depMode === 'clock' ? hm(x.estimatedTime) : until(left)}</big>${changed ? `<s>${hm(x.theoreticalTime)}</s>` : ''}<span class="chip ${late(x.delayInSeconds)}">${depMode === 'clock' ? until(left) : hm(x.estimatedTime)}</span></span></button>`;
}

async function renderStop() {
  const s = selStop, mine = ++token;
  const head = `<div class="stick"><div class="top"><div class="title"><span class="badge">${icons.timetable}</span><span>${esc(stopName(s))}</span></div><span class="muted">ID: ${Number(s.stopId)}</span><button class="x" data-close="1" aria-label="Zamknij">✕</button></div>
    <div class="tabs"><button data-stab="dep" class="${stopTab === 'dep' ? 'on' : ''}">Odjazdy</button><button data-stab="table" class="${stopTab === 'table' ? 'on' : ''}">Rozkład</button></div></div>`;
  if (!$('content').innerHTML) $('content').innerHTML = head + '<p>Ładowanie…</p>';
  if (stopTab === 'table') { showTab('times'); view = { name: 'table', stopId: s.stopId, type: dayType(today()) }; stopTab = 'dep'; return renderTimes(); }
  if (more.stopId !== s.stopId) more = { stopId: s.stopId, limit: 40, extra: null, texts: [] };
  const state = more;
  try {
    const d = await api('gda-departures?stopId=' + s.stopId);
    if (mine !== token) return;
    state.live = d.departures || [];
    showDepartures(head);
    // od razu dokładamy rozkład: dłuższa lista i numery brygad
    loadSchedule(state);
    api('gda-boards').then(boards => {
      const texts = boards[s.stopId] || (stopById[s.stopId - 5000000]?.same === s.stopId ? boards[s.stopId - 5000000] : null) || [];
      const changed = texts.join() !== state.texts.join();
      state.texts = texts;
      if (changed && mine === token) showDepartures(head);
    }).catch(console.error);
  } catch { if (mine === token) $('content').innerHTML = head + '<p>Nie udało się pobrać odjazdów.</p>'; }
}

let more = {};
// Po odjazdach na żywo dokładamy dalsze z dzisiejszego rozkładu.
// Kurs na żywo i kurs z rozkładu to ten sam odjazd: ta sama linia i godzina planowa.
const sameDeparture = (live, plan) => String(live.routeShortName) === String(plan.routeShortName) &&
  Math.abs(Date.parse(live.theoreticalTime || live.estimatedTime) - Date.parse(plan.theoreticalTime)) < 90e3;
function departureList() {
  const plan = more.extra || [];
  const list = (more.live || []).map(x => ({ ...x, brigade: plan.find(p => sameDeparture(x, p))?.brigade }));
  const last = list.length ? Date.parse(list.at(-1).estimatedTime) : Date.now();
  return list.concat(plan.filter(p => Date.parse(p.estimatedTime) > Math.max(last + 60000, Date.now()) && !list.some(x => sameDeparture(x, p))));
}
function showDepartures(head) {
  let list = departureList();
  const y = $('content').scrollTop, tomorrow = !list.length && !!more.extra;
  if (tomorrow) { loadTomorrow(more); list = more.next || []; }
  const empty = tomorrow && !more.next ? 'Dziś już nic nie odjeżdża. Ładuję jutrzejsze…'
    : more.nextFailed ? 'Dziś już nic nie odjeżdża, a jutrzejszego rozkładu nie udało się pobrać.' : 'Brak najbliższych odjazdów.';
  const end = tomorrow ? 'To już wszystkie odjazdy na jutro.' : 'To już wszystkie odjazdy na dziś.';
  $('content').innerHTML = head + more.texts.map(t => `<p class="board">ℹ ${esc(t)}</p>`).join('') +
    (tomorrow && list.length ? '<p class="muted">Dziś już nic nie odjeżdża. <b>Jutro:</b></p>' : '') +
    (list.slice(0, more.limit).map(departureCard).join('') || `<p>${empty}</p>`) +
    (list.length > more.limit || !more.extra ? `<button class="more" data-moredep="1">${more.loading ? 'Ładowanie…' : 'Pokaż więcej odjazdów'}</button>` : list.length ? `<p class="muted">${end}</p>` : '');
  $('content').scrollTop = y;
}
// odjazdy z rozkładu z dnia odległego o „ahead” dni od dzisiaj
async function timetable(stopId, ahead) {
  const { deps, failed } = await scheduledAt(stopId, addDays(today(), ahead), null);
  if (failed && !deps.length) throw new Error('brak rozkładu');
  const now = new Date().toLocaleTimeString('sv-SE', { timeZone: 'Europe/Warsaw' }).split(':');
  const base = Math.floor(Date.now() / 1000) * 1000 - (now[0] * 3600 + now[1] * 60 + Number(now[2])) * 1000 + ahead * 86400e3;
  if (failed) $('status').textContent = 'Rozkład części linii się nie pobrał';
  return deps.map(x => { const at = new Date(base + x.t * 60000).toISOString(); return { routeShortName: x.line, headsign: x.to, status: 'SCHEDULED', estimatedTime: at, theoreticalTime: at, brigade: x.brigade }; });
}
async function loadSchedule(state) {
  if (state.extra || state.loading || state.tried) return;
  state.loading = true;
  try { state.extra = await timetable(state.stopId, 0); }
  catch (e) { console.error(e); state.tried = true; $('status').textContent = 'Nie udało się pobrać dalszych odjazdów'; }
  state.loading = false;
  if (selStop?.stopId === state.stopId && more === state) renderStop();
}
// gdy dziś już nic nie odjeżdża, pokazujemy jutrzejsze kursy
async function loadTomorrow(state) {
  if (state.next || state.loadingNext) return;
  state.loadingNext = true;
  try { state.next = await timetable(state.stopId, 1); }
  catch (e) { console.error(e); state.next = []; state.nextFailed = true; }
  state.loadingNext = false;
  if (selStop?.stopId === state.stopId && more === state) renderStop();
}
function moreDepartures() {
  more.limit += 30;
  more.tried = false;
  if (more.extra) return renderStop();
  loadSchedule(more);
  renderStop();
}

$('content').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.stab) { stopTab = b.dataset.stab; renderStop(); }
  if (b.dataset.moredep) moreDepartures();
  const v = vehicles.find(x => x.key === b.dataset.vehicle);
  if (v) showVehicle(v.key);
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
      const types = [['TRAM', icons.tram, 'Tramwaje'], ['BUS', icons.bus, 'Autobusy'], ['TROL', icons.bus, 'Trolejbusy'], ['FERRY', '⛴', 'Promy'], ['RAIL', icons.train, 'Pociągi']]
        .filter(([k]) => list.some(r => r.type === k));
      if (put(subTabs('lines') + `<input id="lq" type="search" placeholder="Wyszukaj linię…" value="${esc(lineSearch)}">
        <div class="types">${types.map(([k, icon, n]) => `<button data-type="${k}">${icon} ${n}</button>`).join('')}</div>
        ${routesPartial ? '<p class="muted">Nie udało się pobrać części linii (np. z Gdyni). Otwórz Rozkłady ponownie za chwilę.</p>' : ''}<div id="grid"></div>`)) lineGrid(list);
    } else if (v.name === 'line') await renderLine(v, put);
    else await renderTable(v, put);
  } catch (e) {
    console.error(e);
    put(subTabs(v.name) + '<p>Nie udało się pobrać rozkładu. Spróbuj za chwilę.</p>');
  }
}

// linie obsługiwane wspólnie przez ZTM i ZKM: jeden przycisk i jeden rozkład
const SHARED = new Set(['171', '181']);

// Linie wybranego rodzaju w jednej siatce; organizatora widać po kolorze. Wyszukiwanie obejmuje wszystkie rodzaje.
function lineGrid(list) {
  const q = lineSearch.trim().toUpperCase(), shared = new Set();
  const found = list.filter(r => (q ? r.line.toUpperCase().startsWith(q) : r.type === typeFilter) &&
    // pociągi widać zawsze, reszta tylko z wybranego miasta; osobnego przycisku „SKM” nie pokazujemy
    (r.city === 'skm' ? r.line !== 'SKM' : city === 'all' || SHARED.has(r.line) || (r.city || 'gda') === city))
    .filter(r => !SHARED.has(r.line) || (!shared.has(r.line) && shared.add(r.line)));
  $('tv').querySelectorAll('[data-type]').forEach(b => b.classList.toggle('on', !q && b.dataset.type === typeFilter));
  $('grid').innerHTML = found.length ? `<p class="legend"><span class="gda">ZTM Gdańsk</span><span class="gdy">ZKM Gdynia</span><span class="both">wspólne</span></p><div class="grid">${found.map(r =>
    `<button class="${SHARED.has(r.line) ? 'both' : r.city || 'gda'}" data-route="${Number(r.id)}">${esc(r.line)}</button>`).join('')}</div>` : '<p>Brak takiej linii.</p>';
}

function stopResults() {
  const q = stopSearch.trim().toLowerCase();
  $('results').innerHTML = q.length < 2 ? '<p class="muted">Wpisz co najmniej 2 litery.</p>' :
    stops.filter(s => inTown(s) && stopName(s).toLowerCase().includes(q)).slice(0, 60).map(s => `<div class="row"><span>${esc(stopName(s))}</span>
      <button data-table="${Number(s.stopId)}">Rozkład</button><button data-live="${Number(s.stopId)}">Odjazdy</button></div>`).join('') || '<p>Nic nie znaleziono.</p>';
}

// Łączy warianty trasy w jeden wykaz przystanków na każdy kierunek.
// variants: [{ run, count, routeId, tripId }]
// one: wszystkie warianty należą do jednego kierunku
function mergeVariants(variants, one) {
  const groups = [];
  const sorted = [...variants].sort((a, b) => b.count * b.run.length - a.count * a.run.length);
  for (const v of sorted) {
    const ids = v.run.map(r => r.stopId);
    // ten sam kierunek = wspólne przystanki w tej samej kolejności
    let group = one ? groups[0] : null, best = 0;
    for (const g of one ? [] : groups) {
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

const isDepot = id => /zajezdnia/i.test(stopById[id]?.name || '');
// „Zajezdnia NOWY PORT T1” → „Nowy Port Zajezdnia”
const depotName = id => stopById[id].name.replace(/zajezdnia/i, '').replace(/\s+T?\d+$/i, '').trim().toLowerCase()
  .replace(/(^|[\s-])(\p{L})/gu, (m, gap, c) => gap + c.toUpperCase()) + ' Zajezdnia';

// nazwy kierunków pełniejsze niż nazwa przystanku
const END_NAMES = { 'Szkoła Metropolitalna': 'Kowale Szkoła Metropolitalna' };

async function renderLine(v, put) {
  const all = await getRoutes(), route = all.find(r => r.ids.includes(v.routeId));
  const ids = SHARED.has(route.line) ? all.filter(r => r.line === route.line).flatMap(r => r.ids) : route.ids;
  const back = `<button data-view="lines">‹ Linie</button><h2><span class="badge ${typeClass(route.type)}">${esc(route.line)}</span>${esc(route.name)}</h2>`;
  put(back + '<p>Ładowanie trasy…</p>');
  // dni robocze, sobota i niedziela razem, żeby nie zgubić żadnego wariantu
  const dates = [...new Set(['work', 'sat', 'sun'].map(nextDate))];
  const results = await Promise.allSettled(ids.flatMap(id => dates.map(async date => ({ id, date, rows: await getTimes(id, date) }))));
  if (results.every(r => r.status === 'rejected')) throw new Error('brak rozkładu');
  const found = new Map();
  for (const { value } of results) {
    if (!value) continue;
    // ten sam słupek z listy ZTM i Gdyni liczymy jako jeden przystanek
    const rows = value.rows.map(r => stopById[r.stopId]?.same ? { ...r, stopId: stopById[r.stopId].same } : r);
    for (const raw of splitRuns(rows.filter(r => !r.virtual))) {
      // zajezdnia zostaje tylko jako początek lub koniec kursu (wyjazd / zjazd)
      const run = raw.filter((r, i) => !r.nonpassenger || ((i === 0 || i === raw.length - 1) && isDepot(r.stopId)));
      if (!run.length) continue;
      // „kursy” z jednym przystankiem (np. Grudziądzka → Grudziądzka) to nie wariant trasy
      if (new Set(run.map(r => stopById[r.stopId]?.name ?? r.stopId)).size < 2) continue;
      const key = run.map(r => r.stopId).join();
      if (!found.has(key)) found.set(key, { run, count: 0, routeId: value.id, tripId: run[0].tripId, date: value.date });
      found.get(key).count++;
    }
  }
  // jeden kierunek na każdą końcówkę trasy, także skróconą i zjazd do zajezdni
  const ends = new Map();
  for (const x of found.values()) {
    const id = x.run.at(-1).stopId, name = isDepot(id) ? depotName(id) : stopById[id]?.name || 'Przystanek';
    const end = END_NAMES[name] || name;
    if (!ends.has(end)) ends.set(end, []);
    ends.get(end).push(x);
  }
  const dirs = [...ends].map(([end, list]) => ({ ...mergeVariants(list, true)[0], end })).sort((a, b) => b.total - a.total);
  if (!dirs.length) return put(back + '<p>Ta linia nie ma teraz kursów w rozkładzie.</p>');
  // w pociągach najpierw wybiera się kierunek, dopiero potem widać trasę
  if (route.city === 'skm' && v.dir == null && dirs.length > 1) {
    if (put(back + `<h3>Wybierz kierunek</h3>${dirs.map((d, i) => `<button class="row" data-dir="${i}"><span>${esc(d.end)}</span><span>›</span></button>`).join('')}`))
      $('tv').querySelectorAll('[data-dir]').forEach(b => b.onclick = () => { view = { ...v, dir: Number(b.dataset.dir) }; renderTimes(); });
    return;
  }
  const dir = dirs[v.dir] || dirs[0];
  const name = id => esc(stopName(stopById[id]));
  const first = dir.stops[0].min;
  const ok = put(back + `<label class="muted">Kierunek<select id="dir">${dirs.map((d, i) => `<option value="${i}" ${d === dir ? 'selected' : ''}>${esc(d.end)}</option>`).join('')}</select></label>
    <div id="mini"></div><p class="muted">Wszystkie warianty trasy razem.</p><div class="line">${dir.stops.map((x, i) => `<div class="row"><span class="off">${x.min - first} min</span><i></i>
      <span class="grow">${name(x.id)}${x.count < dir.total ? '<small class="some">tylko część kursów</small>' : ''}</span>
      ${isDepot(x.id) ? '' : `<button data-table="${Number(x.id)}" data-only="${Number(route.ids[0])}">Rozkład</button><button data-live="${Number(x.id)}">Odjazdy</button>`}</div>`).join('')}</div>`);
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
  const date = nextDate(v.type);
  const show = (deps, failed, left = 0) => {
    const lines = [...new Set(deps.map(d => d.line))].sort((a, b) => a.localeCompare(b, 'pl', { numeric: true }));
    const line = lines.includes(v.line) ? v.line : '';
    tableDeps = deps.filter(d => !line || d.line === line);
    const tabs = lines.length > 1 ? `<div class="chips">${['', ...lines].map(l => `<button data-linetab="${esc(l)}" class="${l === line ? 'on' : ''}">${l ? esc(l) : 'Wszystkie'}</button>`).join('')}</div>` : '';
    const hours = new Map();
    for (const d of tableDeps) { const h = Math.floor(d.t / 60) % 24; if (!hours.has(h)) hours.set(h, []); hours.get(h).push(d); }
    // na liniach nocnych godziny 0 i 1 idą na górę
    const ordered = [...hours];
    if (tableDeps.every(d => /^N\d/.test(d.line))) {
      ordered.sort((a, b) => a[0] - b[0]);
      for (const [, list] of ordered) list.sort((a, b) => a.t % 60 - b.t % 60);
      tableDeps = ordered.flatMap(([, list]) => list);
    }
    const many = new Set(tableDeps.map(d => d.line)).size > 1;
    let n = 0;
    put(head + `<p class="muted">Rozkład na ${date}${left ? ` · dociągam linie: ${left}` : ''}${failed ? ` · nie pobrano linii: ${failed}` : ''} · dotknij godziny, aby zobaczyć kurs</p>` + tabs + (tableDeps.length ? '<button class="primary" data-now="1">Przewiń do aktualnej godziny ↓</button>' : '') + (tableDeps.length ? `<table><tr><th>Godzina</th><th>Minuty</th></tr>${ordered.map(([h, list]) =>
      `<tr data-h="${h}"><th>${h}</th><td><div class="mins">${list.map(d => `<button data-course="${n++}"><b>${String(d.t % 60).padStart(2, '0')}</b><small>${many ? esc(d.line) + ' · ' : ''}${esc(d.brigade || '')} → ${esc(d.to)}</small></button>`).join('')}</div></td></tr>`).join('')}</table>` : left ? '' : '<p>Brak odjazdów w tym dniu.</p>'));
  };
  const { deps, failed } = await scheduledAt(v.stopId, date, v.only, show);
  show(deps, failed);
}

let previousLine = null;
function timesClick(d) {
  if (d.course !== undefined) {
    const c = tableDeps[d.course];
    showTab('map');
    openCourse({ ...c, back: () => showTab('times') });
    return;
  }
  if (d.linetab !== undefined) { view = { ...view, line: d.linetab }; return renderTimes(); }
  if (d.now) {
    const rows = [...$('page').querySelectorAll('tr[data-h]')], hour = Number(hm(Date.now()).slice(0, 2));
    // pierwsza godzina od teraz; gdy dziś już nic nie ma, ostatni wiersz
    const ahead = rows.map(r => ({ r, wait: (Number(r.dataset.h) - hour + 24) % 24 })).sort((a, b) => a.wait - b.wait)[0];
    return ahead?.r.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (d.view) view = d.view === 'back' && previousLine ? previousLine : { name: d.view === 'stops' ? 'stops' : 'lines' };
  else if (d.type) {
    typeFilter = d.type; lineSearch = ''; $('lq').value = '';
    return lineGrid(routes);
  }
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

// ---------- grupy ulubionych ----------
let groups = load('groups', []), draft = null, groupMenu = null, starOpen = load('starOpen', true);
const saveGroups = () => save('groups', groups);
const KINDS = [['stop', 'Przystanki'], ['line', 'Linie'], ['veh', 'Pojazdy']];
const itemKey = i => i.t === 'stop' ? 'stop:' + i.id : i.t === 'line' ? 'line:' + i.line : `veh:${i.city}:${i.code}`;
const cityLabel = c => c === 'skm' ? 'SKM' : c === 'gdy' ? 'Gdynia' : 'Gdańsk';
const cityOf = id => id >= 8000000 ? 'skm' : id >= 5000000 ? 'gdy' : 'gda';

// Wiersz pozycji w grupie; w edytorze zamiast przejścia jest przycisk usuwania.
function favRow(i, edit) {
  let icon = icons.bus, title = '', sub = '', go = '', state = '';
  if (i.t === 'stop') {
    const s = stopById[i.id];
    icon = icons.timetable; title = s ? stopName(s) : 'Przystanek'; sub = 'Przystanek · ' + cityLabel(cityOf(i.id)); go = `data-stop="${Number(i.id)}"`;
  } else if (i.t === 'line') {
    const n = vehicles.filter(v => String(v.line).toUpperCase() === i.line).length;
    title = 'Linia ' + i.line; sub = n ? `na trasie: ${n}` : 'teraz nie jedzie'; go = `data-line="${esc(i.line)}"`;
  } else {
    const v = vehicles.find(x => x.city === i.city && x.code === i.code), f = carOf(i.city, i.code);
    if (v) { icon = icons[kind(v)]; go = `data-veh="${esc(v.key)}"`; state = `<b>${esc(v.line)}</b>${brigadeNo(v) ? '<small>/' + esc(brigadeNo(v)) + '</small>' : ''} ${esc(v.headsign || '')}`; }
    title = '#' + i.code; sub = [cityLabel(i.city), f ? `${f.brand} ${f.model}` : ''].filter(Boolean).join(' · ');
    if (!v) state = '<span class="muted">nie jedzie teraz</span>';
  }
  const body = `<span class="fi">${icon}</span><span class="grow"><b>${esc(title)}</b>${state ? `<span class="fstate">${state}</span>` : ''}<small class="muted">${esc(sub)}</small></span>`;
  return edit ? `<div class="fitem">${body}<button class="fx" data-f="drop" data-key="${esc(itemKey(i))}" aria-label="Usuń">✕</button></div>`
    : `<button class="fitem ${go ? '' : 'idle'}" ${go}>${body}<span class="muted">${go ? '›' : ''}</span></button>`;
}

function groupCard(g) {
  const star = g.id === 'star', open = star ? starOpen : g.open;
  return `<div class="group"><div class="ghead"><button class="gname" data-f="toggle" data-id="${esc(g.id)}">${star ? '★ ' : ''}${esc(g.name)} <span class="muted">(${g.items.length})</span><span class="chev">${open ? '▴' : '▾'}</span></button>
    ${star ? '' : `<button class="gmore" data-f="menu" data-id="${esc(g.id)}" aria-label="Opcje grupy">⋮</button>`}</div>
    ${groupMenu === g.id ? `<div class="gopts"><button data-f="edit" data-id="${esc(g.id)}">Edytuj</button><button data-f="delete" data-id="${esc(g.id)}">Usuń grupę</button></div>` : ''}
    ${open ? g.items.map(i => favRow(i)).join('') || '<p class="muted">Grupa jest pusta.</p>' : ''}</div>`;
}

function favsHtml() {
  // to, co oznaczone gwiazdką na mapie i przystankach
  const starred = [...favStops.map(id => ({ t: 'stop', id })), ...favs.map(line => ({ t: 'line', line }))];
  // jadące teraz na górze
  const running = x => vehicles.some(v => v.city === x.city && v.code === x.code);
  const mine = [...favVehs].sort((a, b) => running(b) - running(a)).map(x => ({ t: 'veh', ...x }));
  return `<h2 class="big">Ulubione</h2><div class="group"><div class="ghead"><b class="grow">★ Ulubione pojazdy <span class="muted">(${mine.length})</span></b></div>
    ${mine.map(i => favRow(i)).join('') || '<p class="muted">Dotknij pojazdu na mapie i dotknij ☆ u góry karty.</p>'}</div><div class="gbar"><span>Grupy ulubionych</span>
    <button data-f="fold" aria-label="Zwiń lub rozwiń wszystkie">⇅</button><button class="gadd" data-f="new">+ Utwórz</button></div>
    ${draft ? editorHtml() : ''}
    ${starred.length ? groupCard({ id: 'star', name: 'Z gwiazdką', items: starred }) : ''}
    ${groups.filter(g => g.id !== draft?.id).map(groupCard).join('')}
    ${!draft && !groups.length ? '<p class="muted">Utwórz grupę i dodaj do niej przystanki, linie albo pojazdy, np. „Do pracy”.</p>' : ''}`;
}

function editorHtml() {
  const d = draft, count = t => d.items.filter(i => i.t === t).length;
  const search = { stop: 'Nazwa przystanku', line: 'Numer linii', veh: 'Numer taborowy, linia lub model' }[d.tab];
  return `<div class="group editor"><div class="ghead"><b class="grow">${d.id ? 'Edytuj grupę' : 'Utwórz grupę'}</b>
    <button data-f="cancel" aria-label="Anuluj">✕</button><button class="gadd" data-f="save" aria-label="Zapisz">✓</button></div>
    <input id="gname" maxlength="40" placeholder="Nazwa grupy" value="${esc(d.name)}">
    <div class="tabs">${KINDS.map(([k, n]) => `<button class="${d.tab === k ? 'on' : ''}" data-f="tab" data-id="${k}">${n} (${count(k)})</button>`).join('')}</div>
    <input id="gq" type="search" placeholder="${search}" value="${esc(d.q)}" ${d.tab === 'veh' && d.numeric ? 'inputmode="numeric"' : ''}>
    <div id="gres"></div>
    ${d.tab === 'veh' ? `<button class="gswitch" data-f="numeric">Klawiatura numeryczna <i class="${d.numeric ? 'on' : ''}"></i></button>
      <h3>Dodaj pojazd ręcznie</h3><div class="tabs">${['gda', 'gdy'].map(c => `<button class="${d.city === c ? 'on' : ''}" data-f="city" data-id="${c}">${cityLabel(c)}</button>`).join('')}</div>
      <div class="gman"><input id="gnum" inputmode="numeric" maxlength="6" placeholder="Nr taborowy" value="${esc(d.num)}"><button class="gadd" data-f="manual">Dodaj</button></div>` : ''}
    <h3>W grupie</h3>${d.items.filter(i => i.t === d.tab).map(i => favRow(i, true)).join('') || '<p class="muted">Jeszcze nic.</p>'}</div>`;
}

// Podpowiedzi pod polem wyszukiwania w edytorze.
async function groupResults() {
  const d = draft, box = $('gres');
  if (!d || !box) return;
  const q = plainText(d.q.trim()), has = new Set(d.items.map(itemKey));
  if (!q) { box.innerHTML = ''; return; }
  let found = [];
  if (d.tab === 'stop') {
    found = q.length < 2 ? [] : stops.filter(s => plainText(stopName(s)).includes(q)).map(s => [{ t: 'stop', id: s.stopId }, stopName(s), cityLabel(cityOf(s.stopId))]);
  } else if (d.tab === 'line') {
    let list;
    try { list = await getRoutes(); } catch (e) { console.error(e); box.innerHTML = '<p>Nie udało się pobrać listy linii.</p>'; return; }
    if (draft !== d || d.tab !== 'line' || $('gres') !== box || plainText(d.q.trim()) !== q) return;
    found = [...new Set(list.map(r => String(r.line).toUpperCase()))].filter(l => plainText(l).startsWith(q)).map(l => [{ t: 'line', line: l }, 'Linia ' + l, '']);
  } else {
    const running = vehicles.filter(v => plainText(v.code).includes(q) || plainText(v.line) === q || plainText(fleetOf(v) ? `${fleetOf(v).brand} ${fleetOf(v).model}` : '').includes(q));
    const seen = new Set(vehicles.filter(v => v.city === 'gda').map(v => v.code));
    found = running.map(v => [{ t: 'veh', city: v.city, code: v.code }, '#' + v.code, `${cityLabel(v.city)} · linia ${v.line}`])
      .concat(Object.entries(fleet).filter(([code, f]) => !seen.has(code) && (code.includes(q) || plainText(`${f.brand} ${f.model}`).includes(q)))
        .map(([code, f]) => [{ t: 'veh', city: 'gda', code }, '#' + code, `Gdańsk · ${f.brand} ${f.model}`]));
  }
  d.found = found.slice(0, 15).map(x => x[0]);
  box.innerHTML = found.slice(0, 15).map(([i, title, sub], n) => `<button class="fitem" data-f="add" data-id="${n}" ${has.has(itemKey(i)) ? 'disabled' : ''}>
    <span class="grow"><b>${esc(title)}</b> <small class="muted">${esc(sub)}</small></span><span>${has.has(itemKey(i)) ? '✓' : '+'}</span></button>`).join('') || '<p class="muted">Nic nie znaleziono.</p>';
}

// Odświeża zakładkę bez gubienia miejsca na liście.
function renderFavs() {
  if (tab !== 'favs') return;
  const y = $('page').scrollTop;
  $('page').innerHTML = favsHtml();
  $('page').scrollTop = y;
  groupResults();
}

function addItem(i) {
  if (i && !draft.items.some(x => itemKey(x) === itemKey(i))) draft.items.push(i);
}

function favClick({ f, id, key }) {
  const d = draft, g = groups.find(x => x.id === id);
  const edit = from => ({ id: from?.id || '', name: from?.name || '', items: from ? [...from.items] : [], tab: from?.items[0]?.t || 'stop', q: '', num: '', city: 'gda', numeric: false });
  if (f === 'new' && !d) draft = edit();
  if (f === 'edit' && g) { draft = edit(g); groupMenu = null; }
  if (f === 'cancel') draft = null;
  if (f === 'menu') groupMenu = groupMenu === id ? null : id;
  if (f === 'toggle') {
    if (id === 'star') save('starOpen', starOpen = !starOpen);
    else if (g) { g.open = !g.open; saveGroups(); }
  }
  if (f === 'fold') {
    const open = !(starOpen || groups.some(x => x.open));
    save('starOpen', starOpen = open);
    groups.forEach(x => x.open = open); saveGroups();
  }
  if (f === 'delete' && g && confirm(`Usunąć grupę „${g.name}”?`)) { groups = groups.filter(x => x !== g); groupMenu = null; saveGroups(); }
  if (d) {
    if (f === 'tab') { d.tab = id; d.q = ''; }
    if (f === 'city') d.city = id;
    if (f === 'numeric') d.numeric = !d.numeric;
    if (f === 'add') addItem(d.found?.[id]);
    if (f === 'drop') d.items = d.items.filter(i => itemKey(i) !== key);
    if (f === 'manual' && /^\d{1,6}$/.test(d.num.trim())) { addItem({ t: 'veh', city: d.city, code: d.num.trim() }); d.num = ''; }
    if (f === 'save') {
      const saved = { id: d.id || 'g' + Date.now(), name: d.name.trim() || `Grupa ${groups.length + 1}`, items: d.items, open: true };
      groups = d.id ? groups.map(x => x.id === d.id ? saved : x) : [...groups, saved];
      saveGroups(); draft = null;
    }
  }
  renderFavs();
}

$('page').addEventListener('input', e => {
  if (!draft) return;
  if (e.target.id === 'gname') draft.name = e.target.value;
  if (e.target.id === 'gnum') draft.num = e.target.value;
  if (e.target.id === 'gq') { draft.q = e.target.value; groupResults(); }
});
