// Rozkłady brygadowe: dowolny dzień i wyszukiwarka (linia albo linia-brygada). Tylko ZTM Gdańsk.
let brigQuery = '', brigDate = '', brigOpen = null, brigData = null, brigToken = 0, brigTimer;

const lineKey = s => String(s).toUpperCase().replace(/^0+(?=.)/, '');
// "8", "008-01", "8/1", "N1 2" → linia i opcjonalnie numer brygady
function parseBrig(text) {
  const m = text.trim().toUpperCase().match(/^([A-Z]*\d+[A-Z]?|[A-Z]+)(?:\s*[-\/ ]\s*(\d+))?$/);
  return m && { line: lineKey(m[1]), no: m[2] === undefined ? null : Number(m[2]) };
}

function brigPage() {
  return back('Rozkład brygad') + `<input id="bq" type="search" autocomplete="off" placeholder="Linia lub brygada, np. 8 albo 8-01" value="${esc(brigQuery)}">
    <label class="bdate">Dzień rozkładu<input type="date" id="bd" value="${brigDate || today()}"></label><div id="bres">${brigResults()}</div>`;
}

function onRoad() {
  const list = vehicles.filter(v => inCity(v) && brigadeNo(v) && v.tripId)
    .sort((x, y) => byLine(x, y) || String(x.service).localeCompare(String(y.service), 'pl', { numeric: true }));
  return '<h3>Teraz na trasie</h3>' + (list.map(v => vehicleCard(v, '<span>›</span>', 'data-brig="1"')).join('') || '<p>Brak kursujących brygad.</p>');
}

function brigResults() {
  if (!brigQuery.trim()) return '<p class="muted">Wpisz linię, aby zobaczyć wszystkie jej brygady w wybranym dniu.</p>' + onRoad();
  const d = brigData;
  if (!d) return '<p class="muted">Szukam…</p>';
  if (d.error) return `<p>${esc(d.error)}</p>`;
  if (!d.list.length) return '<p>Brak takiej brygady w tym dniu.</p>';
  return `<p class="muted">Linia ${esc(d.line)}, ${esc(d.date)}. Widać kursy brygad na tej linii.</p>` + d.list.map((b, i) => {
    const open = brigOpen === b.name;
    const car = (d.date === today() || d.date === addDays(today(), -1)) && vehicles.find(v => v.city === 'gda' && v.service === b.name);
    const courses = open ? (car ? `<button class="card" data-veh="${esc(car.key)}">Teraz na trasie: nr ${esc(car.code)} ›</button>` : '') +
      b.runs.map((run, k) => `<button class="leg brun" data-b="course" data-i="${i}" data-k="${k}">
        <b>${clock(mins(run[0].departureTime))}–${clock(mins(run.at(-1).arrivalTime))}</b><br><span class="muted">${esc(stopName(stopById[run[0].stopId]))} → ${esc(stopName(stopById[run.at(-1).stopId]))}</span></button>`).join('') : '';
    return `<div class="journey"><button data-b="open" data-name="${esc(b.name)}" aria-expanded="${open}">
      <span class="jtime"><b>${esc(b.name)}</b><span>${clock(mins(b.runs[0][0].departureTime))}–${clock(mins(b.runs.at(-1).at(-1).arrivalTime))}</span></span>
      <span class="muted">kursów: ${b.runs.length}</span></button>${courses}</div>`;
  }).join('');
}
const showBrig = () => { const box = $('bres'); if (box) box.innerHTML = brigResults(); };

async function findBrig() {
  const mine = ++brigToken, q = parseBrig(brigQuery), // po północy trwa jeszcze noc z poprzedniego dnia
    date = brigDate || (q?.line.startsWith('N') && Number(hm(Date.now()).slice(0, 2)) < 5 ? addDays(today(), -1) : today());
  brigData = null; showBrig();
  if (!brigQuery.trim()) return;
  let data;
  try {
    if (!q) data = { error: 'Wpisz numer linii, np. 8, albo linię i brygadę, np. 8-01.' };
    else {
      const all = (await getRoutes()).filter(r => lineKey(r.line) === q.line), route = all.find(r => (r.city || 'gda') === 'gda');
      if (!route) data = { error: all.length ? 'Brygady są tylko dla linii ZTM Gdańsk.' : 'Nie ma takiej linii.' };
      else {
        const groups = new Map();
        for (const id of route.ids) for (const run of splitRuns(await brigadeTimes(id, date))) {
          const rows = served(run), name = run[0].busServiceName;
          if (rows.length < 2 || !name) continue;
          if (!groups.has(name)) groups.set(name, []);
          groups.get(name).push(Object.assign(rows, { routeId: id }));
        }
        // przy szukaniu konkretnej brygady liczy się też przedrostek z numerem linii
        const list = [...groups].map(([name, runs]) => ({ name, runs: runs.sort((a, b) => mins(a[0].departureTime) - mins(b[0].departureTime)) }))
          .filter(b => { if (q.no === null) return true; return parseInt(b.name.split('-')[1], 10) === q.no; })
          .sort((a, b) => a.name.localeCompare(b.name, 'pl', { numeric: true }));
        data = { line: route.line, type: route.type, date, list };
        if (q.no !== null && list.length === 1) brigOpen = list[0].name;
      }
    }
  } catch (e) { console.error(e); data = { error: 'Nie udało się pobrać rozkładu na ten dzień.' }; }
  if (mine !== brigToken) return;
  brigData = data; showBrig();
}

function brigClick(d) {
  if (d.b === 'open') { brigOpen = brigOpen === d.name ? null : d.name; return showBrig(); }
  const b = brigData?.list?.[d.i], run = b?.runs[d.k];
  if (run) showTab('map'), openCourse({ run, line: brigData.line, type: brigData.type, routeId: run.routeId, date: brigData.date, brigade: b.name,
    back: () => { closePanel(); showTab('brigades'); } });
}

pages.brigades = brigPage;
$('page').addEventListener('input', e => {
  if (e.target.id === 'bq') brigQuery = e.target.value;
  else if (e.target.id === 'bd') brigDate = e.target.value;
  else return;
  brigOpen = null; brigData = null; brigToken++; showBrig();
  clearTimeout(brigTimer); brigTimer = setTimeout(findBrig, 600);
});
