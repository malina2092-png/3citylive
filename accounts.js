// Konta, role i poprawki pojazdów. Dane trzymamy w bazie Postgres (DATABASE_URL).
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const ADMIN = 'admin'; // konto właścicielki: hasłem jest zmienna ADMIN_PASSWORD
const ROLES = ['user', 'mod', 'admin'];
const TEXT = ['brand', 'model', 'productionYear', 'carrirer', 'seats', 'standingPlaces', 'length'];
const FLAGS = ['airConditioning', 'wheelchairsRamp', 'usb', 'ticketMachine', 'bikeHolders'];
const SESSION_DAYS = 90;

let pool = null, ready = null;
function db() {
  if (!process.env.DATABASE_URL) throw fail(503, 'Konta nie są jeszcze włączone');
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: process.env.DATABASE_URL.trim(), max: 3, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 });
    pool.on('error', e => console.error('baza', e.message));
  }
  ready ||= pool.query(`
    create table if not exists users (id serial primary key, name text not null, pass text not null, role text not null default 'user', created timestamptz not null default now());
    create unique index if not exists users_name on users (lower(name));
    create table if not exists sessions (token text primary key, user_id int not null references users(id) on delete cascade, expires timestamptz not null);
    create table if not exists fixes (key text primary key, data jsonb not null, author text, updated timestamptz not null default now());
  `).catch(e => { ready = null; throw e; });
  return ready.then(() => pool);
}
const query = async (sql, params) => (await (await db()).query(sql, params)).rows;

