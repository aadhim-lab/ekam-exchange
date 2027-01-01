'use strict';
// Two-step sign-in with any authenticator app (RFC 6238: SHA-1, 6 digits, 30 seconds), plus ten backup codes that work once each.
// Optional for members. The owner needs it to approve coins. `ekam 2fa-off EMAIL` is the way back in for someone who lost everything.
const crypto = require('node:crypto'), { promisify } = require('node:util'), qrcode = require('qrcode-generator');
const scrypt = promisify(crypto.scrypt), STEP = 30e3, HOUR = 3600e3, CODES = 10, TRIES = 10, ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const schema = db => db.exec(`
  CREATE TABLE IF NOT EXISTS twofa(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, secret TEXT NOT NULL, salt TEXT NOT NULL, on_at INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS backup_codes(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL, PRIMARY KEY(user_id,hash));`);

function base32(buf) { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += ABC[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; }
function unbase32(s) { let bits = ''; for (const c of s) bits += ABC.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))); }
function codeAt(secret, step) {
  const n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', unbase32(secret)).update(n).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const picture = text => { const q = qrcode(0, 'M'); q.addData(text); q.make(); const size = q.getModuleCount(); let path = ''; for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (q.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`; return { size, path }; };
// Used by the server command. Password, balances and everything else stay as they are.
const remove = (db, id) => { const n = db.prepare('DELETE FROM twofa WHERE user_id=? AND on_at>0').run(id).changes; db.prepare('DELETE FROM twofa WHERE user_id=?').run(id); db.prepare('DELETE FROM backup_codes WHERE user_id=?').run(id); return n > 0; };

function create({ db, q, tx, Fail, now = Date.now }) {
  const row = id => q('SELECT * FROM twofa WHERE user_id=?').get(id), isOn = id => !!row(id)?.on_at, wrong = new Map();
  const ask = msg => { throw new Fail(403, msg, 'code'); };
  // Every try is counted before it is checked, so tries sent at the same moment cannot get past the limit.
  function count(id) {
    let w = wrong.get(id); if (!w || w.until < now()) wrong.set(id, w = { n: 0, until: now() + HOUR });
    if (w.n >= TRIES) throw new Fail(429, 'Too many wrong codes. Wait an hour and try again.', 'code'); w.n++; return () => { w.n--; };
  }
  function totp(r, code) { // true, or false; throws when the code is right but was already used
    const at = Math.floor(now() / STEP), hit = [at, at - 1, at + 1].find(s => same(codeAt(r.secret, s), code)); if (hit === undefined) return false;
    if (!q('UPDATE twofa SET last=? WHERE user_id=? AND secret=? AND last<?').run(hit, r.user_id, r.secret, hit).changes) ask('That code was already used. Wait for the next one in your app.'); return true;
  }
  const hash = async (code, salt) => (await scrypt(code, Buffer.from(salt, 'hex'), 32)).toString('hex');
  async function fresh(salt) { const codes = new Set(); while (codes.size < CODES) codes.add(String(crypto.randomInt(1e10)).padStart(10, '0')); const list = [...codes]; return { show: list.map(c => c.slice(0, 5) + '-' + c.slice(5)), hashes: await Promise.all(list.map(c => hash(c, salt))) }; }
  const keep = (id, hashes) => { q('DELETE FROM backup_codes WHERE user_id=?').run(id); for (const h of hashes) q('INSERT INTO backup_codes VALUES(?,?)').run(id, h); };

  // Passes at once for a member without two-step sign-in. Otherwise it needs a code from the app or an unused backup code.
  async function prove(id, raw) {
    const r = row(id); if (!r?.on_at) return;
    const code = String(raw ?? '').replace(/[\s-]/g, '');
    if (!code) ask('Enter the code from your authenticator app. If there is no place to type it, update the Ekam app.');
    const undo = count(id); let ok = false;
    if (/^\d{6}$/.test(code)) ok = totp(r, code);
    else if (/^\d{10}$/.test(code)) ok = q('DELETE FROM backup_codes WHERE user_id=? AND hash=?').run(id, await hash(code, r.salt)).changes === 1;
    if (!ok) ask('That code is not right. Enter the newest code in your app, or an unused backup code.');
    undo();
  }
  return {
    isOn, prove, state: id => { const on = isOn(id); return { on, left: on ? q('SELECT COUNT(*) n FROM backup_codes WHERE user_id=?').get(id).n : 0 }; },
    start(u) {
      if (isOn(u.id)) throw new Fail(409, 'Two-step sign-in is already on.');
      const secret = base32(crypto.randomBytes(20)); q('INSERT INTO twofa(user_id,secret,salt) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET secret=excluded.secret,salt=excluded.salt,last=0').run(u.id, secret, crypto.randomBytes(16).toString('hex'));
      const uri = `otpauth://totp/Ekam:${encodeURIComponent(u.email)}?secret=${secret}&issuer=Ekam`; return { secret, uri, qr: picture(uri) };
    },
    async confirm(id, raw) { // nothing changes at sign-in until a first code proves that the app is set up
      const r = row(id); if (!r) throw new Fail(400, 'Start the setup again.'); if (r.on_at) throw new Fail(409, 'Two-step sign-in is already on.');
      const undo = count(id), code = String(raw ?? '').replace(/\s/g, ''); if (!/^\d{6}$/.test(code) || !totp(r, code)) ask('That code is not right. Check that the clock on your phone is set automatically, then enter the newest code.'); undo();
      const c = await fresh(r.salt);
      tx(() => { if (!q('UPDATE twofa SET on_at=? WHERE user_id=? AND secret=? AND on_at=0').run(now(), id, r.secret).changes) throw new Fail(409, 'The setup changed. Start it again.'); keep(id, c.hashes); }); return c.show;
    },
    async renew(id) { const r = row(id); if (!r?.on_at) throw new Fail(400, 'Two-step sign-in is off.'); const c = await fresh(r.salt); tx(() => { if (!isOn(id)) throw new Fail(400, 'Two-step sign-in is off.'); keep(id, c.hashes); }); return c.show; },
    off: id => tx(() => remove(db, id)),
    sweep() { for (const [k, w] of wrong) if (w.until < now()) wrong.delete(k); }
  };
}
module.exports = { create, schema, remove, codeAt, base32 };
