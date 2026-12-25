import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openCatalog } from './catalog.js';
import { openDb } from './db.js';
import { checkPassword, hashPassword, hashToken, limiter, newToken } from './auth.js';

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MINUTES = 60 * 1000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const need = (ok, message, status = 400) => { if (!ok) throw new HttpError(status, message); };

const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : null;
const realDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
// The player's local date can be up to 14 hours ahead of UTC.
const latestToday = () => new Date(Date.now() + 14 * 60 * MINUTES).toISOString().slice(0, 10);

function readGame(b) {
  const g = {
    title: text(b.title, 120), platform: text(b.platform ?? '', 40), status: b.status,
    started: b.started || '', finished: b.finished || '', rating: b.rating || 0,
    review: text(b.review ?? '', 2000), added: b.added,
  };
  need(g.title, 'Enter the game’s name.');
  need(g.platform !== null && g.review !== null, 'The platform or review is too long.');
  need(['playing', 'completed', 'dropped'].includes(g.status), 'Choose a status.');
  need(Number.isInteger(g.rating) && g.rating >= 0 && g.rating <= 5, 'Ratings go from 1 to 5.');
  for (const d of [g.started, g.finished, g.added]) need(d === '' || (realDate(String(d)) && d <= latestToday()), 'Dates must be real and not in the future.');
  need(g.added, 'The date added is missing.');
  need(g.status !== 'completed' || g.finished, 'Choose the date you completed it.');
  if (g.status !== 'completed') g.finished = '';
  need(!g.started || !g.finished || g.started <= g.finished, 'The start date is after the completion date.');
  return g;
}

function readPassword(value) {
  need(typeof value === 'string' && value.length >= 8, 'Use at least 8 characters for your password.');
  need(value.length <= 200, 'Use 200 characters or fewer for your password.');
  return value;
}

