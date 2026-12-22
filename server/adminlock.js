// Each admin's own password for the Admin tab, set by them there. Only a salted scrypt hash is kept (saved in the Telegram backup).
// A right password gives a signed pass valid 30 minutes; every admin route checks it. Someone who has not set one yet is asked to by the app.
import { createHmac, createHash, scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const ADMIN_PATHS = /^\/api\/(admins|settings\/admin|payout\/admin|pay\/admin|slots\/admin|copy\/admin)(\/|$)/;
const TTL = 30 * 60000, TRIES = 5, WAIT = 15 * 60000, MIN = 6;
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const hashOf = (pw, salt) => scryptSync(String(pw), salt, 32).toString('hex');

export function adminLock({ reset = [], now = Date.now } = {}) {
  const rows = new Map(), misses = new Map();           // id -> { salt, hash }
  const sign = (uid, until) => `${until}.${createHmac('sha256', rows.get(uid).hash).update(`${uid}:${until}`).digest('hex')}`;
  const lock = {
    onChange: null,
    has: (uid) => rows.has(uid),
    open(uid, pass) { if (!rows.has(uid)) return true; const until = Number(String(pass || '').split('.')[0]); return until > now() && same(String(pass), sign(uid, until)); },
    // { pass } when right, else { status, error }. Five wrong tries make that person wait 15 minutes.
    unlock(uid, typed) {
      let m = misses.get(uid); if (!m || now() - m.at > WAIT) m = { n: 0, at: now() };
      if (m.n >= TRIES) return { status: 429, error: 'Too many wrong tries. Wait 15 minutes.' };
      const r = rows.get(uid);
      if (!r || typeof typed !== 'string' || !same(hashOf(typed, r.salt), r.hash)) { m.n++; misses.set(uid, m); return { status: 403, error: 'Wrong password.' }; }
      misses.delete(uid); return { pass: sign(uid, now() + TTL) };
    },
    // Set the first password, or change it (the current one is needed).
    set(uid, password, current) {
      if (typeof password !== 'string' || password.length < MIN || password.length > 100) return { status: 400, error: `Use ${MIN} to 100 characters.` };
      if (rows.has(uid)) { const r = lock.unlock(uid, current); if (r.error) return r.status === 403 ? { status: 403, error: 'The current password is wrong.' } : r; }
      const salt = randomBytes(16).toString('hex'); rows.set(uid, { salt, hash: hashOf(password, salt) }); lock.onChange?.();
      return { pass: sign(uid, now() + TTL) };
    },
    remove(uid) { misses.delete(uid); if (rows.delete(uid)) lock.onChange?.(); },
    exportState: () => [...rows].map(([id, r]) => ({ id, ...r })),
    importState(list) { for (const r of Array.isArray(list) ? list : []) if (Number.isInteger(r.id) && r.salt && r.hash && !reset.includes(r.id)) rows.set(r.id, { salt: r.salt, hash: r.hash }); },
  };
  return lock;
}
