'use strict';
// Saves, checks and puts back copies of the database. `ekam backup` and `ekam restore` use it.
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path'), { DatabaseSync } = require('node:sqlite');
const NAME = /^(backup|before-restore)-[\w-]+\.db$/, tables = db => db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name).join();

// Opens a copy and reads all of it, so a damaged or empty file is found on the day it is made.
function check(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const bad = db.prepare('PRAGMA integrity_check').all().map(r => r.integrity_check).filter(r => r !== 'ok');
    if (bad.length) throw new Error('the copy is damaged: ' + bad[0]);
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('the copy has records without an owner');
    const n = t => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
    return { members: n('users'), balances: n('balances'), orders: n('orders'), tables: tables(db) };
  } finally { db.close(); }
}
function save(db, dir, day = new Date().toISOString().slice(0, 10)) { // the earlier copy of today stays until the new one is complete and checked
  const f = path.join(dir, `backup-${day}.db`), t = f + '.new'; fs.rmSync(t, { force: true });
  try { db.prepare('VACUUM INTO ?').run(t); const r = check(t); if (r.tables !== tables(db)) throw new Error('the copy is not complete'); fs.renameSync(t, f); return { file: f, ...r }; }
  catch (e) { fs.rmSync(t, { force: true }); throw e; }
}
const list = dir => fs.readdirSync(dir).filter(f => NAME.test(f)).map(f => ({ name: f, at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
// The keys of the members' authenticator apps can be encrypted with twofa.key, a separate file that is never part of a backup (the format is in twofa.js).
// Says whether a key opens the ones in this copy. true also when there is nothing to open.
function opens(file, key) {
  const db = new DatabaseSync(file, { readOnly: true }); let r;
  try { r = tables(db).split(',').includes('twofa') && db.prepare("SELECT user_id,secret FROM twofa WHERE secret LIKE 'v1:%' ORDER BY on_at=0 LIMIT 1").get(); } finally { db.close(); }
  if (!r) return true; if (!/^[0-9a-f]{64}$/.test(key)) return false;
  try { const b = Buffer.from(r.secret.slice(3), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), b.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from('twofa:' + r.user_id)).setAuthTag(b.subarray(12, 28)); d.update(b.subarray(28)); d.final(); return true; } catch { return false; }
}
const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
function useKey(dir, key) { // keeps a key for the prepared copy, if it is the right one; swap puts it in place
  const t = path.join(dir, 'restore.new'); if (!opens(t, key)) return false;
  if (key && key !== read(path.join(dir, 'twofa.key'))) fs.writeFileSync(path.join(dir, 'restore.key'), key + '\n', { mode: 0o600 }); return true;
}
function stage(dir, name, input) { // prepares and checks the copy while the exchange is still running
  const t = path.join(dir, 'restore.new'); cancel(dir);
  try {
    if (name === '-') fs.writeFileSync(t, input, { mode: 0o600 });
    else {
      if (!NAME.test(name) || !fs.existsSync(path.join(dir, name))) throw new Error('there is no backup with that name');
      const db = new DatabaseSync(path.join(dir, name)); try { db.prepare('VACUUM INTO ?').run(t); } finally { db.close(); }
    }
    check(t);
    // Signed-in devices and email links in an old copy may have been cancelled since, so none of them comes back.
    const db = new DatabaseSync(t); try { for (const x of ['sessions', 'mail_tokens']) if (tables(db).split(',').includes(x)) db.exec(`DELETE FROM ${x}`); } finally { db.close(); }
    const live = read(path.join(dir, 'twofa.key')), old = name === '-' ? '' : read(path.join(dir, name.replace(/db$/, 'key'))); // the second one was set aside by an earlier restore
    return { ...check(t), key: opens(t, live) || !!old && useKey(dir, old) };
  } catch (e) { fs.rmSync(t, { force: true }); throw e; }
}
function swap(dir, now = new Date()) { // only while the exchange is stopped; what was there before is kept
  const t = path.join(dir, 'restore.new'), live = path.join(dir, 'ekam.db'); if (!fs.existsSync(t)) throw new Error('no copy was prepared');
  const old = `before-restore-${now.toISOString().slice(0, 19).replace(/:/g, '')}.db`;
  for (const x of ['', '-wal', '-shm']) if (fs.existsSync(live + x)) fs.renameSync(live + x, path.join(dir, old) + x);
  const k = path.join(dir, 'twofa.key'), nk = path.join(dir, 'restore.key');
  if (fs.existsSync(nk)) { if (fs.existsSync(k)) fs.renameSync(k, path.join(dir, old.replace(/db$/, 'key'))); fs.renameSync(nk, k); }
  fs.renameSync(t, live); return old;
}
const cancel = dir => { for (const f of ['restore.new', 'restore.key']) fs.rmSync(path.join(dir, f), { force: true }); };
module.exports = { check, save, list, stage, swap, cancel, useKey };

if (require.main === module) {
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data'), [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'list') for (const b of list(dir)) console.log(b.name);
    else if (cmd === 'stage' && arg) { const r = stage(dir, arg, arg === '-' ? fs.readFileSync(0) : null); console.log(`The copy is complete: ${r.members} members, ${r.balances} balances, ${r.orders} orders.`); if (!r.key) process.exitCode = 3; } // 3: fine, but the key for app codes is missing
    else if (cmd === 'key') { if (!useKey(dir, fs.readFileSync(0, 'utf8').trim())) throw new Error('that key does not belong to this copy'); }
    else if (cmd === 'swap') console.log(swap(dir));
    else if (cmd === 'cancel') cancel(dir);
    else { console.error('Commands: list, stage NAME, key, swap, cancel'); process.exit(1); }
  } catch (e) { console.error('Not possible: ' + e.message); process.exit(1); }
}
