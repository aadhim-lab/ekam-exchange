'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process'), { DatabaseSync } = require('node:sqlite'), { build } = require('../server'), { codeAt, base32 } = require('../twofa');
const pw = 'long-enough-1', acc = { email: 'm@t.in', password: pw, adult: true, terms: true }, wait = ms => new Promise(r => setTimeout(r, ms));
const mk = async (over = {}) => {
  const c = { at: Date.now() }, out = [], app = build({ dbPath: ':memory:', sample: true, domain: 'exchange.t.in', now: () => c.at, mail: { user: 's@t.in', pass: 'x', transport: { sendMail: async m => { out.push(m); }, close() {} } }, ...over });
  await app.feed.start(); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + app.server.address().port;
  const client = () => { let ck = ''; return async (p, body) => { const r = await fetch(base + '/api/' + p, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie: ck }, body: body && JSON.stringify(body) }); const s = r.headers.get('set-cookie'); if (s) ck = s.split(';')[0]; return { s: r.status, j: await r.json() }; }; };
  return { app, client, out, c, code: s => codeAt(s, Math.floor(c.at / 30e3)), tick: (ms = 30e3) => { c.at += ms; } };
};
const turnOn = async (x, c) => { const { secret } = (await c('2fa/start', { password: pw })).j, r = await c('2fa/on', { code: x.code(secret) }); assert.equal(r.s, 200); x.tick(); return { secret, codes: r.j.codes }; };

