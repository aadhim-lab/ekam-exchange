'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite'), { build, today } = require('../server'), E = require('../engine');
const CG = { pepecoin: { id: 'pepecoin', symbol: 'pppp', name: 'Pepper <b>', current_price: 2.5, total_volume: 5e6, market_cap: 5e7 }, tiny: { id: 'tiny', symbol: 'tiny', name: 'Tiny', current_price: 1e-7 }, clone: { id: 'clone', symbol: 'btc', name: 'Fake', current_price: 1 } };
const mk = async (over = {}) => {
  let clock = Date.now(); const app = build({ dbPath: ':memory:', sample: true, now: () => clock, ...over });
  app.feed.get = async p => { if (over.down) throw new Error('down'); if (p.startsWith('/search')) return { coins: [{ name: 'Popular', symbol: 'POP', market_cap_rank: 90 }] }; const r = CG[new URL('http://x' + p).searchParams.get('ids')]; return r ? [r] : []; };
  await app.feed.start(); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + app.server.address().port;
  const client = () => { let ck = ''; return async (p, body) => { const r = await fetch(base + '/api/' + p, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie: ck }, body: body && JSON.stringify(body) }); const s = r.headers.get('set-cookie'); if (s) ck = s.split(';')[0]; return { s: r.status, j: await r.json() }; }; };
  return { app, client, wait: ms => { clock += ms; } };
};
let n = 0;
const user = app => { const email = `f${++n}@t.in`, id = Number(app.db.prepare('INSERT INTO users(email,pass,terms_at,created) VALUES(?,?,0,0)').run(email, 'x').lastInsertRowid); app.engine.openAccount(id); return { id, email }; };
const price = (app, p, c = 'BTC') => { app.feed.snap.coins[c].price = p; };
const move = (app, p, c = 'BTC') => { price(app, p, c); app.engine.onPrice(c); app.features.tick(); };
const plan = (app, id) => app.db.prepare('SELECT * FROM plans WHERE id=?').get(id);
// Every balance must equal start + rewards + the sum of fills, and every reserve must equal the open orders behind it.
function audit(app) {
  for (const { id: u } of app.db.prepare('SELECT id FROM users').all()) {
    const own = { USD: E.START_CASH };
    for (const c of app.db.prepare('SELECT * FROM credits WHERE user_id=?').all(u)) { own.USD += c.cash; if (c.kind === 'pekam') own.PEKAM = 1e9; }
    for (const f of app.db.prepare('SELECT f.* FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.user_id=?').all(u)) { const c = E.cost(f.price, f.qty), k = f.side === 'buy' ? 1 : -1; own.USD -= k * c + f.fee; own[f.coin] = (own[f.coin] || 0) + k * f.qty; }
    for (const b of app.db.prepare('SELECT * FROM balances WHERE user_id=?').all(u)) {
      assert.equal(b.available + b.locked, own[b.asset] || 0, `${u} ${b.asset}`);
      assert.equal(b.locked, app.db.prepare("SELECT COALESCE(SUM(locked),0) n FROM orders WHERE user_id=? AND status='open' AND CASE side WHEN 'buy' THEN 'USD' ELSE coin END=?").get(u, b.asset).n);
    }
    const p = app.features.portfolio({ id: u }); assert.equal(p.profit, p.real + p.unreal, 'profit adds up');
  }
}

