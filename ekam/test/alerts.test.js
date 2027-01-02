'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { build } = require('../server'), Alerts = require('../alerts');
async function mk() {
  const app = build({ dbPath: ':memory:', sample: true }); await app.feed.start(); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + app.server.address().port; let n = 0;
  const member = async () => { let ck = ''; const call = async (p, body) => { const r = await fetch(base + '/api/' + p, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie: ck }, body: body && JSON.stringify(body) }); ck = r.headers.get('set-cookie')?.split(';')[0] || ck; return { s: r.status, j: await r.json() }; }; assert.equal((await call('signup', { email: `a${++n}@t.in`, password: 'long-enough-1', adult: true, terms: true })).s, 200); return call; };
  return { app, base, member, move: (p, c = 'BTC') => { app.feed.snap.coins[c].price = p; app.alerts.check(); } };
}
test('an alert triggers once, at or past its price, and is shown only to its owner until dismissed', async () => {
  const { app, member, move } = await mk(), a = await member(), b = await member(); move(100e6);
  const up = (await a('alerts', { coin: 'BTC', side: 'above', price: 110e6 })).j.id, down = (await a('alerts', { coin: 'BTC', side: 'below', price: 90e6 })).j.id; await a('alerts', { coin: 'ETH', side: 'above', price: 9e12 });
  move(109.99e6); move(90.01e6); assert.deepEqual((await a('me')).j.alerts, []);
  move(110e6); let got = (await a('me')).j.alerts; assert.equal(got.length, 1); assert.equal(got[0].id, up); assert.equal(got[0].hit_price, 110e6); const at = got[0].hit_at;
  move(120e6); assert.equal((await a('alerts/new')).j[0].hit_price, 110e6); assert.equal((await a('alerts/new')).j[0].hit_at, at);
  move(85e6); assert.deepEqual((await a('alerts/new')).j.map(x => x.id).sort(), [up, down].sort());
  assert.deepEqual((await b('alerts')).j, []); assert.equal((await b('alerts/seen', { ids: [up, down] })).s, 200); assert.equal((await b('alerts/delete', { id: up })).s, 400); assert.equal((await a('alerts/new')).j.length, 2);
  await a('alerts/seen', { ids: [up] }); assert.deepEqual((await a('alerts/new')).j.map(x => x.id), [down]); assert.equal((await a('alerts')).j.length, 3);
  assert.equal((await a('alerts/delete', { id: down })).s, 200); assert.equal((await a('alerts/new')).j.length, 0);
  assert.equal((await a('me')).j.orders.length + (await a('me')).j.fills.length, 0); app.close();
});
test('a price update from the feed triggers alerts, and an old price does not', async () => {
  const { app, member } = await mk(), a = await member(), now = app.feed.snap.coins.BTC.price; app.feed.stop();
  await a('alerts', { coin: 'BTC', side: 'above', price: now + 1e6 }); const row = p => [{ id: 'bitcoin', current_price: p / 1e6 }];
  app.feed.apply(row(now), 85); assert.equal((await a('alerts/new')).j.length, 0); app.feed.apply(row(now + 2e6), 85); assert.equal((await a('alerts/new')).j.length, 1);
  await a('alerts', { coin: 'BTC', side: 'above', price: now + 3e6 }); const c = app.feed.snap.coins.BTC; c.price = now + 5e6; c.at = Date.now() - 30 * 60e3; app.alerts.check(); assert.equal((await a('alerts/new')).j.length, 1);
  assert.equal((await a('alerts', { coin: 'BTC', side: 'above', price: now + 9e6 })).s, 400); app.close();
});
test('bad alerts are refused, and the lists stay small', async () => {
  const { app, base, member, move } = await mk(), a = await member(); move(100e6); const add = o => a('alerts', { coin: 'BTC', side: 'above', price: 200e6, ...o });
  for (const o of [{ coin: 'PEKAM' }, { coin: 'NOPE' }, { coin: 'constructor' }, { coin: {} }, { side: 'x' }, { price: 0 }, { price: 1.5 }, { price: '200' }, { price: 1e15 }, { price: 100e6 }, { side: 'below' }]) assert.equal((await add(o)).s, 400, JSON.stringify(o));
  assert.equal((await add()).s, 200); assert.equal((await add()).s, 409); assert.equal((await a('alerts/seen', { ids: 'x' })).s, 200);
  for (const [p, body] of [['alerts'], ['alerts/new'], ['alerts', {}], ['alerts/delete', {}], ['alerts/seen', {}]]) assert.equal((await fetch(`${base}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body && '{}' })).status, 401, p);
  const id = app.db.prepare('SELECT user_id u FROM alerts').get().u, put = app.db.prepare("INSERT INTO alerts(user_id,coin,side,price,created,hit_at,hit_price) VALUES(?,'BTC','above',?,0,?,?)");
  for (let i = 1; i < Alerts.MAX_WAITING; i++) put.run(id, 300e6 + i, null, null); for (let i = 1; i <= 40; i++) put.run(id, 1, i, 1);
  assert.match((await add({ price: 250e6 })).j.error, /20 alerts/); const w = (await a('alerts')).j[0].id; await a('alerts/delete', { id: w }); assert.equal((await add({ price: 250e6 })).s, 200);
  const l = (await a('alerts')).j, hit = l.filter(x => x.hit_at); assert.equal(l.length, Alerts.MAX_WAITING + Alerts.KEEP); assert.equal(hit[0].hit_at, 40); assert.equal(hit.at(-1).hit_at, 11);
  assert.equal((await a('delete-account', { password: 'long-enough-1' })).s, 200); assert.equal(app.db.prepare('SELECT COUNT(*) n FROM alerts').get().n, 0); app.close();
});