test('codes match the published RFC 6238 examples', () => {
  const s = base32(Buffer.from('12345678901234567890')); assert.equal(s, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for (const [t, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) assert.equal(codeAt(s, Math.floor(t / 30)), code);
});
test('nothing changes until the first code is right; then sign-in needs a code, each code works once, other devices are signed out', async () => {
  const x = await mk(), a = x.client(), b = x.client(), d = x.client(); await a('signup', acc); await b('signin', acc);
  assert.equal((await d('2fa/start', { password: pw })).s, 401); assert.equal((await a('2fa/start', { password: 'wrong' })).s, 403); assert.equal((await a('2fa/on', { code: '123456' })).s, 400);
  const { secret, uri, qr } = (await a('2fa/start', { password: pw })).j; assert.match(uri, /^otpauth:\/\/totp\/Ekam:m%40t\.in\?secret=[A-Z2-7]{32}&issuer=Ekam$/); assert.ok(qr.size > 20 && /^(M\d+ \d+h1v1h-1z)+$/.test(qr.path));
  assert.equal((await d('signin', acc)).s, 200); // set up but not finished
  assert.equal((await a('2fa/on', { code: '12' })).s, 403); const good = x.code(secret), r = await a('2fa/on', { code: good }); assert.equal(r.s, 200); assert.equal(new Set(r.j.codes).size, 10); assert.match(r.j.codes[0], /^\d{5}-\d{5}$/);
  assert.deepEqual((await a('me')).j.twofa, { on: true, left: 10 }); assert.equal((await b('me')).j, null); assert.equal((await a('2fa/on', { code: good })).s, 409);
  const no = await d('signin', acc); assert.equal(no.s, 403); assert.equal(no.j.need, 'code'); assert.equal((await d('me')).j, null);
  const bad = await d('signin', { ...acc, password: 'nope', code: good }); assert.equal(bad.s, 401); assert.equal(bad.j.need, undefined);
  assert.match((await d('signin', { ...acc, code: good })).j.error, /already used/); x.tick(); const next = x.code(secret);
  const two = await Promise.all([x.client()('signin', { ...acc, code: next }), x.client()('signin', { ...acc, code: next })]); assert.deepEqual(two.map(r => r.s).sort(), [200, 403]);
  x.tick(90e3); assert.equal((await d('signin', { ...acc, code: next })).s, 403); await wait(20); assert.match(x.out.at(-1).subject, /turned on/); x.app.close();
});
test('a backup code works once, new ones replace the old, and only scrambled copies are kept', async () => {
  const x = await mk(), a = x.client(); await a('signup', acc); const { secret, codes } = await turnOn(x, a);
  const two = await Promise.all([x.client()('signin', { ...acc, code: codes[0] }), x.client()('signin', { ...acc, code: codes[0].replace('-', '') })]); assert.deepEqual(two.map(r => r.s).sort(), [200, 403]);
  assert.equal((await a('me')).j.twofa.left, 9); const r = await a('2fa/codes', { password: pw, code: x.code(secret) }); assert.equal(r.j.codes.length, 10);
  assert.equal((await x.client()('signin', { ...acc, code: codes[1] })).s, 403); assert.equal((await x.client()('signin', { ...acc, code: r.j.codes[1] })).s, 200);
  const kept = JSON.stringify(x.app.db.prepare('SELECT * FROM backup_codes').all()); for (const c of r.j.codes) assert.ok(!kept.includes(c.replace('-', ''))); x.app.close();
});
test('wrong codes stop after ten in an hour, even all at once, and right codes do not count', async () => {
  const x = await mk(), a = x.client(); await a('signup', acc); const { secret } = await turnOn(x, a);
  for (let i = 0; i < 12; i++) { assert.equal((await x.client()('signin', { ...acc, code: x.code(secret) })).s, 200); x.tick(); }
  const good = x.code(secret), wrong = String((Number(good) + 1) % 1e6).padStart(6, '0'), seven = () => Promise.all(Array.from({ length: 7 }, (_, i) => x.client()('signin', { ...acc, code: i % 2 ? wrong : '0000000000' }))), all = [...await seven(), ...await seven()];
  assert.equal(all.filter(r => r.s === 403).length, 10); assert.equal(all.filter(r => r.s === 429).length, 4); assert.equal((await x.client()('signin', { ...acc, code: good })).s, 429);
  x.tick(3601e3); assert.equal((await x.client()('signin', { ...acc, code: x.code(secret) })).s, 200); x.app.close();
});
test('change password, turn off and delete all need the code; the change signs out other devices only', async () => {
  const x = await mk(), a = x.client(), b = x.client(); await a('signup', acc); await b('signin', acc);
  assert.equal((await a('password', { password: pw, next: 'short' })).s, 400); assert.equal((await a('password', { password: 'wrong', next: 'brand-new-pass' })).s, 403); assert.equal((await x.client()('password', { password: pw, next: 'brand-new-pass' })).s, 401);
  assert.equal((await a('password', { password: pw, next: 'brand-new-pass' })).s, 200); assert.equal((await a('me')).j.email, 'm@t.in'); assert.equal((await b('me')).j, null); assert.equal((await b('signin', acc)).s, 401);
  await wait(20); assert.match(x.out.at(-1).text, /all other devices/); assert.equal((await a('password', { password: 'brand-new-pass', next: pw })).s, 200);
  const { secret } = await turnOn(x, a); for (const [p, more] of [['password', { next: 'brand-new-pass' }], ['2fa/off', {}], ['2fa/codes', {}], ['delete-account', {}]]) { const r = await a(p, { password: pw, ...more }); assert.equal(r.s, 403, p); assert.equal(r.j.need, 'code', p); }
  assert.equal((await a('2fa/off', { password: pw, code: x.code(secret) })).s, 200); assert.equal((await b('signin', acc)).s, 200); await wait(20); assert.match(x.out.at(-1).subject, /turned off/);
  x.tick(); const again = await turnOn(x, a); assert.equal((await a('delete-account', { password: pw, code: x.code(again.secret) })).s, 200); assert.equal(x.app.db.prepare('SELECT (SELECT COUNT(*) FROM twofa)+(SELECT COUNT(*) FROM backup_codes) n').get().n, 0); x.app.close();
});
test('a password reset by email does not skip the code', async () => {
  const x = await mk(), a = x.client(), b = x.client(); await a('signup', acc); const { secret } = await turnOn(x, a); await b('forgot', { email: acc.email }); await wait(20);
  const t = /reset#([\w-]{43})/.exec(x.out.at(-1).text)[1]; assert.equal((await b('reset', { token: t, password: 'brand-new-pass' })).s, 200);
  const now = { ...acc, password: 'brand-new-pass' }; assert.equal((await b('signin', now)).j.need, 'code'); assert.equal((await b('signin', { ...now, code: x.code(secret) })).s, 200); x.app.close();
});
test('update from the live database: members and the owner sign in as before, and the server command lets a locked-out member back in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekam-')), file = path.join(dir, 'ekam.db'), old = new DatabaseSync(file); old.exec(fs.readFileSync(path.join(__dirname, 'v3-schema.sql'), 'utf8'));
  const salt = crypto.randomBytes(16), pass = salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'), token = 'a-session-from-before-the-update';
  for (const e of ['owner@t.in', 'm@t.in']) { const id = old.prepare('INSERT INTO users(email,pass,terms_at,created) VALUES(?,?,1,1)').run(e, pass).lastInsertRowid; old.prepare("INSERT INTO balances VALUES(?,'USD',777,0)").run(id); }
  old.prepare("INSERT INTO settings VALUES('owner','1')").run(); old.prepare('INSERT INTO sessions VALUES(?,1,?)').run(crypto.createHash('sha256').update(token).digest('hex'), Date.now() + 1e9); old.close();
  const x = await mk({ dbPath: file }), o = x.client(), m = x.client(), url = 'http://127.0.0.1:' + x.app.server.address().port + '/api/me';
  assert.equal((await (await fetch(url, { headers: { cookie: 'ekam=' + token } })).json()).email, 'owner@t.in'); // still signed in
  for (const [c, e] of [[o, 'owner@t.in'], [m, 'm@t.in']]) { assert.equal((await c('signin', { email: e, password: pw })).s, 200); const me = (await c('me')).j; assert.deepEqual(me.twofa, { on: false, left: 0 }); assert.equal(me.balances.find(b => b.asset === 'USD').available, 777); }
  assert.equal((await o('review')).s, 200); assert.match((await o('review', { id: 1, action: 'approve' })).j.error, /two-step/); await turnOn(x, o); assert.match((await o('review', { id: 1, action: 'approve' })).j.error, /already reviewed/);
  await turnOn(x, m); const admin = e => execFileSync(process.execPath, ['--no-warnings', path.join(__dirname, '../admin.js'), '2fa-off', e], { env: { ...process.env, DATA_DIR: dir, MAIL_USER: '', MAIL_PASS_B64: '' } }).toString();
  assert.match(admin('M@t.in'), /off for m@t\.in/); assert.match(admin('m@t.in'), /Nothing changed/); assert.equal((await m('me')).j, null); assert.equal((await m('signin', { email: 'm@t.in', password: 'nope' })).s, 401); assert.equal((await m('signin', { email: 'm@t.in', password: pw })).s, 200);
  assert.equal((await x.client()('signin', { email: 'owner@t.in', password: pw })).j.need, 'code'); x.app.close(); fs.rmSync(dir, { recursive: true });
});
