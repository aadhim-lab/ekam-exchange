'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { build } = require('../server');
const acc = { email: 'm@t.in', password: 'long-enough-1', adult: true, terms: true }, wait = ms => new Promise(r => setTimeout(r, ms));
const mk = async (over = {}) => {
  const out = [], plan = []; // plan: errors to throw first
  const transport = { sendMail: async m => { const e = plan.shift(); if (e) throw e; out.push(m); }, close() {} };
  const app = build({ dbPath: ':memory:', sample: true, domain: 'exchange.t.in', support: 'support@t.in', mail: { user: 'support@t.in', pass: 'x', perDay: 90, transport, retry: [20, 20], ...over.mail }, ...(over.off ? { mail: {} } : {}), now: over.now });
  await app.feed.start(); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + app.server.address().port;
  const client = () => { let ck = ''; return async (p, body) => { const r = await fetch(base + '/api/' + p, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie: ck }, body: body && JSON.stringify(body) }); const s = r.headers.get('set-cookie'); if (s) ck = s.split(';')[0]; return { s: r.status, j: await r.json() }; }; };
  return { app, client, out, plan, base };
};
const token = (m, kind) => new RegExp(`https://exchange\\.t\\.in/${kind}#([\\w-]{43})`).exec(m.text)[1];

test('sign-up sends one confirm link, which works once and only for confirming', async () => {
  const { app, client, out } = await mk(), c = client(); assert.equal((await c('signup', acc)).s, 200); await wait(20);
  assert.equal(out.length, 1); const m = out[0], t = token(m, 'confirm'); assert.equal(m.to, 'm@t.in'); assert.equal(m.from.address, 'support@t.in'); assert.ok(m.html.includes(t));
  assert.equal((await c('me')).j.confirmed, false); assert.equal((await c('reset', { token: t, password: 'another-long-1' })).s, 400);
  assert.equal((await client()('confirm', { token: t })).s, 200); assert.equal((await c('me')).j.confirmed, true); assert.equal((await c('confirm', { token: t })).s, 400);
  assert.equal((await c('confirm-again', {})).s, 200); await wait(20); assert.equal(out.length, 1);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM mails WHERE who LIKE '%@%'").get().n, 0); assert.equal((await c('delete-account', { password: acc.password })).s, 200); app.close();
});
test('password reset: works once, signs out everywhere, expires, and tells the member', async () => {
  let at = Date.now(); const { app, client, out } = await mk({ now: () => at }), c = client(), d = client(); await c('signup', acc); await wait(20);
  assert.deepEqual((await d('forgot', { email: 'nobody@t.in' })).j, (await d('forgot', { email: 'M@t.in' })).j); await wait(20); assert.equal(out.length, 2);
  const t = token(out[1], 'reset'); assert.equal((await d('reset', { token: t, password: 'short' })).s, 400);
  const both = await Promise.all([d('reset', { token: t, password: 'brand-new-pass' }), d('reset', { token: t, password: 'other-new-pass' })]); assert.deepEqual(both.map(r => r.s).sort(), [200, 400]);
  assert.equal((await c('me')).j, null); assert.equal((await d('signin', acc)).s, 401); const now = both[0].s === 200 ? 'brand-new-pass' : 'other-new-pass';
  assert.equal((await d('signin', { ...acc, password: now })).s, 200); assert.equal((await d('me')).j.confirmed, true); await wait(20); assert.match(out[2].subject, /was changed/);
  at += 2 * 3600e3; await d('forgot', { email: acc.email }); await wait(20); const u = token(out[3], 'reset'); at += 3601e3; assert.equal((await d('reset', { token: u, password: 'brand-new-pass' })).s, 400);
  for (const bad of [undefined, '', {}, [], 5]) assert.equal((await d('confirm', { token: bad })).s, 400); app.close();
});
test('limits: three an hour to one address, and part of the day is kept for password emails', async () => {
  const { app, client, out } = await mk({ mail: { perDay: 6 } }), c = client(); await c('signup', acc);
  for (let i = 0; i < 2; i++) assert.equal((await c('confirm-again', {})).s, 200); assert.equal((await c('confirm-again', {})).s, 429);
  assert.equal((await client()('signup', { ...acc, email: 'n@t.in' })).s, 200); const x = client(); assert.equal((await x('signup', { ...acc, email: 'o@t.in' })).s, 200); await wait(30);
  assert.equal(out.length, 4); assert.equal((await x('confirm-again', {})).s, 503); await x('forgot', { email: 'o@t.in' }); await wait(30); assert.equal(out.length, 5); app.close();
});
test('a slowed-down send is retried, a refused address is not, and no address is logged', async () => {
  const { app, client, out, plan } = await mk(), log = [], real = console.error; console.error = (...a) => log.push(a.join(' '));
  try {
    plan.push(Object.assign(new Error('x'), { responseCode: 451, response: '451 Sender domain is newly registered: rate limited, try again later.' })); await client()('signup', acc); await wait(80); assert.equal(out.length, 1);
    plan.push(Object.assign(new Error('x'), { responseCode: 550, response: '550 no such user <p@t.in>' })); assert.equal((await client()('signup', { ...acc, email: 'p@t.in' })).s, 200); await wait(80); assert.equal(out.length, 1);
  } finally { console.error = real; }
  assert.deepEqual(app.db.prepare('SELECT state FROM mails ORDER BY id').all().map(r => r.state), ['sent', 'failed']); assert.equal(log.length, 1); assert.ok(!log[0].includes('p@t.in')); app.close();
});
test('without a mailbox everything works as before', async () => {
  const { app, client, base } = await mk({ off: true }), c = client(); assert.equal((await c('signup', acc)).s, 200); assert.equal((await client()('signin', acc)).s, 200);
  assert.equal((await c('forgot', { email: acc.email })).s, 503); assert.equal((await c('confirm-again', {})).s, 503); assert.match(await (await fetch(base + '/account')).text(), /data-mail=""/); app.close();
});
