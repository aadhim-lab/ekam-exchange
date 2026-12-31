'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { build } = require('../server'), E = require('../engine');
const mk = async (over = {}) => {
  const app = build({ dbPath: ':memory:', sample: true, ...over }); await app.feed.start();
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const client = () => { let ck = ''; return async (p, body, h = {}) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie: ck, ...h }, body: body && JSON.stringify(body) }); const s = r.headers.get('set-cookie'); if (s) ck = s.split(';')[0]; const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j }; }; };
  return { app, client };
};
let uid = 0;
const user = app => { const id = Number(app.db.prepare('INSERT INTO users(email,pass,terms_at,created) VALUES(?,?,0,0)').run(`u${++uid}@t.in`, 'x').lastInsertRowid); app.engine.openAccount(id); return id; };
const setRef = (app, p) => { app.feed.snap.coins.BTC.price = p; };

test('orders match members first, by price then time, then the desk', async () => {
  const { app } = await mk(), e = app.engine, [a, b, c, d] = [1, 2, 3, 4].map(() => user(app));
  setRef(app, 100e6);
  for (const u of [a, b, c]) e.place(u, { coin: 'BTC', side: 'buy', type: 'market', qty: 5e6 });
  setRef(app, 99e6); // the desk now sells at 99.0495
  e.place(a, { coin: 'BTC', side: 'sell', type: 'limit', qty: 1e6, price: 99.04e6 });
  e.place(b, { coin: 'BTC', side: 'sell', type: 'limit', qty: 1e6, price: 99.02e6 });
  e.place(c, { coin: 'BTC', side: 'sell', type: 'limit', qty: 1e6, price: 99.02e6 });
  const o = e.place(d, { coin: 'BTC', side: 'buy', type: 'market', qty: 3.5e6 });
  assert.equal(o.status, 'filled');
  const f = app.db.prepare("SELECT price,qty,venue FROM fills WHERE order_id=? ORDER BY id").all(o.id).map(x => ({ ...x }));
  assert.deepEqual(f, [{ price: 99.02e6, qty: 1e6, venue: 'member' }, { price: 99.02e6, qty: 1e6, venue: 'member' }, { price: 99.04e6, qty: 1e6, venue: 'member' }, { price: E.askOf(99e6), qty: .5e6, venue: 'desk' }]);
  app.close();
});
test('a resting order fills when the price reaches it; cancel returns the reserve', async () => {
  const { app } = await mk(), e = app.engine, a = user(app); setRef(app, 100e6);
  const o = e.place(a, { coin: 'BTC', side: 'buy', type: 'limit', qty: 1e6, price: 90e6 }); assert.equal(o.status, 'open');
  const x = e.place(a, { coin: 'BTC', side: 'buy', type: 'limit', qty: 1e6, price: 50e6 }); e.cancel(a, x.id);
  assert.throws(() => e.cancel(a, x.id), E.OrderError);
  assert.equal(e.bal(a, 'USD').locked, E.lockFor(90e6, 1e6));
  setRef(app, 89e6); assert.equal(e.onPrice('BTC'), 1);
  assert.deepEqual({ ...e.bal(a, 'USD') }, { available: E.START_CASH - 90e6 - 90e3, locked: 0 }); assert.equal(e.bal(a, 'BTC').available, 1e6);
  app.close();
});
test('4,000 random actions never create, lose or overdraw money', async () => {
  const { app } = await mk(), e = app.engine, us = Array.from({ length: 6 }, () => user(app));
  let s = 7; const r = n => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
  let done = 0; app.db.exec('PRAGMA synchronous=OFF');
  for (let i = 0; i < 4000; i++) {
    const u = us[r(6)];
    if (i % 25 === 0) { setRef(app, 80e6 + r(40e6)); e.onPrice('BTC'); }
    else if (r(6) === 0) { const o = app.db.prepare("SELECT id FROM orders WHERE user_id=? AND status='open' ORDER BY id LIMIT 1").get(u); if (o) e.cancel(u, o.id); }
    else try { e.place(u, { coin: 'BTC', side: r(2) ? 'buy' : 'sell', type: r(3) ? 'limit' : 'market', qty: 1 + r(9e6), price: 80e6 + r(40e6) }); done++; } catch (x) { if (!(x instanceof E.OrderError)) throw x; }
  }
  assert.ok(done > 500, 'orders placed: ' + done);
  assert.ok(app.db.prepare("SELECT COUNT(*) n FROM fills WHERE venue='member'").get().n > 20, 'too few member trades');
  for (const u of us) {
    let cash = E.START_CASH, btc = 0;
    for (const f of app.db.prepare('SELECT f.* FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.user_id=?').all(u)) { const c = E.cost(f.price, f.qty); if (f.side === 'buy') { cash -= c + f.fee; btc += f.qty; } else { cash += c - f.fee; btc -= f.qty; } }
    const C = e.bal(u, 'USD'), B = e.bal(u, 'BTC'); assert.equal(C.available + C.locked, cash); assert.equal(B.available + B.locked, btc);
    const L = k => app.db.prepare("SELECT COALESCE(SUM(locked),0) n FROM orders WHERE user_id=? AND side=? AND status='open'").get(u, k).n;
    assert.equal(C.locked, L('buy')); assert.equal(B.locked, L('sell'));
  }
  app.close();
});
test('bad orders are refused, and trading stops when prices are stale', async () => {
  const { app } = await mk(), e = app.engine, a = user(app), o = { coin: 'BTC', side: 'buy', type: 'market', qty: 1000 };
  for (const bad of [{ qty: -1 }, { qty: 1.5 }, { qty: '5' }, { qty: 1e18 }, { coin: 'NOPE' }, { side: 'x' }, { type: 'limit', price: 0 }, { type: 'limit', price: NaN }, { qty: 1 }, { qty: 1e6 }, { side: 'sell' }]) assert.throws(() => e.place(a, { ...o, ...bad }), E.OrderError);
  assert.equal(e.bal(a, 'USD').available, E.START_CASH);
  app.feed.snap.at -= 30 * 60e3; assert.throws(() => e.place(a, o), /paused/); app.close();
});
test('website flow: sign up, trade, points, pause, delete', async () => {
  const { app, client } = await mk(), c = client(), d = client(), acc = { email: 'A@b.in', password: 'long-enough-1', adult: true, terms: true };
  assert.equal((await c('/api/signup', { ...acc, adult: false })).s, 400);
  assert.equal((await c('/api/signup', acc)).s, 200); assert.equal((await d('/api/signup', acc)).s, 409);
  assert.equal((await d('/api/order', { coin: 'BTC', side: 'buy', type: 'market', qty: 1000 })).s, 401);
  const r = await c('/api/order', { coin: 'BTC', side: 'buy', type: 'market', qty: 1000 }); assert.equal(r.j.status, 'filled');
  const l = await c('/api/order', { coin: 'BTC', side: 'buy', type: 'limit', qty: 1000, price: 5e10 });
  await d('/api/signup', { ...acc, email: 'z@b.in' }); assert.equal((await d('/api/cancel', { id: l.j.id })).s, 400);
  assert.equal((await c('/api/activity', { kind: 'yoga' })).j.points, 20); assert.equal((await c('/api/activity', { kind: 'yoga' })).s, 409); assert.equal((await c('/api/activity', { kind: 'constructor' })).s, 400);
  const me = (await c('/api/me')).j; assert.equal(me.ekam.points, 120); assert.equal(me.ekam.streak, 1); assert.equal(me.orders.length, 1);
  assert.equal((await c('/api/order', { coin: 'BTC' }, { origin: 'https://evil.test' })).s, 403); assert.equal((await c('/api/order', { a: 1 }, { 'content-type': 'text/plain' })).s, 415);
  app.db.exec("INSERT INTO settings VALUES('paused','1')"); assert.equal((await c('/api/order', { coin: 'BTC', side: 'buy', type: 'market', qty: 1000 })).s, 503);
  assert.equal((await d('/api/signin', { ...acc, password: 'wrong' })).s, 401);
  assert.equal((await c('/api/delete-account', { password: 'nope' })).s, 401); assert.equal((await c('/api/delete-account', { password: acc.password })).s, 200); assert.equal((await c('/api/me')).j, null);
  for (const [p, s] of [['/', 200], ['/trade/BTC', 200], ['/nope', 404], ['/../server.js', 404], ['/api/toString', 404]]) assert.equal((await c(p)).s, s, p);
  app.close();
});
test('repeated wrong passwords are blocked', async () => {
  const { app, client } = await mk(), c = client(); let last; for (let i = 0; i < 9; i++) last = await c('/api/signin', { email: 'q@q.in', password: 'x' }); assert.equal(last.s, 429); app.close();
});

test('live price feed: reads real response fields, survives outages, never invents prices', async () => {
  const real = global.fetch; let up = true, seen = [];
  global.fetch = async (u, o) => { if (!String(u).includes('coingecko')) return real(u, o); seen.push(o.headers['x-cg-demo-api-key']); if (!up) return new Response('', { status: 429 });
    return Response.json(String(u).includes('simple/price') ? { tether: { inr: 88.5 } } : [{ id: 'bitcoin', current_price: 90000.5, price_change_percentage_24h: -1, high_24h: 1, low_24h: 1, total_volume: 5, market_cap: 6, sparkline_in_7d: { price: [1, 2] } }]); };
  try {
    const { app: b } = await mk({ sample: false, key: 'k', everyMs: 1e9 });
    assert.equal(b.feed.ref('BTC'), 90000.5e6); assert.equal(b.feed.snap.inr, 88.5); assert.equal(b.feed.ref('ETH'), undefined); assert.equal(seen[0], 'k');
    up = false; await b.feed.start(); assert.equal(b.feed.ref('BTC'), 90000.5e6); b.close();
  } finally { global.fetch = real; }
});
