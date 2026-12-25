import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.js';

let app, base;
before(async () => {
  app = createApp();
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app.server.close(); app.server.closeAllConnections(); });

function client() {
  let cookie = '';
  const call = async (method, path, body, headers = { 'content-type': 'application/json' }) => {
    const r = await fetch(base + path, { method, headers: { ...headers, cookie }, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) { call.setCookie = set; cookie = set.split(';')[0]; }
    return { status: r.status, body: await r.json() };
  };
  return call;
}
const PW = 'correct horse';
const join = async name => {
  const c = client();
  const r = await c('POST', '/api/signup', { email: `${name}@example.com`, username: name, password: PW });
  assert.equal(r.status, 200, r.body.error);
  return c;
};
const uuid = () => crypto.randomUUID();
const game = extra => ({ title: 'Celeste', platform: 'PC', status: 'playing', started: '2026-01-05', finished: '', rating: 0, review: '', added: '2026-01-05', ...extra });

test('signup stores a hash, never the password, and sets a protected cookie', async () => {
  const c = await join('alice');
  assert.match(c.setCookie, /HttpOnly; SameSite=Lax/);
  const row = app.db.prepare("SELECT * FROM users WHERE username = 'alice'").get();
  assert.ok(!JSON.stringify(row).includes(PW));
  const me = (await c('GET', '/api/me')).body;
  assert.equal(me.user.email, 'alice@example.com');
  assert.ok(!('password_hash' in me.user));
});

test('signup rejects duplicates and bad input', async () => {
  await join('dupe');
  const c = client(), go = b => c('POST', '/api/signup', { email: 'new@example.com', username: 'fresh', password: PW, ...b });
  assert.equal((await go({ email: 'DUPE@example.com' })).status, 409);
  assert.equal((await go({ username: 'DuPe' })).status, 409);
  assert.equal((await go({ email: 'nope' })).status, 400);
  assert.equal((await go({ username: 'a@b.co' })).status, 400);
  assert.equal((await go({ password: 'short' })).status, 400);
});

test('login works with username or email; logout ends the session', async () => {
  await join('bob');
  for (const login of ['BOB', 'bob@example.com']) assert.equal((await client()('POST', '/api/login', { login, password: PW })).status, 200);
  const c = client();
  assert.equal((await c('POST', '/api/login', { login: 'bob', password: 'wrong pass' })).status, 401);
  assert.equal((await c('GET', '/api/me')).status, 401);
  await c('POST', '/api/login', { login: 'bob', password: PW });
  const old = c.setCookie.split(';')[0];
  await c('POST', '/api/logout', {});
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: old } })).status, 401);
});

test('repeated wrong passwords are blocked', async () => {
  await join('carol');
  const c = client(), codes = [];
  for (let i = 0; i < 11; i++) codes.push((await c('POST', '/api/login', { login: 'carol', password: 'wrong' })).status);
  assert.deepEqual([codes[9], codes[10]], [401, 429]);
});

test('games, favorite, review and history are saved', async () => {
  const c = await join('dana'), id = uuid();
  await c('PUT', '/api/games/' + id, game());
  await c('PUT', '/api/games/' + id, game({ status: 'completed', finished: '2026-02-01', rating: 5, review: 'Superb' }));
  assert.equal((await c('PUT', '/api/favorite', { id })).status, 200);
  const me = (await c('GET', '/api/me')).body;
  assert.equal(me.user.favorite, id);
  assert.equal(me.games[0].review, 'Superb');
  assert.equal(me.games[0].finished, '2026-02-01');
  await c('DELETE', '/api/games/' + id, {});
  assert.equal((await c('GET', '/api/me')).body.user.favorite, null);
  assert.deepEqual((await c('GET', '/api/history')).body.map(h => h.action), ['deleted', 'reviewed', 'completed', 'added']);
});

test('bad game data is rejected', async () => {
  const c = await join('erin');
  for (const bad of [{ title: ' ' }, { status: 'x' }, { rating: 6 }, { status: 'completed' }, { started: '2026-02-30' }, { started: '2999-01-01' },
    { status: 'completed', finished: '2026-01-01' }]) assert.equal((await c('PUT', '/api/games/' + uuid(), game(bad))).status, 400, JSON.stringify(bad));
});

