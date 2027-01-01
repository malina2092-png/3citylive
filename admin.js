// Panel administratora: poprawki danych o pojazdach. Zapisują się na tym telefonie.
let fixCity = 'gda', fixCode = '', fixNote = '';

const FIX_TEXT = [['brand', 'Marka'], ['model', 'Model'], ['productionYear', 'Rok produkcji'], ['carrirer', 'Przewoźnik'],
  ['seats', 'Miejsca siedzące'], ['standingPlaces', 'Miejsca stojące'], ['length', 'Długość (m)']];
const FIX_KIT = [['airConditioning', 'Klimatyzacja'], ['wheelchairsRamp', 'Rampa'], ['usb', 'USB'], ['ticketMachine', 'Biletomat'], ['bikeHolders', 'Uchwyty na rowery']];
const cityName2 = c => c === 'gdy' ? 'Gdynia' : 'Gdańsk';

function fixForm() {
  if (!fixCode) return '<p class="muted">Wpisz numer pojazdu, który chcesz poprawić.</p>';
  const f = carOf(fixCity, fixCode) || {};
  return `<form id="fixform"><h3>${cityName2(fixCity)}, nr ${esc(fixCode)}</h3>
    ${FIX_TEXT.map(([k, n]) => `<label class="fixrow">${n}<input name="${k}" value="${esc(f[k] ?? (k === 'carrirer' ? f.carrier ?? '' : ''))}"></label>`).join('')}
    ${FIX_KIT.map(([k, n]) => `<label class="fixcheck"><input type="checkbox" name="${k}" ${f[k] === true || f[k] === 1 ? 'checked' : ''}> ${n}</label>`).join('')}
    <button class="primary" type="submit">Zapisz poprawki</button>
    ${fixes[`${fixCity}:${fixCode}`] ? '<button type="button" class="ghost" data-fixdel="1">Cofnij moje poprawki</button>' : ''}</form>`;
}

function fixList() {
  const keys = Object.keys(fixes).sort();
  if (!keys.length) return '';
  return `<h3>Poprawione pojazdy (${keys.length})</h3>${keys.map(k => {
    const [c, n] = k.split(':');
    return `<button class="row" data-fixopen="${esc(k)}"><span>${cityName2(c)}, nr ${esc(n)}</span><span>›</span></button>`;
  }).join('')}<button class="ghost" data-fixshare="1">Wyślij poprawki (żeby dodać je dla wszystkich)</button>`;
}

const fixBody = () => `${fixNote ? `<p><b>${esc(fixNote)}</b></p>` : ''}${fixForm()}${fixList()}`;
const showFix = () => { const box = $('fixbox'); if (box) box.innerHTML = fixBody(); };

pages.admin = () => back('Panel administratora') + `<h3>Pojazdy</h3>
  <p class="muted">Poprawki są widoczne na tym telefonie.</p>
  <div class="fixfind"><select id="fixcity"><option value="gda" ${fixCity === 'gda' ? 'selected' : ''}>Gdańsk</option><option value="gdy" ${fixCity === 'gdy' ? 'selected' : ''}>Gdynia</option></select>
  <input id="fixno" inputmode="numeric" placeholder="Numer pojazdu" value="${esc(fixCode)}"></div><div id="fixbox">${fixBody()}</div>`;

$('page').addEventListener('input', e => {
  if (e.target.id === 'fixno') fixCode = e.target.value.trim();
  else if (e.target.id === 'fixcity') fixCity = e.target.value;
  else return;
  fixNote = ''; showFix();
});

$('page').addEventListener('submit', e => {
  if (e.target.id !== 'fixform') return;
  e.preventDefault();
  // zapisujemy tylko to, co różni się od danych ZTM
  const base = (fixCity === 'gda' && fleet[fixCode]) || {}, changed = {};
  for (const [k] of FIX_TEXT) {
    const value = e.target.querySelector(`[name="${k}"]`).value.trim(), old = String(base[k] ?? (k === 'carrirer' ? base.carrier ?? '' : ''));
    if (value !== old) changed[k] = value;
  }
  for (const [k] of FIX_KIT) if (e.target.querySelector(`[name="${k}"]`).checked !== (base[k] === true || base[k] === 1)) changed[k] = e.target.querySelector(`[name="${k}"]`).checked;
  const key = `${fixCity}:${fixCode}`;
  if (Object.keys(changed).length) fixes[key] = changed; else delete fixes[key];
  save('fixes', fixes);
  fixNote = 'Zapisane ✓';
  showFix(); draw();
});

$('page').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.fixdel) { delete fixes[`${fixCity}:${fixCode}`]; save('fixes', fixes); fixNote = 'Przywrócone dane ZTM'; showFix(); draw(); }
  if (b.dataset.fixopen) { [fixCity, fixCode] = b.dataset.fixopen.split(':'); fixNote = ''; $('fixcity').value = fixCity; $('fixno').value = fixCode; showFix(); $('page').scrollTop = 0; }
  if (b.dataset.fixshare) {
    const text = 'Poprawki pojazdów: ' + JSON.stringify(fixes);
    const done = () => { fixNote = 'Skopiowane. Wklej to w rozmowie z Claude.'; showFix(); };
    if (navigator.share) navigator.share({ text }).catch(() => {});
    else navigator.clipboard?.writeText(text).then(done);
  }
});

// przycisk „Popraw dane” w karcie pojazdu
$('content').addEventListener('click', e => {
  const b = e.target.closest('button[data-fixcar]'); if (!b) return;
  [fixCity, fixCode] = b.dataset.fixcar.split(':'); fixNote = '';
  closePanel(); drawStops(); showTab('admin');
});
