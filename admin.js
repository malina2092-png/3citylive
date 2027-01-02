// Konta oraz panele: administratora (użytkownicy i pojazdy) i moderatora (pojazdy).
let account = load('account', null); // { token, name, role }
let fixCity = 'gda', fixCode = '', fixNote = '', panel = 'home', users = null, userNote = '', authNote = '';

const ROLE_NAMES = { user: 'użytkownik', mod: 'moderator', admin: 'administrator' };
const canFix = () => account?.role === 'mod' || account?.role === 'admin';

async function call(path, body) {
  const res = await fetch('api/' + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: { ...account && { Authorization: 'Bearer ' + account.token }, ...body && { 'Content-Type': 'application/json' } },
    ...body && { body: JSON.stringify(body) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && account && path !== 'auth/login') setAccount(null);
  if (!res.ok) throw new Error(data.error || 'Serwer nie odpowiada');
  return data;
}
function setAccount(a) { account = a; save('account', a); users = null; panel = 'home'; fixNote = userNote = ''; }

// poprawki pojazdów są wspólne; kopia w telefonie, żeby były od razu po otwarciu
async function loadFixes() {
  try { fixes = (await call('fixes')).fixes; save('sharedFixes', fixes); draw(); }
  catch (e) { console.error(e); }
}
async function startAccounts() {
  loadFixes();
  if (!account) return;
  try { const { user } = await call('auth/me'); account = { ...account, ...user }; save('account', account); }
  catch (e) { console.error(e); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadFixes(); });

const FIX_TEXT = [['brand', 'Marka'], ['model', 'Model'], ['productionYear', 'Rok produkcji'], ['carrirer', 'Przewoźnik'],
  ['seats', 'Miejsca siedzące'], ['standingPlaces', 'Miejsca stojące'], ['length', 'Długość (m)']];
const FIX_KIT = [['airConditioning', 'Klimatyzacja'], ['wheelchairsRamp', 'Rampa'], ['usb', 'USB'], ['ticketMachine', 'Biletomat'], ['bikeHolders', 'Uchwyty na rowery']];
const cityName2 = c => c === 'gdy' ? 'Gdynia' : 'Gdańsk';
const note = text => text ? `<p><b>${esc(text)}</b></p>` : '';

function fixForm() {
  if (!fixCode) return '<p class="muted">Wpisz numer pojazdu, który chcesz poprawić.</p>';
  const f = carOf(fixCity, fixCode) || {};
  return `<form id="fixform"><h3>${cityName2(fixCity)}, nr ${esc(fixCode)}</h3>
    ${FIX_TEXT.map(([k, n]) => `<label class="fixrow">${n}<input name="${k}" maxlength="80" value="${esc(f[k] ?? (k === 'carrirer' ? f.carrier ?? '' : ''))}"></label>`).join('')}
    ${FIX_KIT.map(([k, n]) => `<label class="fixcheck"><input type="checkbox" name="${k}" ${f[k] === true || f[k] === 1 ? 'checked' : ''}> ${n}</label>`).join('')}
    <button class="primary" type="submit">Zapisz dla wszystkich</button>
    ${fixes[`${fixCity}:${fixCode}`] ? '<button type="button" class="ghost" data-fixdel="1">Przywróć dane ZTM</button>' : ''}</form>`;
}
function fixList() {
  const keys = Object.keys(fixes).sort();
  // poprawki zapisane wcześniej tylko w tym telefonie można przenieść na serwer
  const old = Object.keys(load('fixes', {})).length;
  return (old ? `<button class="ghost" data-fixold="1">Przenieś poprawki z tego telefonu (${old})</button>` : '') +
    (keys.length ? `<h3>Poprawione pojazdy (${keys.length})</h3>${keys.map(k => {
      const [c, n] = k.split(':');
      return `<button class="row" data-fixopen="${esc(k)}"><span>${cityName2(c)}, nr ${esc(n)}</span><span>›</span></button>`;
    }).join('')}` : '');
}
const fixBody = () => note(fixNote) + fixForm() + fixList();
const showFix = () => { const box = $('fixbox'); if (box) box.innerHTML = fixBody(); };
const fixPage = () => `<h3>Poprawianie pojazdów</h3>
  <div class="fixfind"><select id="fixcity"><option value="gda" ${fixCity === 'gda' ? 'selected' : ''}>Gdańsk</option><option value="gdy" ${fixCity === 'gdy' ? 'selected' : ''}>Gdynia</option></select>
  <input id="fixno" inputmode="numeric" placeholder="Numer pojazdu" value="${esc(fixCode)}"></div><div id="fixbox">${fixBody()}</div>`;

async function saveFix(key, data, done) {
  try { await call('fixes', { key, data }); await loadFixes(); fixNote = done; }
  catch (e) { fixNote = e.message; }
  showFix();
}

function usersBody() {
  if (!users) return note(userNote) || '<p class="muted">Ładowanie…</p>';
  return note(userNote) + `<p class="muted">Kont: ${users.length}</p>` + users.map(u => {
    const locked = u.name === 'admin' || u.name === account.name;
    return `<div class="user"><b>${esc(u.name)}</b>${locked ? `<span class="muted">${ROLE_NAMES[u.role]}</span>` :
      `<select data-role="${u.id}">${Object.entries(ROLE_NAMES).map(([r, n]) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <button class="ghost" data-userdel="${u.id}" data-name="${esc(u.name)}">Usuń</button>`}</div>`;
  }).join('');
}
const showUsers = () => { const box = $('users'); if (box) box.innerHTML = usersBody(); };
async function loadUsers() {
  try { users = (await call('users')).users; }
  catch (e) { userNote = e.message; }
  showUsers();
}

function accountPage() {
  if (account) return `<p>Zalogowana osoba: <b>${esc(account.name)}</b><br>Rola: ${ROLE_NAMES[account.role]}</p>
    <button class="ghost" data-logout="1">Wyloguj</button>`;
  return `${note(authNote)}<form id="authform">
    <label class="fixrow">Nazwa użytkownika<input name="name" autocomplete="username" autocapitalize="none" maxlength="20" required></label>
    <label class="fixrow">Hasło<input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
    <button class="primary" type="submit" name="do" value="login">Zaloguj</button>
    <button class="ghost" type="submit" name="do" value="register">Załóż nowe konto</button></form>
    <p class="muted">Hasło musi mieć co najmniej 8 znaków. Nie używaj hasła z poczty ani banku.</p>`;
}

pages.account = () => back('Konto') + accountPage();
pages.admin = () => {
  if (account?.role !== 'admin') return back('Panel administratora') + '<p>Brak uprawnień.</p>';
  if (panel === 'users') { loadUsers(); return back('Panel administratora') + `<button class="ghost" data-panel="home">‹ Panel</button><h3>Spis użytkowników</h3><div id="users">${usersBody()}</div>`; }
  if (panel === 'fix') return back('Panel administratora') + '<button class="ghost" data-panel="home">‹ Panel</button>' + fixPage();
  return back('Panel administratora') + `<button class="row" data-panel="users"><span>👥 Spis użytkowników</span><span>›</span></button>
    <button class="row" data-panel="fix"><span>🚌 Poprawianie pojazdów</span><span>›</span></button>`;
};
pages.mod = () => back('Panel moderatora') + (canFix() ? fixPage() : '<p>Brak uprawnień.</p>');

$('page').addEventListener('input', e => {
  if (e.target.id === 'fixno') fixCode = e.target.value.trim();
  else if (e.target.id === 'fixcity') fixCity = e.target.value;
  else return;
  fixNote = ''; showFix();
});

$('page').addEventListener('change', async e => {
  const id = e.target.dataset.role;
  if (!id) return;
  try { await call('users/role', { id: Number(id), role: e.target.value }); userNote = 'Zapisane ✓'; }
  catch (err) { userNote = err.message; }
  loadUsers();
});

$('page').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, field = k => form.querySelector(`[name="${k}"]`);
  if (form.id === 'authform') {
    const how = e.submitter?.value === 'register' ? 'register' : 'login';
    try {
      const d = await call('auth/' + how, { name: field('name').value, password: field('password').value });
      setAccount({ token: d.token, ...d.user }); authNote = '';
      showTab('menu');
    } catch (err) { authNote = err.message; const name = field('name').value; showTab('account').then(() => { const i = $('page').querySelector('[name="name"]'); if (i) i.value = name; }); }
    return;
  }
  if (form.id !== 'fixform') return;
  // zapisujemy tylko to, co różni się od danych ZTM
  const base = (fixCity === 'gda' && fleet[fixCode]) || {}, changed = {};
  for (const [k] of FIX_TEXT) {
    const value = field(k).value.trim(), old = String(base[k] ?? (k === 'carrirer' ? base.carrier ?? '' : ''));
    if (value !== old) changed[k] = value;
  }
  for (const [k] of FIX_KIT) if (field(k).checked !== (base[k] === true || base[k] === 1)) changed[k] = field(k).checked;
  saveFix(`${fixCity}:${fixCode}`, changed, 'Zapisane ✓ Widzą to wszyscy.');
});

$('page').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.panel) { panel = b.dataset.panel; userNote = fixNote = ''; showTab('admin'); }
  if (b.dataset.logout) { try { await call('auth/logout', {}); } catch (err) { console.error(err); } setAccount(null); showTab('account'); }
  if (b.dataset.userdel && confirm(`Usunąć konto ${b.dataset.name}?`)) {
    try { await call('users/delete', { id: Number(b.dataset.userdel) }); userNote = 'Konto usunięte'; }
    catch (err) { userNote = err.message; }
    loadUsers();
  }
  if (b.dataset.fixdel) saveFix(`${fixCity}:${fixCode}`, {}, 'Przywrócone dane ZTM');
  if (b.dataset.fixopen) { [fixCity, fixCode] = b.dataset.fixopen.split(':'); fixNote = ''; $('fixcity').value = fixCity; $('fixno').value = fixCode; showFix(); $('page').scrollTop = 0; }
  if (b.dataset.fixold) {
    const old = load('fixes', {});
    try {
      for (const [key, data] of Object.entries(old)) { await call('fixes', { key, data }); delete old[key]; save('fixes', old); }
      fixNote = 'Przeniesione ✓';
    } catch (err) { fixNote = err.message; }
    await loadFixes(); showFix();
  }
});

// przycisk „Popraw dane” w karcie pojazdu
$('content').addEventListener('click', e => {
  const b = e.target.closest('button[data-fixcar]'); if (!b || !canFix()) return;
  [fixCity, fixCode] = b.dataset.fixcar.split(':'); fixNote = '';
  closePanel(); drawStops(); panel = 'fix';
  showTab(account.role === 'admin' ? 'admin' : 'mod');
});

startAccounts();
