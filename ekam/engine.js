'use strict';
// Practice matching engine. Prices are integer micro-USD per coin; quantities integer millionths of a coin.
// Orders match other members first (best price, then oldest), then the practice desk at the live reference price.
const SCALE = 1_000_000n, FEE_BPS = 10n, SPREAD_BPS = 5n, START_CASH = 10_000_000_000, CASH = 'USD';
const MAX = 1e14; // keeps every stored value inside the safe integer range
class OrderError extends Error {}
const big = BigInt;
const cost = (p, q) => Number(big(p) * big(q) / SCALE);
const feeOf = c => Number(big(c) * FEE_BPS / 10000n);
const ceilDiv = (a, b) => (a + b - 1n) / b;
function lockFor(p, q) { // rounds up, so a reserve always covers its fills
  const c = ceilDiv(big(p) * big(q), SCALE);
  return Number(c + ceilDiv(c * FEE_BPS, 10000n));
}
const askOf = ref => Number(ceilDiv(big(ref) * (10000n + SPREAD_BPS), 10000n));
const bidOf = ref => Number(big(ref) * (10000n - SPREAD_BPS) / 10000n);

function create(db, { getRef, coins }) {
  const st = new Map();
  const q = s => { if (!st.has(s)) st.set(s, db.prepare(s)); return st.get(s); };
  const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const bal = (u, a) => q('SELECT available,locked FROM balances WHERE user_id=? AND asset=?').get(u, a) || { available: 0, locked: 0 };
  const add = (u, a, av, lk) => q(`INSERT INTO balances(user_id,asset) VALUES(?,?) ON CONFLICT DO NOTHING`).run(u, a) &&
    q('UPDATE balances SET available=available+?, locked=locked+? WHERE user_id=? AND asset=?').run(av, lk, u, a);

  function openAccount(u) { add(u, CASH, START_CASH, 0); }

  // Settle one side of a fill. `o` is the live order row and is updated in place.
  function settle(o, price, qty, venue) {
    const c = cost(price, qty), fee = feeOf(c), left = o.remaining - qty;
    if (o.side === 'buy') {
      const lock = left ? lockFor(o.price, left) : 0;
      add(o.user_id, CASH, o.locked - lock - c - fee, lock - o.locked);
      add(o.user_id, o.coin, qty, 0);
      o.locked = lock;
    } else {
      add(o.user_id, o.coin, 0, -qty);
      add(o.user_id, CASH, c - fee, 0);
      o.locked = left;
    }
    o.remaining = left; o.status = left ? 'open' : 'filled';
    q('UPDATE orders SET remaining=?,locked=?,status=? WHERE id=?').run(o.remaining, o.locked, o.status, o.id);
    q('INSERT INTO fills(order_id,coin,side,price,qty,fee,venue,created) VALUES(?,?,?,?,?,?,?,?)').run(o.id, o.coin, o.side, price, qty, fee, venue, Date.now());
  }

  function match(o, ref) {
    const buy = o.side === 'buy', desk = !ref ? null : buy ? askOf(ref) : bidOf(ref);
    const ok = p => buy ? p <= o.price : p >= o.price;
    const best = q(buy
      ? `SELECT * FROM orders WHERE coin=? AND side='sell' AND status='open' AND user_id<>? ORDER BY price ASC,id ASC LIMIT 1`
      : `SELECT * FROM orders WHERE coin=? AND side='buy' AND status='open' AND user_id<>? ORDER BY price DESC,id ASC LIMIT 1`);
    while (o.remaining) {
      const m = best.get(o.coin, o.user_id);
      const beats = m && ok(m.price) && (desk == null || (buy ? m.price <= desk : m.price >= desk));
      if (beats) {
        const n = Math.min(o.remaining, m.remaining);
        settle(m, m.price, n, 'member'); settle(o, m.price, n, 'member');
      } else if (desk != null && ok(desk)) settle(o, desk, o.remaining, 'desk');
      else break;
    }
  }

  function placeIn(userId, { coin, side, type, qty, price }) { // the caller holds the transaction
    if (!coins.includes(coin)) throw new OrderError('That market is not available.');
    if (side !== 'buy' && side !== 'sell') throw new OrderError('Choose buy or sell.');
    if (side === 'buy' && coins.closed?.(coin)) throw new OrderError(`${coin} was removed from Ekam, so it can only be sold.`);
    if (type !== 'market' && type !== 'limit') throw new OrderError('Choose market or limit.');
    if (!Number.isSafeInteger(qty) || qty <= 0 || qty > MAX) throw new OrderError('Enter a valid amount.');
    const solo = coins.solo?.(coin), ref = solo ? null : getRef(coin); // a solo market has no reference price and no desk: members set the price
    if (solo && type === 'market') throw new OrderError('Set your own price. This market has limit orders only.');
    if (!solo && !ref) throw new OrderError('Trading is paused until live prices return.');
    if (type === 'market') price = side === 'buy' ? askOf(ref) : bidOf(ref);
    if (!Number.isSafeInteger(price) || price <= 0 || price > MAX) throw new OrderError('Enter a valid price.');
    const notional = big(price) * big(qty) / SCALE;
    if (notional < 1_000_000n) throw new OrderError('The smallest order is $1.');
    if (notional > 1_000_000_000_000n) throw new OrderError('The largest order is $1,000,000.');
    if (q("SELECT COUNT(*) n FROM orders WHERE user_id=? AND status='open'").get(userId).n >= 50) throw new OrderError('You have 50 open orders. Cancel one first.');
    const asset = side === 'buy' ? CASH : coin, lock = side === 'buy' ? lockFor(price, qty) : qty;
    if (bal(userId, asset).available < lock) throw new OrderError(side === 'buy' ? 'Not enough practice cash for this order and its fee.' : `Not enough ${coin} to sell.`);
    add(userId, asset, -lock, lock);
    const id = Number(q(`INSERT INTO orders(user_id,coin,side,type,price,qty,remaining,locked,status,created) VALUES(?,?,?,?,?,?,?,?,'open',?)`)
      .run(userId, coin, side, type, price, qty, qty, lock, Date.now()).lastInsertRowid);
    const o = q('SELECT * FROM orders WHERE id=?').get(id);
    match(o, ref);
    return o;
  }
  const place = (userId, order) => tx(() => placeIn(userId, order));

  function cancelIn(userId, id) {
    const o = q("SELECT * FROM orders WHERE id=? AND user_id=? AND status='open'").get(id, userId);
    if (!o) throw new OrderError('That order is no longer open.');
    add(userId, o.side === 'buy' ? CASH : o.coin, o.locked, -o.locked);
    q("UPDATE orders SET status='cancelled',locked=0 WHERE id=?").run(id);
  }
  const cancel = (userId, id) => tx(() => cancelIn(userId, id));
  const credit = (u, amount, asset = CASH) => add(u, asset, amount, 0); // rewards, inside the caller's transaction

  // On a price update, fill resting orders the new reference price has reached.
  function onPrice(coin) {
    const ref = getRef(coin); if (!ref) return 0;
    return tx(() => {
      const rows = [
        ...q("SELECT * FROM orders WHERE coin=? AND side='buy' AND status='open' AND price>=? ORDER BY price DESC,id").all(coin, askOf(ref)),
        ...q("SELECT * FROM orders WHERE coin=? AND side='sell' AND status='open' AND price<=? ORDER BY price,id").all(coin, bidOf(ref))];
      for (const o of rows) settle(o, o.price, o.remaining, 'desk');
      return rows.length;
    });
  }

  function book(coin) {
    const side = (s, d) => q(`SELECT price,SUM(remaining) qty,COUNT(*) n FROM orders WHERE coin=? AND side='${s}' AND status='open' GROUP BY price ORDER BY price ${d} LIMIT 8`).all(coin);
    const ref = getRef(coin);
    return { asks: side('sell', 'ASC'), bids: side('buy', 'DESC'), desk: ref ? { ask: askOf(ref), bid: bidOf(ref) } : null };
  }
  return { coins, openAccount, place, placeIn, cancel, cancelIn, credit, onPrice, book, bal, tx, q };
}
module.exports = { create, OrderError, lockFor, cost, feeOf, askOf, bidOf, START_CASH, CASH };
