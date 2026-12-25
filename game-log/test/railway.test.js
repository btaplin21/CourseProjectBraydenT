import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../server.js', import.meta.url));
const env = extra => ({ PATH: process.env.PATH, RAILWAY_PROJECT_ID: 'test', PORT: '34571', ...extra });
const post = (path, body, ip) => fetch('http://localhost:34571' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify(body),
});

async function start(volume) {
  const child = spawn(process.execPath, [server], { env: env({ RAILWAY_VOLUME_MOUNT_PATH: volume }) });
  await once(child.stdout, 'data');
  return async () => { child.kill('SIGTERM'); await once(child, 'exit'); };
}

test('on Railway, refuses to start without a volume', async () => {
  const [code] = await once(spawn(process.execPath, [server], { env: env() }), 'exit');
  assert.equal(code, 1);
});

test('on Railway, keeps accounts across a restart and limits attempts per visitor', async t => {
  const volume = mkdtempSync(join(tmpdir(), 'game-log-'));
  t.after(() => rmSync(volume, { recursive: true }));
  let stop = await start(volume);
  t.after(() => stop());
  const signup = await post('/api/signup', { email: 'a@example.com', username: 'player', password: 'password1' }, '192.0.2.1');
  assert.equal(signup.status, 200);
  assert.match(signup.headers.get('set-cookie'), /; Secure/);
  await stop();
  stop = await start(volume);
  const login = (password, ip) => post('/api/login', { login: 'player', password }, ip);
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong', '192.0.2.1')).status, 401);
  assert.equal((await login('password1', '192.0.2.1')).status, 429);
  assert.equal((await login('password1', '192.0.2.2')).status, 200);
});
