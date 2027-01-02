'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const B = require('../backup'), { open } = require('../db');
const mk = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekam-')), db = open(path.join(dir, 'ekam.db'));
  db.exec("INSERT INTO users VALUES(1,'a@t.in','x',0,1,1); INSERT INTO balances VALUES(1,'USD',500,0); INSERT INTO sessions VALUES('s',1,9e15)"); return { dir, db }; };
const seal = (key, id) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv).setAAD(Buffer.from('twofa:' + id)), d = Buffer.concat([c.update('SECRET'), c.final()]); return 'v1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); };

test('a backup is checked, and restoring it brings back the data without old sessions; the restore can be undone', () => {
  const { dir, db } = mk(); const r = B.save(db, dir, '2027-01-01'); assert.equal(r.members, 1);
  db.exec("UPDATE balances SET available=7; INSERT INTO users VALUES(2,'b@t.in','x',0,1,1)"); db.close();
  assert.deepEqual(B.stage(dir, 'backup-2027-01-01.db').key, true); const old = B.swap(dir);
  let d = open(path.join(dir, 'ekam.db')); const one = s => Object.values(d.prepare(s).get())[0];
  assert.equal(one('SELECT available FROM balances'), 500); assert.equal(one('SELECT COUNT(*) FROM users'), 1); assert.equal(one('SELECT COUNT(*) FROM sessions'), 0); d.close();
  B.stage(dir, old); B.swap(dir, new Date(Date.now() + 5000)); d = open(path.join(dir, 'ekam.db')); assert.equal(one('SELECT available FROM balances'), 7); assert.equal(one('SELECT COUNT(*) FROM users'), 2); d.close();
  fs.rmSync(dir, { recursive: true });
});

test('a damaged, empty or unknown copy is refused and changes nothing', () => {
  const { dir, db } = mk(); db.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3000) INSERT INTO waitlist SELECT 'person'||i||'@t.in',i FROM n"); B.save(db, dir, '2027-01-01'); db.close();
  const f = path.join(dir, 'backup-2027-01-01.db'), b = fs.readFileSync(f); const broken = Buffer.from(b); broken.fill(0xff, b.length >> 1, (b.length >> 1) + 9000);
  for (const x of [broken, b.subarray(0, b.length >> 1), Buffer.alloc(0), Buffer.from('hello')]) assert.throws(() => B.stage(dir, '-', x));
  for (const n of ['../ekam.db', 'ekam.db', 'backup-2020-01-01.db']) assert.throws(() => B.stage(dir, n), /no backup/);
  assert.throws(() => B.swap(dir), /prepared/); assert.ok(fs.existsSync(path.join(dir, 'ekam.db'))); assert.ok(!fs.existsSync(path.join(dir, 'restore.new'))); fs.rmSync(dir, { recursive: true });
});

test('a copy with encrypted app keys asks for the right twofa.key, and undoing brings back the earlier one', () => {
  const { dir, db } = mk(), a = 'a'.repeat(64), b = 'b'.repeat(64), kf = path.join(dir, 'twofa.key');
  db.prepare("INSERT INTO twofa(user_id,secret,salt,on_at) VALUES(1,?,'s',1)").run(seal(a, 1)); B.save(db, dir, '2027-01-01'); db.prepare('UPDATE twofa SET secret=?').run(seal(b, 1)); db.close();
  fs.writeFileSync(kf, a + '\n'); assert.equal(B.stage(dir, 'backup-2027-01-01.db').key, true);
  fs.writeFileSync(kf, b + '\n'); assert.equal(B.stage(dir, 'backup-2027-01-01.db').key, false);
  assert.equal(B.useKey(dir, 'c'.repeat(64)), false); assert.equal(B.useKey(dir, a), true); const old = B.swap(dir); assert.equal(fs.readFileSync(kf, 'utf8').trim(), a);
  assert.equal(B.stage(dir, old).key, true); B.swap(dir, new Date(Date.now() + 5000)); assert.equal(fs.readFileSync(kf, 'utf8').trim(), b); fs.rmSync(dir, { recursive: true });
});

// The warnings run as shell on the server. Here docker and curl are small stand-ins, so only the decisions are tested.
test('warnings: one after two bad checks, silence after that, and one when it works again', { skip: process.getuid?.() !== 0 || process.platform !== 'linux' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekam-')), bin = path.join(dir, 'bin'), x = (n, s) => fs.writeFileSync(path.join(bin, n), '#!/bin/bash\n' + s, { mode: 0o755 });
  fs.mkdirSync(bin); fs.mkdirSync(path.join(dir, 'web')); fs.copyFileSync(path.join(__dirname, '../guard.sh'), path.join(dir, 'guard.sh')); fs.writeFileSync(path.join(dir, 'web/Caddyfile'), 't.in {\n}\n');
  fs.writeFileSync(path.join(dir, '.env'), `SITE=t.in\nSUPPORT_EMAIL=support@t.in\nMAIL_USER=support@t.in\nMAIL_PASS_B64=${Buffer.from('pw').toString('base64')}\n`);
  const put = (f, s) => fs.writeFileSync(path.join(dir, f), s), run = () => { const r = spawnSync('bash', [path.join(__dirname, '../ekam.sh'), 'watch'], { env: { PATH: bin + ':' + process.env.PATH, EKAM_DIR: dir, T: dir }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const mails = () => fs.existsSync(path.join(dir, 'out')) ? fs.readFileSync(path.join(dir, 'out'), 'utf8').split('=====\n').slice(0, -1) : [];
  x('docker', 'cat $T/health'); x('df', 'echo h; echo "/dev/x 1 1 1 $(cat $T/disk)% /"');
  x('curl', 'case "$*" in *smtp*) [ ! -f $T/nomail ] || exit 7; cat watch/mail >> $T/out; echo ===== >> $T/out;; *) [ ! -f $T/down ];; esac');
  put('health', '{"ok":true,"prices":true}'); put('disk', '40'); run(); assert.equal(mails().length, 0);
  put('down', ''); run(); assert.equal(mails().length, 0); run(); run(); assert.equal(mails().length, 1); assert.match(mails()[0], /To: support@t\.in\r\nSubject: Ekam needs attention[^]*https:\/\/t\.in does not open/);
  fs.rmSync(path.join(dir, 'down')); run(); run(); assert.equal(mails().length, 2); assert.match(mails()[1], /working again/);
  put('health', '{"ok":true,"prices":false}'); put('disk', '91'); put('nomail', ''); run(); run(); assert.equal(mails().length, 2);
  fs.rmSync(path.join(dir, 'nomail')); run(); assert.equal(mails().length, 3); assert.match(mails()[2], /Live prices stopped[^]*91% full|91% full[^]*Live prices stopped/);
  const ago = Date.now() / 1000 - 27 * 3600; fs.utimesSync(path.join(dir, 'watch/backup.ok'), ago, ago); run(); assert.equal(mails().length, 4); assert.match(mails()[3], /no good backup/); assert.doesNotMatch(mails()[3], /prices/);
  put('health', ''); run(); run(); assert.match(mails()[4], /program does not answer/); fs.rmSync(dir, { recursive: true });
});
