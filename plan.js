// Zakładka Połączenia: skąd, dokąd, opcje i wyniki.
let trip = load('trip', { from: null, to: null });
const tripOpts = load('tripOpts', { transfers: 2, walk: 'normal' });
let tripWhen = { date: '', time: '' }, tripResult = null, tripError = '', tripBusy = false, tripOpen = null, tripToken = 0, tripMore = '', tripQuery = null;
const WALK = { slow: 'wolno', normal: 'normalnie', fast: 'szybko' };
const hhmm = m => `${String((Math.floor(m / 60) % 24 + 24) % 24).padStart(2, '0')}:${String((m % 60 + 60) % 60).padStart(2, '0')}`;
const nowTime = () => new Date().toLocaleTimeString('sv-SE', { timeZone: 'Europe/Warsaw' }).slice(0, 5);

// Przystanki o tej samej nazwie to jedna pozycja na liście.
const stopTitle = s => s.name.replace(/\s+\d\d$/, '');
function placeList(text) {
  const q = plainText(text.trim()), seen = new Map();
  if (q.length < 2) return [];
  for (const s of stops) {
    const name = stopTitle(s), k = plainText(name);
    if (k.includes(q) && !seen.has(k)) seen.set(k, { name, lat: s.lat, lon: s.lon });
  }
  return [...seen].sort(([a], [b]) => (b.startsWith(q) - a.startsWith(q)) || a.localeCompare(b, 'pl')).slice(0, 8).map(x => x[1]);
}

const tripField = (k, label) => `<div class="pfield"><input data-field="${k}" type="search" autocomplete="off" placeholder="${label}" value="${esc(trip[k]?.name || '')}">
  <button data-p="here" data-k="${k}" aria-label="Moje położenie">➤</button></div><div class="suggest" id="sug-${k}"></div>`;

function planPage() {
  return `<h2 class="big">Połączenia</h2>
    ${tripField('from', 'Skąd (przystanek)')}
    <div class="swapbar"><button data-p="swap" aria-label="Zamień kierunek">⇅</button></div>
    ${tripField('to', 'Dokąd (przystanek)')}
    <div class="popts">
      <label>Dzień<input type="date" data-when="date" value="${tripWhen.date || today()}" min="${today()}"></label>
      <label>Godzina<input type="time" data-when="time" value="${tripWhen.time || nowTime()}"></label>
      <button data-p="transfers">Przesiadki<b>${tripOpts.transfers === 0 ? 'bez' : 'do ' + tripOpts.transfers}</b></button>
      <button data-p="walk">Chodzę<b>${WALK[tripOpts.walk]}</b></button>
    </div>
    <button class="gosearch" data-p="search">Szukaj połączenia</button>
    <div id="results">${resultsHtml()}</div>`;
}

const legBadge = l => `<span class="badge ${typeClass(l.type)}">${typeIcon(l.type)} ${esc(l.line)}</span>`;
function journeyHtml(j, i) {
  const open = tripOpen === i, long = j.arr - j.dep;
  const day = j.dep >= 1440 ? '<span class="chip">następny dzień</span>' : j.dep < 0 ? '<span class="chip">poprzedni dzień</span>' : '';
  const walk = (min, text) => min ? `<div class="leg walk">🚶 ${min} min ${text}</div>` : '';
  const legs = () => walk(j.startWalk, 'do przystanku') + j.legs.map(l => l.walk !== undefined ? walk(l.walk, 'przejścia na przesiadkę')
    : `<div class="leg">${legBadge(l)} <span class="muted">kier. ${esc(l.head)}</span>
      <div><b>${hhmm(l.dep)}</b> ${esc(l.from)}</div>
      ${l.via.length ? `<details><summary>przystanki po drodze: ${l.via.length}</summary>${l.via.map(([n, t]) => `<div class="muted">${hhmm(t)} ${esc(n)}</div>`).join('')}</details>` : ''}
      <div><b>${hhmm(l.arr)}</b> ${esc(l.to)}</div></div>`).join('') + walk(j.endWalk, 'do celu');
  return `<div class="journey"><button data-p="open" data-i="${i}" aria-expanded="${open}">
      <span class="jtime"><b>${hhmm(j.dep)} → ${hhmm(j.arr)}</b><span>${long >= 60 ? Math.floor(long / 60) + ' h ' : ''}${long % 60} min</span></span>
      <span class="jlines">${j.legs.filter(l => l.line).map(legBadge).join(' › ')} ${day}</span>
      <span class="muted">${j.transfers ? 'przesiadki: ' + j.transfers : 'bez przesiadek'}</span></button>
    ${open ? legs() : ''}</div>`;
}

function resultsHtml() {
  if (tripBusy) return '<p class="muted">Szukam… pierwsze wyszukiwanie może potrwać około minuty.</p>';
  if (tripError) return `<p>${esc(tripError)}</p>`;
  if (!tripResult) return '';
  const missing = tripResult.missing?.length ? `<p class="muted">Brak teraz rozkładu: ${esc(tripResult.missing.join(', '))}. Wyniki są niepełne.</p>` : '';
  const more = (k, text) => tripResult.journeys.length ? `<button class="ghost more" data-p="${k}" ${tripMore ? 'disabled' : ''}>${tripMore === k ? 'Szukam…' : text}</button>` : '';
  return missing + more('earlier', '↑ Wcześniejsze połączenia') + (tripResult.journeys.map(journeyHtml).join('') || '<p>Nie znaleziono połączenia. Spróbuj innej godziny albo więcej przesiadek.</p>') +
    more('later', '↓ Późniejsze połączenia') + (tripResult.journeys.length ? '<p class="muted">Godziny według rozkładu, bez opóźnień.</p>' : '');
}
const showResults = () => { const box = $('results'); if (box) box.innerHTML = resultsHtml(); };