test('rewards are given once, exactly, and not to a second account with the same mailbox', async () => {
  const { app, client } = await mk(), a = client(), b = client(), acc = { password: 'long-enough-1', adult: true, terms: true };
  const s = (await a('signup', { ...acc, email: 'some.one@gmail.com' })).j; assert.equal(s.start, 12500e6); assert.deepEqual(s.bonus, { cash: 2500e6, points: 100 });
  assert.equal((await b('signup', { ...acc, email: 'someone+2@gmail.com' })).j.bonus, null); assert.equal((await b('rewards', { id: 'welcome' })).s, 409); assert.equal((await b('me')).j.start, 10000e6);
  assert.equal((await a('rewards', { id: 'welcome' })).s, 409); assert.equal((await a('rewards', { id: 'trade' })).s, 400); assert.equal((await a('rewards', { id: 'constructor' })).s, 400);
  for (const coin of ['BTC', 'ETH', 'SOL']) assert.equal((await a('order', { coin, side: 'buy', type: 'market', qty: 1e4 })).s, 200);
  assert.equal((await a('rewards', { id: 'trade' })).s, 200); assert.equal((await a('rewards', { id: 'trade' })).s, 409); assert.equal((await a('rewards', { id: 'mix' })).s, 200);
  const me = (await a('me')).j; assert.equal(me.start, 13500e6); assert.equal(me.ekam.points, 175); assert.equal((await client()('rewards')).j.length, 6);
  const u = app.db.prepare("SELECT id FROM users WHERE email LIKE 'some.%'").get().id; for (let i = 1; i < 9; i++) app.db.prepare("INSERT INTO activities VALUES(?,?,'yoga',20)").run(u, today(Date.now() - i * 864e5)); assert.equal((await a('rewards', { id: 'streak' })).s, 200);
  audit(app); app.close();
});
test('repeat plan: buys on time, once after downtime, waits while paused or prices are old, and stops cleanly', async () => {
  const { app, wait } = await mk(), f = app.features, u = user(app); price(app, 100e6);
  const { id } = f.newPlan(u, { kind: 'repeat', coin: 'BTC', amount: 100e6, every: 'day', runs: 4 }); const buys = () => app.db.prepare('SELECT COUNT(*) n FROM plan_orders WHERE plan_id=?').get(id).n;
  assert.equal(buys(), 1); f.tick(); assert.equal(buys(), 1); wait(864e5); f.tick(); f.tick(); assert.equal(buys(), 2);
  app.db.exec("INSERT INTO settings VALUES('paused','1')"); wait(5.5 * 864e5); f.tick(); assert.equal(buys(), 2); app.db.exec("DELETE FROM settings WHERE k='paused'");
  const at = app.feed.snap.at; app.feed.snap.at -= 36e5; f.tick(); assert.equal(buys(), 2); app.feed.snap.at = at;
  f.tick(); f.tick(); assert.equal(buys(), 3); wait(864e5); f.tick(); assert.equal(buys(), 4); assert.equal(plan(app, id).status, 'done');
  const spent = app.db.prepare('SELECT price,qty,fee FROM fills').all().map(x => E.cost(x.price, x.qty) + x.fee); assert.ok(spent.every(x => x <= 100e6 && x > 99.9e6), String(spent));
  const p2 = f.newPlan(u, { kind: 'repeat', coin: 'BTC', amount: 9000e6, every: 'hour' }); wait(36e5); f.tick(); assert.equal(plan(app, p2.id).status, 'stopped'); assert.match(plan(app, p2.id).note, /Not enough practice cash/);
  assert.throws(() => f.newPlan(u, { kind: 'repeat', coin: 'PEKAM', amount: 1e8, every: 'day' })); audit(app); app.close();
});
test('stop-loss and take-profit sell once at the live price, and only what is available', async () => {
  const { app } = await mk(), f = app.features, u = user(app), mine = () => app.engine.bal(u.id, 'BTC').available; price(app, 100e6); app.engine.place(u.id, { coin: 'BTC', side: 'buy', type: 'market', qty: 10e6 });
  const g = (o = {}) => f.newPlan(u, { kind: 'guard', coin: 'BTC', qty: 4e6, low: 90e6, high: 120e6, ...o }).id;
  for (const bad of [{ low: 100e6 }, { high: 100e6 }, { low: null, high: null }, { qty: 11e6 }, { qty: -1 }, { low: '9' }]) assert.throws(() => g(bad));
  const a = g(), b = g({ low: null }), c = g({ qty: 10e6, high: null }); move(app, 95e6); assert.equal(mine(), 10e6);
  move(app, 89e6); assert.equal(mine(), 0); assert.equal(plan(app, a).status, 'done'); assert.match(plan(app, c).note, /Only the available/);
  move(app, 121e6); assert.match(plan(app, b).note, /no BTC was available/); assert.equal(app.db.prepare("SELECT price FROM fills WHERE side='sell' LIMIT 1").get().price, E.bidOf(89e6)); audit(app); app.close();
});
test('grid: sells higher, buys lower, earns after fees, survives a restart and gives everything back when stopped', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ekam-')), 'x.db'); let { app } = await mk({ dbPath: file }); const u = user(app); price(app, 100e6);
  for (const bad of [{ low: 101e6 }, { high: 99e6 }, { levels: 20, low: 99e6, high: 101e6 }, { amount: 50e6 }, { levels: 21 }]) assert.throws(() => app.features.newPlan(u, { kind: 'grid', coin: 'BTC', low: 80e6, high: 120e6, levels: 8, amount: 4000e6, ...bad }));
  const { id } = app.features.newPlan(u, { kind: 'grid', coin: 'BTC', low: 80e6, high: 120e6, levels: 8, amount: 4000e6 }); audit(app);
  const live = () => app.db.prepare("SELECT COUNT(*) n FROM orders WHERE status='open'").get().n; assert.equal(live(), 8);
  const oid = app.db.prepare('SELECT order_id o FROM grid_slots').get().o; assert.ok(app.features.inPlan(u.id, oid));
  for (const p of [94, 101, 94, 101]) move(app, p * 1e6);
  app.close(); ({ app } = await mk({ dbPath: file })); for (const p of [94, 101, 94, 101, 125, 100]) { move(app, p * 1e6); assert.equal(live(), 8); audit(app); }
  assert.ok(app.features.portfolio(u).profit > 0); app.features.stopPlan(u, id); assert.equal(live(), 0); assert.equal(app.engine.bal(u.id, 'USD').locked, 0); assert.throws(() => app.features.stopPlan(u, id)); audit(app); app.close();
});
test('practice EKAM: one gift, members set the price, and it never counts as profit', async () => {
  const { app } = await mk(), f = app.features, [a, b] = [user(app), user(app)], e = app.engine, o = (u, side, p, qty = 10e6, type = 'limit') => e.place(u.id, { coin: 'PEKAM', side, type, qty, price: p });
  f.pekamClaim(a, 'x'); assert.throws(() => f.pekamClaim(a, 'x')); f.pekamClaim(b, 'x'); assert.throws(() => o(a, 'sell', 1e6, 10e6, 'market'), /limit orders only/);
  assert.equal(f.routes['GET /api/practice-ekam']({}).last, null); o(a, 'sell', 500e6); assert.equal(f.routes['GET /api/practice-ekam']({}).last, null); assert.equal(o(b, 'buy', 600e6).status, 'filled');
  assert.equal(f.routes['GET /api/practice-ekam']({}).last.price, 500e6); assert.equal(f.portfolio(a).profit, 0); assert.equal(f.portfolio(b).profit, 0); audit(app); app.close();
});
test('leaderboard is opt-in, shows no email, ranks by percent and refuses staff names', async () => {
  const { app, client } = await mk(), c = client(); price(app, 100e6); await c('signup', { email: 'lead@t.in', password: 'long-enough-1', adult: true, terms: true }); await c('order', { coin: 'BTC', side: 'buy', type: 'market', qty: 50e6 });
  assert.equal((await c('leaders')).j.top.length, 0); for (const nick of ['Ek4m_Team', 'adm1n', 'a b', '<b>x', 'supp0rt']) assert.equal((await c('profile', { show: true, nick })).s, 400, nick);
  assert.equal((await c('profile', { show: true, nick: 'Asha_1' })).s, 200); price(app, 110e6); const l = (await c('leaders')).j; assert.equal(l.top[0].nick, 'Asha_1'); assert.ok(l.top[0].pct > 3.9 && l.top[0].pct < 4); assert.ok(!JSON.stringify(l).includes('@')); assert.ok(l.you.you);
  app.features.snapshot(true); assert.equal(app.db.prepare('SELECT COUNT(*) n FROM equity').get().n, 1);
  app.db.exec('UPDATE profiles SET show=0'); assert.equal((await c('profile', { show: true, nick: 'Other' })).s, 403); app.close();
});
test('member coins: checks, owner approval, trading only with a real listing, removal', async () => {
  const { app, client } = await mk(), c = client(), o = client(), acc = { password: 'long-enough-1', adult: true, terms: true }, about = 'A community coin that pays for tree planting in our town.', own = { sym: 'TREE', name: 'Tree Coin', about, chain: 'none', declare: true };
  await c('signup', { ...acc, email: 'c@t.in' }); await o('signup', { ...acc, email: 'o@t.in' });
  for (const [x, m] of [[{ declare: 0 }, /Confirm/], [{ sym: 'BTC' }, /well-known/], [{ name: 'B1tcoin' }, /well-known/], [{ name: 'EK4M Gold' }, /Ekam name/], [{ sym: 'EKAMX' }, /Ekam name/], [{ sym: 'POP' }, /belongs to Popular/], [{ website: 'javascript:alert(1)' }, /https/], [{ website: 'http://a.com' }, /https/], [{ website: 'https://ekamcoin.xyz' }, /Ekam name/], [{ chain: 'solana', contract: '0x1' }, /valid Solana/], [{ about: 'short' }, /40/], [{ cg: 'bitcoin' }, /already lists/], [{ cg: 'nope' }, /no live price/], [{ cg: 'tiny' }, /below/]]) { const r = await c('coins', { ...own, ...x }); assert.equal(r.s, 400, JSON.stringify(x)); assert.match(r.j.error, m); app.features; }
  app.close();
  const z = await mk(), p = z.client(), w = z.client(); await p('signup', { ...acc, email: 'c@t.in' }); await w('signup', { ...acc, email: 'o@t.in' });
  assert.equal((await p('coins', own)).s, 200); assert.equal((await p('coins', own)).s, 409); assert.equal((await p('coins', { ...own, cg: 'clone' })).s, 409); assert.equal((await p('coins', { ...own, cg: 'https://www.coingecko.com/en/coins/pepecoin' })).s, 200);
  assert.equal((await z.client()('coins')).j.coins.length, 0); assert.equal((await w('review')).s, 403); assert.equal((await p('review', { id: 1, action: 'approve' })).s, 403);
  z.app.db.exec("INSERT INTO settings SELECT 'owner',id FROM users WHERE email='o@t.in'; INSERT INTO twofa SELECT id,'A','00',1,0 FROM users WHERE email='o@t.in'"); const list = (await w('review')).j; assert.equal(list.length, 2); assert.ok(list[0].checks.length > 2);
  assert.equal((await w('review', { id: 1, action: 'reject' })).s, 400); for (const x of list) assert.equal((await w('review', { id: x.id, action: 'approve' })).s, 200); await new Promise(r => setTimeout(r, 20));
  assert.equal((await p('order', { coin: 'TREE', side: 'buy', type: 'limit', qty: 1e6, price: 1e6 })).s, 400); assert.equal((await p('order', { coin: 'PPPP', side: 'buy', type: 'market', qty: 5e6 })).s, 200);
  assert.ok((await p('markets')).j.coins.PPPP.community); assert.equal((await p('plans', { kind: 'repeat', coin: 'PPPP', amount: 1e7, every: 'day' })).s, 200); assert.equal((await p('order', { coin: 'PPPP', side: 'buy', type: 'limit', qty: 5e6, price: 1e6 })).j.status, 'open');
  const id = list.find(x => x.sym === 'PPPP').id; assert.equal((await w('review', { id, action: 'hide' })).s, 200); const me = (await p('me')).j; assert.equal(me.orders.length, 0); assert.equal((await p('plans')).j[0].status, 'stopped');
  assert.match((await p('order', { coin: 'PPPP', side: 'buy', type: 'market', qty: 5e6 })).j.error, /only be sold/); assert.equal((await p('order', { coin: 'PPPP', side: 'sell', type: 'market', qty: 5e6 })).s, 200);
  audit(z.app); assert.equal((await p('delete-account', { password: acc.password })).s, 200); assert.equal((await z.client()('coins')).j.coins[0].sym, 'TREE'); z.app.close();
  const d = await mk({ down: true }), v = d.client(); await v('signup', { ...acc, email: 'c@t.in' }); const r = await v('coins', own); assert.equal(r.s, 200); assert.ok(r.j.checks.some(x => /not checked/.test(x.text) && x.state === 'look')); d.app.close();
});
test('3,000 random actions with bonuses, plans, added coins and practice EKAM keep every balance exact', async () => {
  const { app, wait } = await mk(), f = app.features, e = app.engine, us = Array.from({ length: 6 }, () => user(app)); app.db.exec('PRAGMA synchronous=OFF');
  app.db.exec("INSERT INTO coins(sym,name,cg,about,website,chain,contract,status,checks,created) VALUES('PPPP','P','pepecoin','','','none','','approved','[]',0)"); await app.feed.refresh();
  let s = 11; const r = m => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % m; };
  let ok = 0, made = {}; price(app, 100e6); price(app, 100e6, 'PPPP');
  const { OrderError } = E, soft = fn => { try { fn(); ok++; return true; } catch (x) { if (!(x instanceof OrderError) && !x.code) throw x; } };
  for (const u of us) { app.engine.tx(() => f.grant(u, 'welcome')); f.pekamClaim(u, 'x' + u.id); }
  for (let i = 0; i < 3000; i++) {
    const u = us[r(6)], coin = r(2) ? 'BTC' : 'PPPP', ref = app.feed.snap.coins[coin].price, a = r(12);
    if (a < 3) move(app, 80e6 + r(40e6), coin); else if (a === 3) { wait(r(40) * 36e5); f.tick(); }
    else if (a === 4) { const o = app.db.prepare("SELECT id FROM orders WHERE user_id=? AND status='open' ORDER BY id LIMIT 1").get(u.id); if (o && !f.inPlan(u.id, o.id)) e.cancel(u.id, o.id); }
    else if (a === 5 && r(3) === 0) { const p = app.db.prepare("SELECT id FROM plans WHERE user_id=? AND status='active'").get(u.id); if (p) f.stopPlan(u, p.id); }
    else if (a === 6) soft(() => { f.newPlan(u, { kind: 'grid', coin, low: ref - 1 - r(20e6), high: ref + 1 + r(20e6), levels: 2 + r(6), amount: 60e6 + r(900e6) }); made.grid = 1 + (made.grid || 0); });
    else if (a === 7) soft(() => { f.newPlan(u, { kind: 'repeat', coin, amount: 10e6 + r(90e6), every: ['hour', 'day'][r(2)], runs: r(2) ? 1 + r(9) : null }); made.repeat = 1 + (made.repeat || 0); });
    else if (a === 8) soft(() => { f.newPlan(u, { kind: 'guard', coin, qty: 1e5 + r(5e6), low: ref - 1 - r(9e6), high: ref + 1 + r(9e6) }); made.guard = 1 + (made.guard || 0); });
    else if (a === 9) soft(() => e.place(u.id, { coin: 'PEKAM', side: r(2) ? 'buy' : 'sell', type: 'limit', qty: 1e6 + r(20e6), price: 1e6 + r(3e6) }));
    else { soft(() => e.place(u.id, { coin, side: r(2) ? 'buy' : 'sell', type: r(3) ? 'limit' : 'market', qty: 1 + r(6e6), price: 80e6 + r(40e6) })); f.grids(); }
    if (i % 250 === 0) audit(app);
  }
  audit(app); assert.ok(ok > 800, 'done ' + ok); assert.ok(made.grid > 30 && made.repeat > 30 && made.guard > 20, JSON.stringify(made));
  assert.ok(app.db.prepare("SELECT COUNT(*) n FROM fills WHERE coin='PEKAM'").get().n > 40); assert.ok(app.db.prepare("SELECT COUNT(*) n FROM plan_orders x JOIN fills f ON f.order_id=x.order_id WHERE f.venue='member'").get().n > 5); app.close();
});
test('an existing live database keeps every member, balance, order and point after the update', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ekam-')), 'old.db'), old = new DatabaseSync(file); old.exec(fs.readFileSync(path.join(__dirname, 'v3-schema.sql'), 'utf8'));
  old.exec("INSERT INTO users VALUES(1,'old@t.in','x',0,0,0); INSERT INTO balances VALUES(1,'USD',8999000000,0),(1,'BTC',10000,0); INSERT INTO orders VALUES(1,1,'BTC','buy','market',100000000000,10000,0,0,'filled',0); INSERT INTO fills VALUES(1,1,'BTC','buy',100000000000,10000,1000000,'desk',0); INSERT INTO activities VALUES(1,'2026-12-30','yoga',20)");
  const tables = ['users', 'balances', 'orders', 'fills', 'activities'], dump = db => JSON.stringify(tables.map(t => db.prepare('SELECT * FROM ' + t).all())), before = dump(old); old.close();
  for (let i = 0; i < 2; i++) { const { app } = await mk({ dbPath: file }); assert.equal(dump(app.db), before); audit(app); if (i) { app.engine.tx(() => app.features.grant({ id: 1, email: 'old@t.in' }, 'welcome')); assert.equal(app.engine.bal(1, 'USD').available, 11499e6); audit(app); } app.close(); }
});
