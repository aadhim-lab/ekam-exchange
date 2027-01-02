'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { DatabaseSync } = require('node:sqlite'), { build } = require('../server'), { codeAt } = require('../twofa');
const pw = 'long-enough-1', acc = { email: 'm@t.in', password: pw, adult: true, terms: true }, wait = ms => new Promise(r => setTimeout(r, ms));
const mk = async (over = {}) => {
  const c = { at: Date.now() }, out = [], app = build({ dbPath: ':memory:', sample: true, proxy: true, domain: 'exchange.t.in', now: () => c.at, mail: { user: 's@t.in', pass: 'x', perDay: 90, transport: { sendMail: async m => { out.push(m); }, close() {} } }, ...over });
  await app.feed.start(); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const port = app.server.address().port;
  const client = (ip = '9.9.9.9') => { let ck = ''; return async (p, body, h = {}) => { const r = await fetch(`http://127.0.0.1:${port}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), 'x-forwarded-for': ip, cookie: ck, ...h }, body: body && JSON.stringify(body) }); const s = r.headers.get('set-cookie'); if (s) ck = s.split(';')[0]; return { s: r.status, j: await r.json() }; }; };
  return { app, client, out, port, code: s => codeAt(s, Math.floor(c.at / 30e3)), tick: (ms = 30e3) => { c.at += ms; } };
};
const quiet = async fn => { const real = console.error, log = []; console.error = (...a) => log.push(a.join(' ')); try { return [await fn(), log.join('\n')]; } finally { console.error = real; } };
const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekam-')); t.after(() => fs.rmSync(dir, { recursive: true })); return { dir, db: path.join(dir, 'ekam.db'), key: path.join(dir, 'twofa.key') }; };
const turnOn = async (x, c) => { const { secret } = (await c('2fa/start', { password: pw })).j, r = await c('2fa/on', { code: x.code(secret) }); assert.equal(r.s, 200); x.tick(); return { secret, codes: r.j.codes }; };

test('app keys are encrypted in the database and in a backup, and still work after a restart', async t => {
  const f = tmp(t); let x = await mk({ dbPath: f.db }); const a = x.client(); await a('signup', acc); const { secret } = await turnOn(x, a);
  assert.equal(fs.statSync(f.key).mode & 0o777, 0o600); const copy = path.join(f.dir, 'backup.db'); x.app.db.prepare('VACUUM INTO ?').run(copy); x.app.close();
  for (const n of fs.readdirSync(f.dir)) assert.ok(!fs.readFileSync(path.join(f.dir, n)).includes(secret), n);
  assert.ok(!fs.readFileSync(copy).includes(fs.readFileSync(f.key, 'utf8').trim()));
  x = await mk({ dbPath: f.db }); x.tick(60e3); assert.equal((await x.client()('signin', { ...acc, code: x.code(secret) })).s, 200); x.app.close();
});
test('keys saved before the update are encrypted at the first start, and the member signs in with the same app', async t => {
  const f = tmp(t); let x = await mk({ dbPath: f.db }); const a = x.client(); await a('signup', acc); const { secret } = await turnOn(x, a); x.app.close();
  const old = new DatabaseSync(f.db); old.prepare('UPDATE twofa SET secret=?').run(secret); old.close(); fs.rmSync(f.key); // what the live server holds today
  x = await mk({ dbPath: f.db }); assert.match(x.app.db.prepare('SELECT secret FROM twofa').get().secret, /^v1:/); x.tick(60e3); assert.equal((await x.client()('signin', { ...acc, code: x.code(secret) })).s, 200); x.app.close();
});
test('a missing, damaged or wrong key file is never replaced; backup codes still work, and the right file repairs it', async t => {
  const f = tmp(t); let x = await mk({ dbPath: f.db }); const a = x.client(); await a('signup', acc); await x.client()('signup', { ...acc, email: 'n@t.in' }); const { secret, codes } = await turnOn(x, a); x.app.close(); const good = fs.readFileSync(f.key);
  let i = 0; for (const [bad, why] of [[null, /missing/], ['oops', /damaged/], ['ab'.repeat(32), /another database/]]) {
    bad ? fs.writeFileSync(f.key, bad) : fs.rmSync(f.key); const [y, log] = await quiet(() => mk({ dbPath: f.db })); assert.match(log, why); y.tick(60e3);
    const r = await y.client()('signin', { ...acc, code: y.code(secret) }); assert.equal(r.s, 503); assert.match(r.j.error, /backup code/); assert.equal((await y.client()('signin', { ...acc, code: codes[i++] })).s, 200);
    const n = y.client(); assert.equal((await n('signin', { ...acc, email: 'n@t.in' })).s, 200); assert.equal((await n('2fa/start', { password: pw })).s, 503); // no new setups with a key that will be thrown away
    y.app.close(); if (bad) assert.equal(fs.readFileSync(f.key, 'utf8'), bad); else assert.ok(!fs.existsSync(f.key));
  }
  fs.writeFileSync(f.key, good); x = await mk({ dbPath: f.db }); x.tick(120e3); assert.equal((await x.client()('signin', { ...acc, code: x.code(secret) })).s, 200);
  x.app.twofa.off(1); x.app.close(); fs.rmSync(f.key); x = await mk({ dbPath: f.db }); assert.ok(fs.existsSync(f.key)); x.app.close(); // nothing left to read, so a new key is made
});
test('an encrypted key copied to another account does not work there', async () => {
  const x = await mk(), a = x.client(), b = x.client(); await a('signup', acc); await b('signup', { ...acc, email: 'n@t.in' }); const one = await turnOn(x, a); await turnOn(x, b);
  x.app.db.exec('UPDATE twofa SET last=0,secret=(SELECT secret FROM twofa WHERE user_id=1) WHERE user_id=2'); x.tick(60e3); assert.equal((await x.client()('signin', { ...acc, email: 'n@t.in', code: x.code(one.secret) })).s, 503); x.app.close();
});
test('changing address does not give endless password guesses, and right passwords do not count', async () => {
  const x = await mk(); await x.client()('signup', acc); const from = (i, password, email = acc.email) => x.client('10.0.0.' + i)('signin', { email, password });
  for (let i = 0; i < 3; i++) assert.equal((await from(200 + i, pw)).s, 200);
  for (const e of [acc.email, 'nobody@t.in']) { const all = []; for (let i = 0; i < 104; i += 8) all.push(...await Promise.all(Array.from({ length: 8 }, (_, k) => from(i + k, 'wrong', e)))); assert.equal(all.filter(r => r.s === 401).length, 100, e); assert.equal(all.filter(r => r.s === 429).length, 4, e); }
  assert.equal((await x.client('10.0.1.1')('signup', { ...acc, email: 'n@t.in' })).s, 200); assert.equal((await from(250, pw, 'n@t.in')).s, 200); x.app.close();
});
test('passwords that guessers try first are refused, ordinary ones are not', async () => {
  const x = await mk(); let n = 0; const up = (password, email = `u${n++}@t.in`) => x.client()('signup', { ...acc, email, password });
  for (const p of ['1234567890', '0987654321', 'aaaaaaaaaaaa', 'Password123', 'password@2026', 'qwertyuiop', 'Bitcoin12345', 'ekamexchange1']) assert.equal((await up(p)).s, 400, p);
  assert.equal((await up('priyasharma1', 'priya.sharma@t.in')).s, 400); assert.equal((await up('priya.s@example.in', 'priya.s@example.in')).s, 400);
  for (const p of ['mango train river', 'x7Kp2mQ9vT', '9840012345', 'मेरा-लंबा-पासवर्ड', 'passing-cloud-77']) assert.equal((await up(p)).s, 200, p); x.app.close();
});
test('a password change that was waiting cannot undo a reset', async () => {
  const x = await mk(), a = x.client(); await a('signup', acc); const real = x.app.twofa.prove, reset = () => x.app.db.exec("UPDATE users SET pass='reset'"), pass = () => x.app.db.prepare('SELECT pass FROM users').get().pass, old = pass();
  x.app.twofa.prove = async (...v) => { await real(...v); reset(); }; assert.equal((await a('password', { password: pw, next: 'attackers-choice-9' })).s, 409); assert.equal(pass(), 'reset'); // the reset lands while the code is checked
  x.app.db.prepare('UPDATE users SET pass=?').run(old); x.app.twofa.prove = async (...v) => { await real(...v); setImmediate(reset); }; assert.equal((await a('password', { password: pw, next: 'attackers-choice-9' })).s, 409); assert.equal(pass(), 'reset'); x.app.close(); // or while the new password is scrambled
});
test('one mailbox cannot be flooded through plus signs or dots, and safety notices keep their place', async () => {
  const x = await mk({ mail: { user: 's@t.in', pass: 'x', perDay: 10, transport: { sendMail: async m => { x.out.push(m); }, close() {} } } });
  for (const e of ['some.one@gmail.com', 'someone+1@gmail.com', 'so.meone+2@googlemail.com', 'someone+3@gmail.com', 'someone+4@gmail.com']) assert.equal((await x.client()('signup', { ...acc, email: e })).s, 200); await wait(30); assert.equal(x.out.length, 3);
  const a = x.client(); await a('signup', acc); for (let i = 0; i < 4; i++) await x.client()('signup', { ...acc, email: `f${i}@t.in` }); for (let i = 0; i < 4; i++) await x.client()('forgot', { email: `f${i}@t.in` }); await wait(30); assert.equal(x.out.length, 9);
  assert.equal((await a('password', { password: pw, next: 'brand-new-pass' })).s, 200); await wait(30); assert.match(x.out.at(-1).subject, /was changed/); x.app.close();
});
test('coin checks cannot use up the price service for everyone', async () => {
  const real = global.fetch; let n = 0; global.fetch = async (u, o) => { if (!String(u).includes('coingecko')) return real(u, o); n++; return Response.json([]); };
  try { const x = await mk(); let last; for (let k = 0; k < 4; k++) { const c = x.client(); await c('signup', { ...acc, email: `c${k}@t.in` }); for (let i = 0; i < 10; i++) last = await c('coins', { declare: true, about: 'x'.repeat(50), cg: 'some-coin' }); } assert.equal(n, 30); assert.equal(last.s, 503); assert.match(last.j.error, /tomorrow/); x.app.close(); } finally { global.fetch = real; }
});
test('odd requests get a clear refusal, not a server error', async () => {
  const x = await mk(), a = x.client(); await a('signup', acc); const raw = p => new Promise((ok, no) => http.request({ port: x.port, path: p }, r => { r.resume(); ok(r.statusCode); }).on('error', no).end());
  const [, log] = await quiet(async () => {
    for (const o of ['null', 'nonsense', 'https://evil.test']) assert.equal((await a('activity', { kind: 'yoga' }, { origin: o })).s, 403, o);
    assert.equal(await raw('//'), 404); assert.equal(await raw('*'), 400); assert.equal(await raw('/markets'), 200);
    for (const [p, b] of [['activity', { kind: ['yoga'] }], ['rewards', { id: ['welcome'] }]]) assert.equal((await a(p, b)).s, 400, p);
  }); assert.equal(log, '');
  x.app.feed.board.coins.push({ id: 'odd', sym: 'ODD', name: "A$'B<i>" }); assert.match(await (await fetch(`http://127.0.0.1:${x.port}/price/odd`)).text(), /<title>A\$'B&lt;i&gt; \(ODD\) price/); x.app.close();
});