test('one account cannot see or change another’s games', async () => {
  const a = await join('frank'), b = await join('grace'), id = uuid();
  await a('PUT', '/api/games/' + id, game());
  assert.equal((await b('PUT', '/api/games/' + id, game({ title: 'Hacked' }))).status, 404);
  assert.equal((await b('PUT', '/api/favorite', { id })).status, 404);
  await b('DELETE', '/api/games/' + id, {});
  assert.deepEqual((await b('GET', '/api/me')).body.games, []);
  assert.equal((await a('GET', '/api/me')).body.games[0].title, 'Celeste');
});

test('changing the password signs out other devices', async () => {
  const c = await join('heidi'), other = client();
  await other('POST', '/api/login', { login: 'heidi', password: PW });
  assert.equal((await c('PUT', '/api/password', { current: 'wrong', next: 'new password' })).status, 403);
  assert.equal((await c('PUT', '/api/password', { current: PW, next: 'new password' })).status, 200);
  assert.equal((await c('GET', '/api/me')).status, 200);
  assert.equal((await other('GET', '/api/me')).status, 401);
  assert.equal((await client()('POST', '/api/login', { login: 'heidi', password: 'new password' })).status, 200);
});

test('deleting an account removes everything it owned', async () => {
  const c = await join('ivan');
  await c('PUT', '/api/games/' + uuid(), game({ title: 'Only Ivan' }));
  assert.equal((await c('DELETE', '/api/account', { password: 'wrong' })).status, 403);
  assert.equal((await c('DELETE', '/api/account', { password: PW })).status, 200);
  assert.equal((await c('GET', '/api/me')).status, 401);
  for (const t of ['games', 'history']) assert.equal(app.db.prepare(`SELECT count(*) n FROM ${t} WHERE title = 'Only Ivan'`).get().n, 0);
});

test('non-JSON writes and unknown routes are refused', async () => {
  const c = await join('judy');
  assert.equal((await c('POST', '/api/logout', {}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await c('GET', '/api/nope')).status, 404);
  assert.equal((await c('PUT', '/api/games', game())).status, 404);
});

test('game name suggestions need a signed-in player', async () => {
  assert.equal((await client()('GET', '/api/titles?q=celeste')).status, 401);
  const c = await join('typer');
  assert.equal((await c('GET', '/api/titles?q=celes')).body.games[0].title, 'Celeste');
  assert.deepEqual((await c('GET', '/api/titles')).body, { total: 0, games: [] });
  assert.equal((await c('GET', '/api/titles?q=celes&from=-5')).body.games[0].title, 'Celeste');
});

test('logged games carry their poster, whether chosen or typed', async () => {
  const c = await join('poster');
  const { id: info } = (await c('GET', '/api/titles?q=celeste')).body.games[0];
  const chosen = (await c('PUT', '/api/games/' + uuid(), game({ info }))).body;
  const typed = (await c('PUT', '/api/games/' + uuid(), game())).body;
  assert.equal(typed.info, info);
  assert.ok(chosen.art || chosen.wiki);
  assert.equal((await c('PUT', '/api/games/' + uuid(), game({ title: 'zzqx', info: 'Q0' }))).body.info, '');
  assert.equal((await c('GET', '/api/me')).body.games.find(g => g.id === chosen.id).art, chosen.art);
  assert.equal((await c('GET', '/api/info?id=' + info)).body.title, 'Celeste');
  assert.equal((await c('GET', '/api/info?id=nope')).status, 404);
  assert.equal((await client()('GET', '/api/info?id=' + info)).status, 401);
});

test('databases from before posters gain them on the next start', async () => {
  const path = joinPath(mkdtempSync(joinPath(tmpdir(), 'game-log-')), 'old.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, username TEXT, password_hash TEXT, favorite_id TEXT, created_at TEXT);
    CREATE TABLE games (id TEXT PRIMARY KEY, user_id INTEGER, title TEXT, platform TEXT, status TEXT, started TEXT, finished TEXT, rating INTEGER, review TEXT, added TEXT);
    INSERT INTO games VALUES ('a', 1, 'Celeste', 'PC', 'playing', '', '', 0, 'kept', '2026-01-05'), ('b', 1, 'zzqx', '', 'playing', '', '', 0, '', '2026-01-05')`);
  old.close();
  const { server, db } = createApp({ dbPath: path });
  const rows = db.prepare('SELECT info, review FROM games ORDER BY id').all();
  assert.match(rows[0].info, /^Q\d+$/);
  assert.equal(rows[0].review, 'kept');
  assert.equal(rows[1].info, '');
  server.emit('close');
});