const fail = (status, message) => Object.assign(new Error(message), { status });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hash = async (password, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const verify = async (password, stored) => same(await hash(password, stored.split(':')[0]), stored);

// ograniczenie zgadywania haseł: liczniki w pamięci, zerują się po kwadransie
const tries = new Map();
function limit(key, max) {
  const now = Date.now(), t = tries.get(key);
  if (!t || now - t.at > 900e3) { if (tries.size > 5000) tries.clear(); tries.set(key, { at: now, n: 1 }); return; }
  if (++t.n > max) throw fail(429, 'Za dużo prób, spróbuj za 15 minut');
}

async function session(user) {
  const token = crypto.randomBytes(32).toString('hex');
  await query('delete from sessions where expires < now()');
  await query(`insert into sessions (token, user_id, expires) values ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha(token), user.id]);
  return { token, user: { name: user.name, role: user.role } };
}
async function current(req) {
  const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '')?.[1];
  if (!token) throw fail(401, 'Zaloguj się');
  const [user] = await query('select u.id, u.name, u.role, s.token from sessions s join users u on u.id = s.user_id where s.token = $1 and s.expires > now()', [sha(token)]);
  if (!user) throw fail(401, 'Zaloguj się ponownie');
  return user;
}
async function need(req, ...roles) {
  const user = await current(req);
  if (!roles.includes(user.role)) throw fail(403, 'Brak uprawnień');
  return user;
}

function credentials(body) {
  const name = String(body.name ?? '').trim(), password = String(body.password ?? '');
  if (!/^[\p{L}\p{N}_.-]{3,20}$/u.test(name)) throw fail(400, 'Nazwa: 3–20 znaków, litery, cyfry, kropka, myślnik');
  if (password.length < 8 || password.length > 200) throw fail(400, 'Hasło musi mieć co najmniej 8 znaków');
  return { name, password };
}

function cleanFix(data) {
  const out = {};
  for (const k of TEXT) if (typeof data?.[k] === 'string') {
    const value = data[k].trim();
    if (value.length > 80 || /[<>]/.test(value)) throw fail(400, 'Za długi lub niedozwolony tekst');
    out[k] = value;
  }
  for (const k of FLAGS) if (typeof data?.[k] === 'boolean') out[k] = data[k];
  return out;
}

const routes = {
  'POST auth/register': async (req, body, ip) => {
    const { name, password } = credentials(body);
    limit('reg|' + ip, 5); limit('reg', 60);
    if (name.toLowerCase() === ADMIN) throw fail(409, 'Ta nazwa jest zajęta');
    const [user] = await query('insert into users (name, pass) values ($1, $2) on conflict (lower(name)) do nothing returning id, name, role', [name, await hash(password)]);
    if (!user) throw fail(409, 'Ta nazwa jest zajęta');
    return session(user);
  },
  'POST auth/login': async (req, body, ip) => {
    const name = String(body.name ?? '').trim().slice(0, 40), password = String(body.password ?? '').slice(0, 200);
    limit(`log|${ip}|${name.toLowerCase()}`, 10); limit('log', 200);
    const wrong = fail(401, 'Zła nazwa lub hasło');
    if (name.toLowerCase() === ADMIN) {
      const secret = process.env.ADMIN_PASSWORD;
      if (!secret || !same(password, secret)) throw wrong;
      // właścicielka nie ma hasła w bazie, liczy się tylko zmienna na serwerze
      const [user] = await query(`insert into users (name, pass, role) values ($1, '-', 'admin') on conflict (lower(name)) do update set role = 'admin' returning id, name, role`, [ADMIN]);
      return session(user);
    }
    const [user] = await query('select * from users where lower(name) = lower($1)', [name]);
    if (!user || !await verify(password, user.pass)) throw wrong;
    return session(user);
  },
  'GET auth/me': async req => { const { name, role } = await current(req); return { user: { name, role } }; },
  'POST auth/logout': async req => { const user = await current(req); await query('delete from sessions where token = $1', [user.token]); return {}; },
  'GET users': async req => {
    await need(req, 'admin');
    return { users: await query('select id, name, role from users order by lower(name)') };
  },
  'POST users/role': async (req, body) => {
    const me = await need(req, 'admin');
    if (!ROLES.includes(body.role)) throw fail(400, 'Nieznana rola');
    const done = await query('update users set role = $1 where id = $2 and id <> $3 and lower(name) <> $4 returning id', [body.role, Number(body.id) | 0, me.id, ADMIN]);
    if (!done.length) throw fail(400, 'Tego konta nie można zmienić');
    return {};
  },
  'POST users/delete': async (req, body) => {
    const me = await need(req, 'admin');
    const done = await query('delete from users where id = $1 and id <> $2 and lower(name) <> $3 returning id', [Number(body.id) | 0, me.id, ADMIN]);
    if (!done.length) throw fail(400, 'Tego konta nie można usunąć');
    return {};
  },
  'GET fixes': async () => {
    if (!process.env.DATABASE_URL) return { fixes: {} };
    return { fixes: Object.fromEntries((await query('select key, data from fixes')).map(r => [r.key, r.data])) };
  },
  'POST fixes': async (req, body) => {
    const me = await need(req, 'mod', 'admin'), key = String(body.key ?? '');
    if (!/^(gda|gdy):\d{1,6}$/.test(key)) throw fail(400, 'Zły numer pojazdu');
    const data = cleanFix(body.data);
    if (Object.keys(data).length)
      await query('insert into fixes (key, data, author) values ($1, $2, $3) on conflict (key) do update set data = $2, author = $3, updated = now()', [key, JSON.stringify(data), me.name]);
    else await query('delete from fixes where key = $1', [key]);
    return {};
  },
};

function read(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', chunk => { text += chunk; if (text.length > 10000) { reject(fail(413, 'Za dużo danych')); req.destroy(); } });
    req.on('end', () => { try { resolve(text ? JSON.parse(text) : {}); } catch { reject(fail(400, 'Złe dane')); } });
    req.on('error', reject);
  });
}

// zwraca true, gdy adres należy do kont
async function handle(req, res, path) {
  const route = routes[`${req.method} ${path}`];
  if (!route) return false;
  let status = 200, out;
  try {
    // Render dopisuje adres klienta na końcu listy, początek może podać każdy
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').at(-1).trim();
    out = await route(req, req.method === 'POST' ? await read(req) : {}, ip);
  } catch (e) {
    status = e.status || 502;
    if (!e.status) console.error('konta', e.message);
    out = { error: e.status ? e.message : 'Baza nie odpowiada' };
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(out));
  return true;
}

async function check() {
  console.log('konta: DATABASE_URL', process.env.DATABASE_URL ? 'jest' : 'brak', '| ADMIN_PASSWORD', process.env.ADMIN_PASSWORD ? 'jest' : 'brak');
  if (!process.env.DATABASE_URL) return;
  const [{ count }] = await query('select count(*) from users');
  console.log('konta: baza działa, użytkowników', count);
}

module.exports = { handle, check };