async function findTrip() {
  tripError = ''; tripOpen = null;
  if (!trip.from || !trip.to) { tripError = 'Wybierz z listy, skąd i dokąd chcesz jechać.'; tripResult = null; return showResults(); }
  const mine = ++tripToken;
  tripBusy = true; tripMore = ''; tripResult = null; showResults();
  const at = p => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`, stopName = p => p.here ? '' : p.name;
  const date = tripWhen.date || today();
  tripQuery = { from: at(trip.from), fromName: stopName(trip.from), to: at(trip.to), toName: stopName(trip.to), ...tripOpts };
  try {
    const data = await askPlan(date, tripWhen.time || nowTime());
    if (mine !== tripToken) return;
    tripResult = { ...data, date };
  } catch (e) {
    console.error(e);
    if (mine !== tripToken) return;
    tripError = 'Nie udało się wyszukać. Spróbuj za chwilę.';
  }
  tripBusy = false; showResults();
}

async function askPlan(date, time) {
  const r = await fetch('api/gda-plan?' + new URLSearchParams({ ...tripQuery, date, time }), { signal: AbortSignal.timeout?.(120000) });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// Godziny w wynikach to minuty od północy pierwszego wyszukanego dnia (mogą wyjść poza dobę).
const journeyKey = j => j.legs.filter(l => l.line).map(l => l.line + '@' + l.dep).join('>');
async function moreTrips(way) {
  const list = tripResult?.journeys;
  if (tripMore || !list?.length) return;
  const later = way === 'later', edge = later ? list.at(-1).dep + 1 : list[0].dep - 60;
  const days = Math.floor(edge / 1440), date = new Date(Date.parse(tripResult.date + 'T12:00:00Z') + days * 86400e3).toISOString().slice(0, 10);
  const mine = tripToken, openKey = tripOpen === null ? null : journeyKey(list[tripOpen]);
  tripMore = way; showResults();
  try {
    const data = await askPlan(date, hhmm(edge));
    if (mine !== tripToken) return;
    const shift = days * 1440, seen = new Set(list.map(journeyKey));
    for (const j of data.journeys) {
      j.dep += shift; j.arr += shift;
      for (const l of j.legs) if (l.line) { l.dep += shift; l.arr += shift; l.via.forEach(v => v[1] += shift); }
      // wcześniejsze: tylko te, które naprawdę ruszają przed dotychczas pierwszym
      if (!seen.has(journeyKey(j)) && (later || j.dep < list[0].dep)) list.push(j);
    }
    list.sort((a, b) => a.dep - b.dep || a.arr - b.arr);
  } catch (e) {
    console.error(e);
    if (mine === tripToken) $('status').textContent = 'Nie udało się pobrać kolejnych połączeń';
  }
  if (mine !== tripToken) return;
  tripOpen = openKey === null ? null : list.findIndex(j => journeyKey(j) === openKey);
  tripMore = ''; showResults();
}

const redrawPlan = () => { $('page').innerHTML = planPage(); };
function setPlace(k, place) { trip[k] = place; save('trip', trip); }

function planClick(d) {
  if (d.p === 'swap') { [trip.from, trip.to] = [trip.to, trip.from]; save('trip', trip); return redrawPlan(); }
  if (d.p === 'transfers') { tripOpts.transfers = (tripOpts.transfers + 1) % 4; save('tripOpts', tripOpts); return redrawPlan(); }
  if (d.p === 'walk') { tripOpts.walk = { slow: 'normal', normal: 'fast', fast: 'slow' }[tripOpts.walk]; save('tripOpts', tripOpts); return redrawPlan(); }
  if (d.p === 'open') { tripOpen = tripOpen === Number(d.i) ? null : Number(d.i); return showResults(); }
  if (d.p === 'search') return findTrip();
  if (d.p === 'earlier' || d.p === 'later') return moreTrips(d.p);
  if (d.p === 'pick') { setPlace(d.k, placeList(d.q)[Number(d.i)] || trip[d.k]); return redrawPlan(); }
  if (d.p === 'here') navigator.geolocation.getCurrentPosition(
    g => { setPlace(d.k, { name: 'Moje położenie', here: true, lat: g.coords.latitude, lon: g.coords.longitude }); if (tab === 'plan') redrawPlan(); },
    () => { tripError = 'Nie udało się ustalić lokalizacji.'; showResults(); }, { timeout: 10000 });
}

pages.plan = () => { fetch('api/gda-plan?warm=1').catch(console.error); return planPage(); };
$('page').addEventListener('input', e => {
  const d = e.target.dataset;
  if (d.when) tripWhen[d.when] = e.target.value;
  if (!d.field) return;
  setPlace(d.field, null);
  $('sug-' + d.field).innerHTML = placeList(e.target.value).map((p, i) =>
    `<button data-p="pick" data-k="${d.field}" data-i="${i}" data-q="${esc(e.target.value)}">${esc(p.name)}</button>`).join('');
});