export function createApp({ dbPath = ':memory:', secureCookies = false, trustProxy = false, ipHeader = '' } = {}) {
  const db = openDb(dbPath);
  const catalog = openCatalog();
  const sql = {};
  const q = s => (sql[s] ??= db.prepare(s));
  const page = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(m => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  const pageHeaders = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-cache',
    'content-security-policy': `default-src 'none'; script-src ${scripts}; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' https://en.wikipedia.org; img-src data: https://shared.akamai.steamstatic.com https://upload.wikimedia.org https://thumb.wikimedia.org; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  };
  const loginPair = limiter(10, 15 * MINUTES), loginIp = limiter(60, 15 * MINUTES), signupIp = limiter(20, 60 * MINUTES);
  const passwordTry = limiter(10, 15 * MINUTES);
  // Checked when no account matches, so a missing account takes as long as a wrong password.
  const decoy = hashPassword(newToken());

  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const log = (user, id, title, action) =>
    q('INSERT INTO history (user_id, game_id, title, action, at) VALUES (?, ?, ?, ?, ?)').run(user, id, title, action, new Date().toISOString());

  const cookie = (token, seconds) => `session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secureCookies ? '; Secure' : ''}`;
  function signIn(res, userId) {
    const token = newToken();
    q('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    q('INSERT INTO sessions VALUES (?, ?, ?)').run(hashToken(token), userId, Date.now() + SESSION_MS);
    res.setHeader('set-cookie', cookie(token, SESSION_MS / 1000));
  }
  for (const g of q('SELECT id, title, platform FROM games WHERE info IS NULL').all())
    q('UPDATE games SET info = ? WHERE id = ?').run(catalog.match(g.title, g.platform), g.id);
  const withPoster = g => ({ ...g, ...catalog.look(g.info) });
  const account = id => ({
    user: { ...q('SELECT email, username, favorite_id AS favorite, created_at AS created FROM users WHERE id = ?').get(id) },
    games: q('SELECT id, title, platform, status, started, finished, rating, review, added, info FROM games WHERE user_id = ?').all(id).map(withPoster),
  });

  const open = {
    async 'POST /api/signup'({ body, ip, res }) {
      const email = text(body.email, 254)?.toLowerCase(), username = text(body.username, 20);
      need(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email address.');
      need(username && /^[A-Za-z0-9_]{3,20}$/.test(username), 'Usernames are 3 to 20 letters, numbers or underscores.');
      const password = readPassword(body.password);
      need(signupIp.take(ip), 'Too many new accounts from here. Try again in an hour.', 429);
      const hash = await hashPassword(password);
      need(!q('SELECT 1 FROM users WHERE email = ?').get(email), 'That email already has an account. Sign in instead.', 409);
      need(!q('SELECT 1 FROM users WHERE username = ?').get(username), 'That username is taken.', 409);
      const { lastInsertRowid: id } = q('INSERT INTO users (email, username, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(email, username, hash, new Date().toISOString());
      signIn(res, id);
      return account(id);
    },
    async 'POST /api/login'({ body, ip, res }) {
      const login = text(body.login, 254)?.toLowerCase();
      need(login && typeof body.password === 'string' && body.password.length <= 200, 'Enter your username or email, and your password.');
      const pair = ip + ' ' + login;
      need(loginIp.take(ip) && loginPair.take(pair), 'Too many attempts. Try again in 15 minutes.', 429);
      const user = q('SELECT id, password_hash FROM users WHERE email = ? OR username = ?').get(login, login);
      const ok = await checkPassword(body.password, user?.password_hash ?? await decoy);
      need(user && ok, 'That username or password is wrong.', 401);
      loginPair.clear(pair);
      signIn(res, user.id);
      return account(user.id);
    },
    'POST /api/logout'({ token, res }) {
      if (token) q('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      res.setHeader('set-cookie', cookie('', 0));
      return {};
    },
  };

  async function confirmPassword(user, password) {
    need(typeof password === 'string' && password.length <= 200, 'Enter your current password.');
    need(passwordTry.take(user), 'Too many attempts. Try again in 15 minutes.', 429);
    const row = q('SELECT password_hash FROM users WHERE id = ?').get(user);
    need(row && await checkPassword(password, row.password_hash), 'Your current password is wrong.', 403);
    passwordTry.clear(user);
  }

  const signedIn = {
    'GET /api/me': ({ user }) => account(user),
    'GET /api/titles': ({ query }) => catalog.search((query.get('q') ?? '').slice(0, 120), Math.max(0, Math.trunc(+query.get('from')) || 0)),
    'GET /api/info'({ query }) {
      const found = catalog.info(query.get('id') ?? '');
      need(found, 'There’s no information about that game.', 404);
      return found;
    },
    'GET /api/history': ({ user }) => q('SELECT title, action, at FROM history WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(user),
    'PUT /api/games'({ user, id, body }) {
      const g = readGame(body);
      g.info = typeof body.info === 'string' && catalog.has(body.info) ? body.info : catalog.match(g.title, g.platform);
      return atomic(() => {
        const old = q('SELECT * FROM games WHERE id = ?').get(id);
        need(!old || old.user_id === user, 'That game isn’t in your log.', 404);
        q(`INSERT INTO games (id, user_id, title, platform, status, started, finished, rating, review, added, info)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET title = excluded.title, platform = excluded.platform, status = excluded.status,
             started = excluded.started, finished = excluded.finished, rating = excluded.rating, review = excluded.review, info = excluded.info`)
          .run(id, user, g.title, g.platform, g.status, g.started, g.finished, g.rating, g.review, g.added, g.info);
        if (!old) log(user, id, g.title, 'added');
        if (g.status !== (old?.status ?? 'playing')) log(user, id, g.title, g.status === 'playing' ? 'resumed' : g.status);
        else if (old && old.finished !== g.finished) log(user, id, g.title, 'redated');
        if (g.review && g.review !== old?.review || g.rating && g.rating !== old?.rating) log(user, id, g.title, 'reviewed');
        return withPoster({ ...g, id, added: old?.added ?? g.added });
      });
    },
    'DELETE /api/games'({ user, id }) {
      atomic(() => {
        const old = q('SELECT title FROM games WHERE id = ? AND user_id = ?').get(id, user);
        if (!old) return;
        q('DELETE FROM games WHERE id = ?').run(id);
        log(user, id, old.title, 'deleted');
      });
      return {};
    },
    'PUT /api/favorite'({ user, body }) {
      const id = body.id || null;
      need(id === null || (typeof id === 'string' && q('SELECT 1 FROM games WHERE id = ? AND user_id = ?').get(id, user)), 'That game isn’t in your log.', 404);
      q('UPDATE users SET favorite_id = ? WHERE id = ?').run(id, user);
      return {};
    },
    async 'PUT /api/password'({ user, body, res }) {
      const next = readPassword(body.next);
      await confirmPassword(user, body.current);
      const hash = await hashPassword(next);
      atomic(() => {
        q('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user);
        q('DELETE FROM sessions WHERE user_id = ?').run(user); // signs out every other device
      });
      signIn(res, user);
      return {};
    },
    async 'DELETE /api/account'({ user, body, res }) {
      await confirmPassword(user, body.password);
      q('DELETE FROM users WHERE id = ?').run(user);
      res.setHeader('set-cookie', cookie('', 0));
      return {};
    },
  };

  async function readBody(req) {
    // Browsers can't send JSON across sites without permission, which blocks forged requests.
    need(/^application\/json\b/.test(req.headers['content-type'] || ''), 'Send JSON.', 415);
    const parts = [];
    let size = 0;
    for await (const part of req) {
      need((size += part.length) <= 32 * 1024, 'That’s too much to save at once.', 413);
      parts.push(part);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new HttpError(400, 'Send valid JSON.'); }
    need(body && typeof body === 'object' && !Array.isArray(body), 'Send a JSON object.');
    return body;
  }

  async function handle(req, res) {
    const [path, search] = req.url.split('?');
    if (req.method === 'GET' && path === '/') return void res.writeHead(200, pageHeaders).end(page);
    const [, id] = path.match(/^\/api\/games\/([0-9a-f-]{36})$/) || [];
    const route = `${req.method} ${id ? '/api/games' : path}`;
    const known = table => Object.hasOwn(table, route) && (id !== undefined) === route.endsWith('/api/games');
    need(known(open) || known(signedIn), 'Not found.', 404);
    const body = req.method === 'GET' ? {} : await readBody(req);
    const token = /(?:^|;\s*)session=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
    const forwarded = trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim();
    const ctx = { res, id, body, token, query: new URLSearchParams(search), ip: (ipHeader && req.headers[ipHeader]) || forwarded || req.socket.remoteAddress };
    if (known(signedIn)) {
      const session = token && q('SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?').get(hashToken(token), Date.now());
      need(session, 'Sign in to continue.', 401);
      ctx.user = session.user_id;
    }
    const out = await (open[route] || signedIn[route])(ctx);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(out));
  }

  const server = http.createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (secureCookies) res.setHeader('strict-transport-security', 'max-age=31536000');
    handle(req, res).catch(e => {
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(e.status || 500, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify({ error: e.status ? e.message : 'Something went wrong. Try again.' }));
    });
  });
  server.on('close', () => { db.close(); catalog.close(); });
  return { server, db };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Railway sets these itself, so nothing has to be configured by hand there.
  const onRailway = Boolean(process.env.RAILWAY_PROJECT_ID);
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (onRailway && !volume && !process.env.DB_PATH) {
    console.error('No volume is attached to this service, so accounts and games would be lost on every restart. Attach a volume, then redeploy.');
    process.exit(1);
  }
  const production = onRailway || process.env.NODE_ENV === 'production';
  const port = +(process.env.PORT || 3000);
  const { server } = createApp({
    dbPath: process.env.DB_PATH || (volume && join(volume, 'game-log.db')) || fileURLToPath(new URL('./data/game-log.db', import.meta.url)),
    secureCookies: production,
    trustProxy: process.env.TRUST_PROXY === '1',
    ipHeader: onRailway ? 'x-real-ip' : '', // Railway's edge overwrites any value a visitor sends
  });
  server.listen(port, () => console.log(`Game log is running at http://localhost:${port}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
