import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const N = 2 ** 15, r = 8, p = 3, KEY = 32;
const options = (N, r, p) => ({ N, r, p, maxmem: 256 * N * r });

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, KEY, options(N, r, p));
  return [N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function checkPassword(password, stored) {
  const [n, r, p, salt, key] = stored.split('$');
  const want = Buffer.from(key, 'base64');
  const got = await derive(password, Buffer.from(salt, 'base64'), want.length, options(+n, +r, +p));
  return timingSafeEqual(got, want);
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = token => createHash('sha256').update(token).digest('hex');

// Counts attempts per key in a sliding window. In memory, so it resets on restart.
export function limiter(max, windowMs) {
  const hits = new Map();
  const recent = key => (hits.get(key) || []).filter(t => t > Date.now() - windowMs);
  setInterval(() => { for (const k of hits.keys()) if (!recent(k).length) hits.delete(k); }, windowMs).unref();
  return {
    take(key) {
      const list = recent(key);
      if (list.length >= max) return false;
      hits.set(key, [...list, Date.now()]);
      return true;
    },
    clear: key => hits.delete(key),
  };
}
