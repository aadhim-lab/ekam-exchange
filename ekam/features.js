'use strict';
// Rewards, automatic plans, profit view, leaderboard and member-submitted coins. Everything here is practice money.
// Plans place and cancel orders only through the engine, so its balance rules always apply. This file never uses the AI code.
const crypto = require('node:crypto');
const { OrderError, lockFor, cost, askOf, START_CASH, CASH } = require('./engine');
const { mailbox: plainMailbox } = require('./mail');
const USD = 1_000_000, DAY = 864e5;

// Each reward is given once per account. Cash is practice cash; points are EKAM points with no cash value.
const REWARDS = {
  welcome: ['Joining bonus', 'For creating a practice account', 2500, 100],
  trade: ['First trade', 'Buy or sell any coin', 500, 25],
  activity: ['First healthy habit', 'Log one EKAM activity', 500, 25],
  plan: ['First automatic plan', 'Start any plan on the Auto page', 500, 50],
  mix: ['Three different coins', 'Trade at least three coins', 500, 50],
  streak: ['Seven-day streak', 'Log an EKAM activity seven days in a row', 500, 100] };
const PEKAM = 'PEKAM', PEKAM_GIFT = 1000 * 1e6; // Practice EKAM: a simulation whose price only members set. It is not the points, not a token, and never counts as profit.
const EVERY = { hour: 3600e3, day: DAY, week: 7 * DAY };
const MAX_PLANS = 10, MAX_EXTRA = 100, MIN_PRICE = 1000; // below $0.001 a price has too few digits here to trade fairly
const RESERVED = new Set('USD USDT USDC DAI INR EUR GBP RUPEE WBTC WETH STETH BTC ETH TRX TON SHIB BCH XLM SUI HBAR XMR ETC APT NEAR PEPE ATOM TRUMP TEST ADMIN'.split(' '));
const CHAINS = { ethereum: ['Ethereum', /^0x[0-9a-fA-F]{40}$/], bsc: ['BNB Smart Chain', /^0x[0-9a-fA-F]{40}$/], polygon: ['Polygon', /^0x[0-9a-fA-F]{40}$/], base: ['Base', /^0x[0-9a-fA-F]{40}$/], solana: ['Solana', /^[1-9A-HJ-NP-Za-km-z]{32,44}$/], own: ['Its own blockchain', null], none: ['Not launched yet', null] };
const HYPE = /guarante|risk.?free|no risk|sure.?shot|double your|\b\d+\s?x\b|100%|get rich|passive income|fixed return|daily return|assured|presale|pre-sale|airdrop/i;
const skeleton = s => String(s).normalize('NFKD').toLowerCase().replace(/[013457@$]/g, c => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' }[c])).replace(/[^a-z]/g, '');
const clean = (s, n) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

function schema(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS credits(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, cash INTEGER NOT NULL CHECK(cash>=0), points INTEGER NOT NULL CHECK(points>=0),
    who TEXT UNIQUE, created INTEGER NOT NULL, PRIMARY KEY(user_id,kind));
  CREATE TABLE IF NOT EXISTS plans(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN('repeat','grid','guard')), coin TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', note TEXT NOT NULL DEFAULT '', amount INTEGER, every INTEGER, runs INTEGER, next_at INTEGER, low INTEGER, high INTEGER, levels INTEGER, qty INTEGER, created INTEGER NOT NULL, ended INTEGER);
  CREATE INDEX IF NOT EXISTS plans_active ON plans(status,kind); CREATE INDEX IF NOT EXISTS plans_mine ON plans(user_id,id);
  CREATE TABLE IF NOT EXISTS plan_orders(order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE, plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE);
  CREATE INDEX IF NOT EXISTS plan_orders_plan ON plan_orders(plan_id);
  CREATE TABLE IF NOT EXISTS grid_slots(plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE, slot INTEGER NOT NULL, qty INTEGER NOT NULL, buy INTEGER NOT NULL, sell INTEGER NOT NULL, side TEXT NOT NULL, order_id INTEGER NOT NULL, PRIMARY KEY(plan_id,slot));
  CREATE TABLE IF NOT EXISTS equity(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, value INTEGER NOT NULL, start INTEGER NOT NULL, PRIMARY KEY(user_id,day));
  CREATE TABLE IF NOT EXISTS profiles(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, nick TEXT NOT NULL UNIQUE COLLATE NOCASE, show INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS coins(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, sym TEXT NOT NULL, name TEXT NOT NULL, cg TEXT, about TEXT NOT NULL, website TEXT NOT NULL, chain TEXT NOT NULL, contract TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', checks TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, reviewed INTEGER);
  CREATE UNIQUE INDEX IF NOT EXISTS coins_sym ON coins(sym) WHERE status IN('pending','approved','hidden');
  CREATE TABLE IF NOT EXISTS coin_votes(coin_id INTEGER NOT NULL REFERENCES coins(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(coin_id,user_id));`);
}

function create({ db, q, engine, feed, base, paused, limit, today, Fail, now = Date.now, twoStep = () => true }) {
  const { tx } = engine, get = (s, ...a) => q(s).get(...a), all = (s, ...a) => q(s).all(...a), run = (s, ...a) => q(s).run(...a);
  const oops = m => { throw new Fail(400, m); };
  const whole = (v, lo, hi, m) => Number.isSafeInteger(v) && v >= lo && v <= hi ? v : oops(m);

  // ---------- rewards ----------
  const bonus = u => get('SELECT COALESCE(SUM(cash),0) cash, COALESCE(SUM(points),0) points FROM credits WHERE user_id=?', u);
  const startOf = u => START_CASH + bonus(u).cash;
  const pekamFlow = u => get("SELECT COALESCE(SUM(CASE f.side WHEN 'buy' THEN -(f.price*f.qty/1000000)-f.fee ELSE f.price*f.qty/1000000-f.fee END),0) n FROM fills f JOIN orders o ON o.id=f.order_id WHERE f.coin='PEKAM' AND o.user_id=?", u).n;
  const mailbox = e => crypto.createHash('sha256').update(plainMailbox(e)).digest('hex');
  const longest = u => { let best = 0, n = 0, last = 0; for (const r of all('SELECT DISTINCT day FROM activities WHERE user_id=? ORDER BY day', u)) { const t = Date.parse(r.day); n = t - last === DAY ? n + 1 : 1; last = t; best = Math.max(best, n); } return best; };
  const traded = u => get('SELECT COUNT(DISTINCT f.coin) n FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.user_id=?', u).n;
  const progress = {
    welcome: () => [1, 1], trade: u => [Math.min(1, traded(u)), 1], mix: u => [Math.min(3, traded(u)), 3], streak: u => [Math.min(7, longest(u)), 7],
    activity: u => [get('SELECT 1 n FROM activities WHERE user_id=? LIMIT 1', u) ? 1 : 0, 1], plan: u => [get('SELECT 1 n FROM plans WHERE user_id=? LIMIT 1', u) ? 1 : 0, 1] };
  function grant(user, kind) { // inside a transaction
    const [, , cash, points] = REWARDS[kind];
    const who = kind === 'welcome' ? mailbox(user.email) : null;
    if (get('SELECT 1 n FROM credits WHERE user_id=? AND kind=?', user.id, kind)) throw new Fail(409, 'You already have this reward.');
    if (who && get('SELECT 1 n FROM credits WHERE who=?', who)) throw new Fail(409, 'The joining bonus was already given to another account with this mailbox.');
    run('INSERT INTO credits VALUES(?,?,?,?,?,?)', user.id, kind, cash * USD, points, who, now());
    engine.credit(user.id, cash * USD);
    return { cash: cash * USD, points };
  }
  const welcomeLimit = ip => limit('bonus' + ip, 200, DAY); // Indian mobile networks put many phones behind one address, so allow 200 joining bonuses a day from each
  function welcome(user, ip) { // the account must never fail because of its bonus; a refused one can be claimed later
    try { welcomeLimit(ip); return tx(() => grant(user, 'welcome')); } catch (e) { if (e instanceof Fail) return null; throw e; }
  }
  const rewards = user => { const has = user && new Set(all('SELECT kind FROM credits WHERE user_id=?', user.id).map(r => r.kind));
    return Object.entries(REWARDS).map(([id, [name, how, cash, points]]) => { const [n, of] = user ? progress[id](user.id) : [0, id === 'mix' ? 3 : id === 'streak' ? 7 : 1]; return { id, name, how, cash: cash * USD, points, n, of, claimed: !!has?.has(id) }; }); };

  // ---------- automatic plans ----------
  const link = (plan, order) => run('INSERT INTO plan_orders VALUES(?,?)', order, plan);
  const place = (p, o) => { const r = engine.placeIn(p.user_id, { coin: p.coin, ...o }); link(p.id, r.id); return r; };
  const fit = (spend, price) => { let n = Number(BigInt(spend) * 1_000_000n * 10_000n / (BigInt(price) * 10_010n)); while (n > 0 && lockFor(price, n) > spend) n--; return n; }; // most coins that `spend` buys, fee included
  function endIn(p, status, note) {
    for (const o of all("SELECT o.id FROM orders o JOIN plan_orders x ON x.order_id=o.id WHERE x.plan_id=? AND o.status='open'", p.id)) engine.cancelIn(p.user_id, o.id);
    run('UPDATE plans SET status=?,note=?,ended=? WHERE id=?', status, note, now(), p.id);
  }
  const step = { // each runs in its own transaction, with a live price
    repeat(p, ref) {
      if (p.next_at > now()) return;
      const ask = askOf(ref); place(p, { side: 'buy', type: 'market', qty: fit(p.amount, ask) });
      const left = p.runs == null ? null : p.runs - 1, missed = Math.floor((now() - p.next_at) / p.every); // after downtime, buy once and move on
      run('UPDATE plans SET runs=?,next_at=? WHERE id=?', left, p.next_at + (missed + 1) * p.every, p.id);
      if (left === 0) endIn(p, 'done', 'All planned buys are complete.');
    },
    guard(p, ref) {
      const stop = p.low != null && ref <= p.low, take = p.high != null && ref >= p.high; if (!stop && !take) return;
      const n = Math.min(p.qty, engine.bal(p.user_id, p.coin).available), what = stop ? 'Stop-loss' : 'Take-profit';
      if (!n) return endIn(p, 'stopped', `${what} price reached, but no ${p.coin} was available to sell.`);
      place(p, { side: 'sell', type: 'market', qty: n });
      endIn(p, 'done', `${what} price reached${n < p.qty ? '. Only the available amount was sold' : ''}.`);
    },
    grid(p) {
      for (const s of all("SELECT g.*,o.status st FROM grid_slots g JOIN orders o ON o.id=g.order_id WHERE g.plan_id=? AND o.status<>'open'", p.id)) {
        if (s.st !== 'filled') return endIn(p, 'stopped', 'One of its orders was cancelled.');
        const side = s.side === 'buy' ? 'sell' : 'buy', o = place(p, { side, type: 'limit', qty: s.qty, price: s[side] });
        run('UPDATE grid_slots SET side=?,order_id=? WHERE plan_id=? AND slot=?', side, o.id, p.id, s.slot); moved++;
      }
    } };
  let moved = 0;
  function advance(id) {
    try { tx(() => { const p = get("SELECT * FROM plans WHERE id=? AND status='active'", id), ref = p && feed.ref(p.coin); if (ref) step[p.kind](p, ref); }); }
    catch (e) { if (!(e instanceof OrderError)) return console.error('Plan failed', id, e); tx(() => endIn(get('SELECT * FROM plans WHERE id=?', id), 'stopped', e.message)); }
  }
  function grids() { // a new order can fill another member's grid order, so repeat until nothing moves
    if (paused()) return;
    for (let i = 0; i < 10; i++) { moved = 0; for (const p of all("SELECT DISTINCT p.id FROM plans p JOIN grid_slots g ON g.plan_id=p.id JOIN orders o ON o.id=g.order_id WHERE p.status='active' AND o.status<>'open'")) advance(p.id); if (!moved) break; }
  }
  function tick() { // after each price update and every 20 seconds
    for (const c of all("SELECT sym FROM coins WHERE status='hidden' AND cg IS NOT NULL")) tx(() => {
      for (const p of all("SELECT * FROM plans WHERE coin=? AND status='active' AND kind<>'guard'", c.sym)) endIn(p, 'stopped', 'This coin was removed from Ekam.');
      for (const o of all("SELECT id,user_id FROM orders WHERE coin=? AND side='buy' AND status='open'", c.sym)) engine.cancelIn(o.user_id, o.id);
    });
    if (!paused()) {
      for (const p of all("SELECT id FROM plans WHERE status='active' AND (kind='guard' OR kind='repeat' AND next_at<=?) ORDER BY id", now())) advance(p.id);
      grids();
    }
    snapshot();
  }
  function newPlan(user, b) {
    if (paused()) throw new Fail(503, 'Practice trading is paused. Your balances are unchanged.');
    const coin = String(b.coin || ''), ref = feed.ref(coin); if (!engine.coins.includes(coin)) oops('That market is not available.'); if (!ref) oops('Trading is paused until live prices return.');
    return tx(() => {
      if (get("SELECT COUNT(*) n FROM plans WHERE user_id=? AND status='active'", user.id).n >= MAX_PLANS) oops(`You can run ${MAX_PLANS} plans at a time. Stop one first.`);
      const add = f => { const v = { amount: null, every: null, runs: null, next_at: null, low: null, high: null, levels: null, qty: null, ...f };
        const id = Number(run('INSERT INTO plans(user_id,kind,coin,amount,every,runs,next_at,low,high,levels,qty,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', user.id, b.kind, coin, v.amount, v.every, v.runs, v.next_at, v.low, v.high, v.levels, v.qty, now()).lastInsertRowid); return get('SELECT * FROM plans WHERE id=?', id); };
      if (b.kind === 'repeat') {
        const amount = whole(b.amount, 10 * USD, 100_000 * USD, 'Choose an amount from $10 to $100,000 for each buy.');
        if (!Object.hasOwn(EVERY, b.every)) oops('Choose how often to buy.');
        const runs = b.runs == null ? null : whole(b.runs, 1, 1000, 'Choose from 1 to 1,000 buys, or leave it empty.');
        const p = add({ amount, every: EVERY[b.every], runs, next_at: now() }); step.repeat(p, ref); return { id: p.id };
      }
      if (b.kind === 'guard') {
        const qty = whole(b.qty, 1, 1e14, `Enter how much ${coin} to sell.`), low = b.low == null ? null : whole(b.low, 1, 1e14, 'Enter a valid stop-loss price.'), high = b.high == null ? null : whole(b.high, 1, 1e14, 'Enter a valid take-profit price.');
        if (low == null && high == null) oops('Enter a stop-loss price, a take-profit price, or both.');
        if (low != null && low >= ref) oops('The stop-loss price must be below the live price.'); if (high != null && high <= ref) oops('The take-profit price must be above the live price.');
        if (engine.bal(user.id, coin).available < qty) oops(`You do not have that much ${coin} available.`);
        if (cost(low ?? ref, qty) < 1.01 * USD) oops('That is less than $1 of the coin, which is too small to sell.');
        return { id: add({ qty, low, high }).id };
      }
      if (b.kind === 'grid') {
        const n = whole(b.levels, 2, 20, 'Choose from 2 to 20 steps.'), low = whole(b.low, 1, 1e14, 'Enter the lowest price.'), high = whole(b.high, 1, 1e14, 'Enter the highest price.'), amount = whole(b.amount, 10 * USD, 1_000_000 * USD, 'Choose an amount from $10 to $1,000,000.');
        if (!(low < ref && ref < high)) oops('The live price must be between your lowest and highest price.');
        if ((high - low) / n < high * .005) oops('The steps are too close together, so fees would use up each gain. Use fewer steps or a wider range.');
        if (amount < 10 * USD * n) oops(`Use at least $10 for each step, so $${10 * n} in total.`);
        const p = add({ amount, low, high, levels: n }), at = i => low + Math.floor((high - low) * i / n), ask = askOf(ref), each = Math.floor(amount / n);
        const slots = Array.from({ length: n }, (_, i) => ({ i, buy: at(i), sell: at(i + 1), above: at(i) >= ask, qty: fit(each, Math.max(1, at(i) >= ask ? ask : at(i))) }));
        if (slots.some(s => cost(s.buy, s.qty) < 1.01 * USD)) oops('That amount is too small for this coin. Use more cash or fewer steps.');
        for (const s of slots) { // steps above the live price start by holding the coin, ready to sell
          if (s.above) place(p, { side: 'buy', type: 'market', qty: s.qty });
          const side = s.above ? 'sell' : 'buy', o = place(p, { side, type: 'limit', qty: s.qty, price: s[side] });
          run('INSERT INTO grid_slots VALUES(?,?,?,?,?,?,?)', p.id, s.i, s.qty, s.buy, s.sell, side, o.id);
        }
        return { id: p.id };
      }
      oops('Choose a type of plan.');
    });
  }
  const stopPlan = (user, id) => tx(() => { const p = get("SELECT * FROM plans WHERE id=? AND user_id=? AND status='active'", id, user.id); if (!p) oops('That plan is no longer running.'); endIn(p, 'stopped', 'You stopped it.'); return { ok: true }; });
  const inPlan = (user, order) => !!get("SELECT 1 n FROM plan_orders x JOIN plans p ON p.id=x.plan_id WHERE x.order_id=? AND p.user_id=? AND p.status='active'", order, user);
  const FLOW = "SELECT COALESCE(SUM(CASE f.side WHEN 'buy' THEN -(f.price*f.qty/1000000)-f.fee ELSE f.price*f.qty/1000000-f.fee END),0) flow, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE -f.qty END),0) held, COUNT(DISTINCT f.order_id) trades, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.price*f.qty/1000000+f.fee ELSE 0 END),0) spent, COALESCE(SUM(CASE f.side WHEN 'buy' THEN f.qty ELSE 0 END),0) bought FROM fills f JOIN plan_orders x ON x.order_id=f.order_id WHERE x.plan_id=?";
  const plans = user => all("SELECT * FROM plans WHERE user_id=? ORDER BY status='active' DESC,id DESC LIMIT 40", user.id).map(({ user_id, ...p }) => {
    const f = get(FLOW, p.id), ref = feed.ref(p.coin);
    // Profit of a guard is not shown: it sells coins that were bought outside the plan.
    return { ...p, trades: f.trades, spent: f.spent, bought: f.bought, profit: p.kind === 'guard' || !f.trades || !ref ? null : f.flow + cost(ref, f.held) };
  });

  // ---------- profit ----------
  const values = () => { const out = new Map(), rows = all("SELECT user_id,asset,available+locked n FROM balances WHERE available+locked>0 AND asset<>'PEKAM'");
    for (const r of rows) { const p = r.asset === CASH ? USD : feed.snap.coins[r.asset]?.price, v = out.get(r.user_id) ?? 0; out.set(r.user_id, p && v != null ? v + (r.asset === CASH ? r.n : cost(p, r.n)) : null); } return out; };
  function portfolio(user) {
    const c = new Map(); let real = 0, fees = 0, sells = 0, wins = 0;
    for (const f of all('SELECT f.coin,f.side,f.price,f.qty,f.fee FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.user_id=? AND f.coin<>? ORDER BY f.id', user.id, PEKAM)) {
      const x = c.get(f.coin) || { coin: f.coin, qty: 0, basis: 0, real: 0 }, v = cost(f.price, f.qty); c.set(f.coin, x); fees += f.fee;
      if (f.side === 'buy') { x.qty += f.qty; x.basis += v + f.fee; }
      else { const out = f.qty === x.qty ? x.basis : Number(BigInt(x.basis) * BigInt(f.qty) / BigInt(x.qty)), gain = v - f.fee - out; x.basis -= out; x.qty -= f.qty; x.real += gain; real += gain; sells++; if (gain > 0) wins++; }
    }
    const start = startOf(user.id), pekam = pekamFlow(user.id), cash = engine.bal(user.id, CASH); let value = cash.available + cash.locked, unreal = 0, missing = [];
    const coins = [...c.values()].map(x => { const price = feed.snap.coins[x.coin]?.price ?? null; if (x.qty && !price) missing.push(x.coin); const val = !x.qty ? 0 : price ? cost(price, x.qty) : x.basis; value += val; unreal += val - x.basis; return { ...x, price, value: val, unreal: val - x.basis }; }).sort((a, b) => b.value - a.value || b.real - a.real);
    const past = all('SELECT day,value-start profit,start FROM equity WHERE user_id=? AND day<? ORDER BY day DESC LIMIT 90', user.id, today()).reverse();
    return { value, start, profit: value - start - pekam, pekam, real, unreal, fees, sells, wins, coins, missing, history: past, profile: get('SELECT nick,show FROM profiles WHERE user_id=?', user.id) || null };
  }
  let lastSnap = 0;
  function snapshot(force) { // keeps one profit reading a day for each member who has traded
    if (!feed.fresh() || !force && now() - lastSnap < 3600e3) return; lastSnap = now();
    const v = values(), day = today(), extra = new Map(all('SELECT user_id,SUM(cash) n FROM credits GROUP BY user_id').map(r => [r.user_id, r.n]));
    tx(() => { for (const { user_id: u } of all('SELECT DISTINCT o.user_id FROM orders o WHERE EXISTS(SELECT 1 FROM fills f WHERE f.order_id=o.id)')) if (v.get(u) != null) run('INSERT INTO equity VALUES(?,?,?,?) ON CONFLICT(user_id,day) DO UPDATE SET value=excluded.value,start=excluded.start', u, day, v.get(u), START_CASH + (extra.get(u) || 0) + pekamFlow(u)); });
  }
  let board = { at: 0, rows: [] };
  function leaders(user) {
    if (now() - board.at > 60e3) { const v = values();
      board = { at: now(), rows: all(`SELECT p.user_id u,p.nick,(SELECT COUNT(DISTINCT f.order_id) FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.user_id=p.user_id AND f.coin<>'PEKAM') trades FROM profiles p WHERE p.show=1`)
        .filter(r => r.trades && v.get(r.u) != null).map(r => { const s = startOf(r.u); return { ...r, pct: (v.get(r.u) - s - pekamFlow(r.u)) / s * 100 }; }).sort((a, b) => b.pct - a.pct || a.u - b.u).map((r, i) => ({ ...r, rank: i + 1 })) }; }
    const pick = ({ u, ...r }) => ({ ...r, you: u === user?.id }), mine = user && board.rows.find(r => r.u === user.id);
    return { top: board.rows.slice(0, 50).map(pick), you: mine ? pick(mine) : null, of: board.rows.length };
  }
  function profile(user, b) {
    board.at = 0;
    if (b.show !== true) { run('DELETE FROM profiles WHERE user_id=?', user.id); return { ok: true }; }
    const nick = String(b.nick || '').trim(); if (!/^[A-Za-z0-9_]{3,20}$/.test(nick)) oops('Use 3 to 20 letters, numbers or underscores for your leaderboard name.');
    if (/ekam|admin|support|official|moderator/.test(skeleton(nick))) oops('Choose a name that does not look like Ekam staff.');
    const old = get('SELECT show FROM profiles WHERE user_id=?', user.id); if (old && !old.show) throw new Fail(403, 'Your leaderboard name was hidden by Ekam. Contact support.');
    if (get('SELECT 1 n FROM profiles WHERE nick=? AND user_id<>?', nick, user.id)) throw new Fail(409, 'That name is taken.');
    run('INSERT INTO profiles VALUES(?,?,1) ON CONFLICT(user_id) DO UPDATE SET nick=excluded.nick', user.id, nick); return { ok: true };
  }

  // ---------- practice EKAM market ----------
  const pekamMarket = user => { const t = all("SELECT price,qty,created FROM fills WHERE coin='PEKAM' AND side='buy' ORDER BY id DESC LIMIT 20");
    return { last: t[0] || null, trades: t, gift: PEKAM_GIFT, claimed: !!user && !!get("SELECT 1 n FROM credits WHERE user_id=? AND kind='pekam'", user.id), ...engine.book(PEKAM) }; };
  function pekamClaim(user, ip) {
    limit('pekam' + ip, 20, DAY);
    return tx(() => { if (!run("INSERT INTO credits VALUES(?,'pekam',0,0,NULL,?) ON CONFLICT DO NOTHING", user.id, now()).changes) throw new Fail(409, 'You already have your practice EKAM.'); engine.credit(user.id, PEKAM_GIFT, PEKAM); return { ok: true }; });
  }

  // ---------- member-submitted coins ----------
  // With a CoinGecko listing a coin can trade at its real reference price. Without one it gets an information page only: no price, no trading.
  const listed = () => all("SELECT cg,sym,name,status FROM coins c WHERE cg IS NOT NULL AND (status='approved' OR status='hidden' AND EXISTS(SELECT 1 FROM balances b WHERE b.asset=c.sym AND b.available+b.locked>0)) ORDER BY id");
  const isOwner = user => !!user && get("SELECT v FROM settings WHERE k='owner'")?.v === String(user.id);
  const view = r => ({ ...r, chainName: CHAINS[r.chain]?.[0] || '', checks: undefined, trades: !!r.cg });
  const FIELDS = 'c.id,c.sym,c.name,c.cg,c.about,c.website,c.chain,c.contract,c.status,c.reason,c.created,(SELECT COUNT(*) FROM coin_votes v WHERE v.coin_id=c.id) votes';
  const coinsFor = user => ({ coins: all(`SELECT ${FIELDS} FROM coins c WHERE c.status='approved' ORDER BY votes DESC,c.id DESC LIMIT 200`).map(r => ({ ...view(r), reason: undefined, voted: !!user && !!get('SELECT 1 n FROM coin_votes WHERE coin_id=? AND user_id=?', r.id, user.id) })), mine: user ? all(`SELECT ${FIELDS} FROM coins c WHERE c.user_id=? ORDER BY c.id DESC LIMIT 20`, user.id).map(view) : [], owner: isOwner(user), chains: Object.entries(CHAINS).map(([id, [name, re]]) => ({ id, name, contract: !!re })) });
  const taken = sym => base.some(c => c[1] === sym) || !!get("SELECT 1 n FROM coins WHERE sym=? AND status IN('pending','approved','hidden')", sym);
  // All members share CoinGecko's free monthly limit with the live prices, so coin checks get a small daily part of it.
  const lookup = path => { try { limit('coin-checks', 30, DAY); } catch { throw new Fail(503, 'Ekam has checked as many new coins as it can today. Please try again tomorrow.'); } return feed.get(path); };
  async function submitCoin(user, b) {
    limit('coin' + user.id, 30, DAY);
    if (get("SELECT COUNT(*) n FROM coins WHERE user_id=? AND status='pending'", user.id).n >= 3) oops('You have three coins waiting for review. Wait for an answer first.');
    if (b.declare !== true) oops('Confirm that the details are true and that you may submit this coin.');
    const about = clean(b.about, 600), checks = [], check = (state, text) => checks.push({ state, text }); if (about.length < 40) oops('Describe the coin in at least 40 characters.');
    let website = ''; if (b.website) { let u; try { u = new URL(String(b.website).trim()); } catch { oops('Enter a full website address that starts with https://'); } if (u.protocol !== 'https:' || u.username || u.password || u.port || !u.hostname.includes('.') || u.href.length > 200) oops('Enter a full website address that starts with https://'); website = u.href; if (u.hostname.includes('xn--')) check('look', 'The website address uses special letters that can imitate another site.'); if (skeleton(u.hostname).includes('ekam')) oops('The website must not use the Ekam name.'); }
    check(HYPE.test(about) ? 'look' : 'ok', HYPE.test(about) ? 'The description may promise returns or advertise a sale.' : 'No promise of returns found in the description.');
    let sym, name, cg = null, chain = 'none', contract = '';
    if (b.cg) {
      cg = String(b.cg).trim().toLowerCase().replace(/^https:\/\/(www\.)?coingecko\.com\/([a-z-]+\/)?coins\//, '').replace(/[/?#].*$/, ''); if (!/^[a-z0-9][a-z0-9_.-]{0,80}$/.test(cg)) oops('Enter the CoinGecko page address or ID of the coin.');
      if (base.some(c => c[0] === cg)) oops('Ekam already lists this coin.');
      let r; try { r = (await lookup('/coins/markets?vs_currency=usd&ids=' + encodeURIComponent(cg))).find(x => x.id === cg); } catch (e) { if (e instanceof Fail) throw e; throw new Fail(503, 'CoinGecko could not be reached to check the coin. Try again in a few minutes.'); }
      if (!r || !(r.current_price > 0)) oops('CoinGecko has no live price for that coin. Check the address, or submit it as a coin without a market.');
      sym = clean(r.symbol, 20).toUpperCase(); name = clean(r.name, 40); if (!/^[A-Z]{2,10}$/.test(sym)) oops('Ekam cannot list this symbol yet. Symbols need 2 to 10 letters.');
      if (Math.round(r.current_price * 1e6) < MIN_PRICE) oops('Coins priced below $0.001 cannot be traded on Ekam yet.');
      if (skeleton(sym).includes('ekam') || skeleton(name).includes('ekam')) oops('The coin must not use the Ekam name.');
      if (base.some(c => skeleton(c[2]) === skeleton(name))) check('look', 'The name is the same as a coin that is already listed.');
      check('ok', `CoinGecko lists it as ${name} (${sym}).`); const m = n => '$' + Math.round(n || 0).toLocaleString('en-US');
      check(r.total_volume >= 1e6 ? 'ok' : 'look', `24-hour trading volume is ${m(r.total_volume)}${r.total_volume >= 1e6 ? '' : ', which is low. Prices of such coins are easy to move'}.`);
      check(r.market_cap >= 1e7 ? 'ok' : 'look', r.market_cap ? `Market value is ${m(r.market_cap)}.` : 'CoinGecko does not know its market value.');
    } else {
      sym = String(b.sym || '').trim().toUpperCase(); name = String(b.name || '').trim().replace(/\s+/g, ' ');
      if (!/^[A-Z]{2,10}$/.test(sym)) oops('Use 2 to 10 letters for the symbol.'); if (!/^[A-Za-z0-9][A-Za-z0-9 .&'-]{1,39}$/.test(name)) oops('Use 2 to 40 English letters or numbers for the name.');
      const k = skeleton(name); if (k.includes('ekam') || skeleton(sym).includes('ekam')) oops('The coin must not use the Ekam name.');
      if (RESERVED.has(sym) || base.some(c => c[1] === sym || skeleton(c[2]) === k)) oops('That name or symbol belongs to a well-known coin. Choose another.');
      if (!Object.hasOwn(CHAINS, b.chain)) oops('Choose the blockchain.'); chain = b.chain; const re = CHAINS[chain][1]; contract = re ? String(b.contract || '').trim() : ''; if (re && !re.test(contract)) oops(`Enter a valid ${CHAINS[chain][0]} contract address.`);
      if (contract && get("SELECT 1 n FROM coins WHERE lower(contract)=lower(?) AND chain=? AND status IN('pending','approved','hidden')", contract, chain)) throw new Fail(409, 'That contract was already submitted.');
      try { const hit = ((await lookup('/search?query=' + encodeURIComponent(sym))).coins || []).find(c => c.market_cap_rank && c.market_cap_rank <= 1000 && (String(c.symbol).toUpperCase() === sym || skeleton(c.name) === k)); if (hit) oops(`That name or symbol belongs to ${clean(hit.name, 40)}, a coin on CoinGecko. Choose another, or submit that coin with its CoinGecko address.`); check('ok', 'The symbol is not used by a top-1,000 coin on CoinGecko.'); }
      catch (e) { if (e instanceof Fail) throw e; check('look', 'CoinGecko could not be reached, so copying of another coin was not checked.'); }
      check('look', contract ? 'The contract address has the right format. Its owner and code were not checked.' : 'There is no contract to check.');
      if (!website) check('look', 'No website was given.'); check('ok', 'It has no market price, so it gets an information page and cannot be traded.');
    }
    return tx(() => { if (taken(sym)) throw new Fail(409, `${sym} is already listed or waiting for review.`); run('INSERT INTO coins(user_id,sym,name,cg,about,website,chain,contract,checks,created) VALUES(?,?,?,?,?,?,?,?,?,?)', user.id, sym, name, cg, about, website, chain, contract, JSON.stringify(checks), now()); return { sym, name, checks }; });
  }
  const mustOwn = user => { if (!isOwner(user)) throw new Fail(403, 'Only the Ekam owner can review coins.'); }, mustProve = user => { mustOwn(user); if (!twoStep(user.id)) throw new Fail(403, 'Turn on two-step sign-in first. Open Account, then Password and two-step sign-in.'); };
  const review = user => { mustOwn(user); return all(`SELECT ${FIELDS},c.checks,u.email FROM coins c LEFT JOIN users u ON u.id=c.user_id WHERE c.status IN('pending','approved','hidden') ORDER BY c.status='pending' DESC,c.id DESC LIMIT 200`).map(r => ({ ...view(r), checks: JSON.parse(r.checks) })); };
  function decide(user, b) {
    mustProve(user);
    const r = tx(() => {
      const c = get('SELECT * FROM coins WHERE id=?', Number(b.id) || 0), to = { approve: ['pending', 'approved'], reject: ['pending', 'rejected'], hide: ['approved', 'hidden'], restore: ['hidden', 'approved'] }[String(b.action)]; if (!c || !to || c.status !== to[0]) oops('That coin was already reviewed. Reload the page.');
      if (b.action === 'approve' && c.cg && listed().length >= MAX_EXTRA) oops(`Ekam can trade ${MAX_EXTRA} added coins for now.`);
      const reason = clean(b.reason, 200); if (b.action === 'reject' && !reason) oops('Write a short reason, so the member knows what to change.');
      run('UPDATE coins SET status=?,reason=?,reviewed=? WHERE id=?', to[1], reason, now(), c.id); return c;
    });
    if (r.cg) feed.refresh(); tick(); return { ok: true };
  }
  const leave = user => { run("DELETE FROM coins WHERE user_id=? AND status IN('pending','rejected')", user.id); if (isOwner(user)) run("DELETE FROM settings WHERE k='owner'"); board.at = 0; }; // before an account is deleted

  const routes = {
    'GET /api/rewards': ({ user }) => rewards(user),
    'POST /api/rewards': ({ body, user, ip }) => { if (typeof body.id !== 'string' || !Object.hasOwn(REWARDS, body.id)) oops('Choose a reward from the list.'); const [n, of] = progress[body.id](user.id); if (n < of) oops('You have not finished this one yet.'); if (body.id === 'welcome' && !get("SELECT 1 n FROM credits WHERE user_id=? AND kind='welcome'", user.id)) welcomeLimit(ip); return tx(() => grant(user, body.id)); },
    'GET /api/plans': ({ user }) => plans(user),
    'POST /api/plans': ({ body, user }) => { limit('p' + user.id, 20, 60e3); const r = newPlan(user, body); grids(); return r; },
    'POST /api/plans/stop': ({ body, user }) => stopPlan(user, Number(body.id) || 0),
    'GET /api/portfolio': ({ user }) => { limit('v' + user.id, 60, 60e3); return portfolio(user); }, // reads every trade of the member
    'GET /api/leaders': ({ user }) => leaders(user),
    'POST /api/profile': ({ body, user }) => { limit('n' + user.id, 10, 3600e3); return profile(user, body); },
    'GET /api/practice-ekam': ({ user }) => pekamMarket(user),
    'POST /api/practice-ekam': ({ user, ip }) => pekamClaim(user, ip),
    'GET /api/coins': ({ user }) => coinsFor(user),
    'POST /api/coins': ({ body, user }) => submitCoin(user, body),
    'POST /api/coins/withdraw': ({ body, user }) => { if (!run("DELETE FROM coins WHERE id=? AND user_id=? AND status='pending'", Number(body.id) || 0, user.id).changes) oops('That coin is no longer waiting for review.'); return { ok: true }; },
    'POST /api/coins/vote': ({ body, user }) => { const c = get("SELECT id FROM coins WHERE id=? AND status='approved'", Number(body.id) || 0); if (!c) oops('That coin is not listed.'); if (!run('DELETE FROM coin_votes WHERE coin_id=? AND user_id=?', c.id, user.id).changes) run('INSERT INTO coin_votes VALUES(?,?)', c.id, user.id); return { ok: true }; },
    'GET /api/review': ({ user }) => review(user),
    'POST /api/review': ({ body, user }) => decide(user, body) };
  const needsUser = Object.keys(routes).filter(r => !['GET /api/rewards', 'GET /api/leaders', 'GET /api/practice-ekam', 'GET /api/coins'].includes(r));
  const timer = setInterval(() => { try { tick(); } catch (e) { console.error('Plans:', e); } }, 20e3); timer.unref();
  return { routes, needsUser, welcome, bonus, startOf, pekamFlow, pekamClaim, leaders, submitCoin, decide, inPlan, grids, tick, snapshot, portfolio, listed, leave, isOwner, newPlan, stopPlan, grant, stop() { clearInterval(timer); } };
}
const PAGES = {
  '/auto': ['Automatic practice trading | Ekam Exchange', 'Scheduled buys, price-range grids, stop-loss and take-profit, with practice cash.'],
  '/profit': ['Profit and leaderboard | Ekam Exchange', 'See your practice profit and loss, and how members rank.'],
  '/rewards': ['Joining bonus and rewards | Ekam Exchange', 'Practice cash and EKAM points for joining and for your first steps.'],
  '/coins': ['Community coins | Ekam Exchange', 'Submit a coin for review and see the coins that members added.'],
  '/practice-ekam': ['Practice EKAM market | Ekam Exchange', 'A simulation where members trade practice EKAM with practice cash. It is not a real token.'],
  '/review': ['Review coins | Ekam Exchange', 'For the Ekam owner.'] };
module.exports = { create, schema, REWARDS, PAGES, PEKAM };
