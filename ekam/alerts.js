'use strict';
// Price alerts: a member picks a coin and a price, and the website tells them once when the price gets there.
// Alerts only inform. They never place orders and send no email, so they do not use the small daily email allowance.
const MAX_WAITING = 20, KEEP = 30, MAX_PRICE = 1e14;

const schema = db => db.exec(`
  CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, coin TEXT NOT NULL, side TEXT NOT NULL CHECK(side IN('above','below')),
    price INTEGER NOT NULL CHECK(price>0), created INTEGER NOT NULL, hit_at INTEGER, hit_price INTEGER, seen INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS alerts_waiting ON alerts(coin,side,price) WHERE hit_at IS NULL;
  CREATE INDEX IF NOT EXISTS alerts_mine ON alerts(user_id,id);`);

function create({ q, tx, engine, feed, limit, Fail, now = Date.now }) {
  const oops = m => { throw new Fail(400, m); };
  const FIELDS = 'id,coin,side,price,created,hit_at,hit_price,seen';

  // Runs after each price update. An old price never triggers an alert, because feed.ref() gives none.
  function check() {
    for (const { coin } of q('SELECT DISTINCT coin FROM alerts WHERE hit_at IS NULL').all()) {
      const ref = feed.ref(coin); if (!ref) continue;
      q("UPDATE alerts SET hit_at=?,hit_price=? WHERE hit_at IS NULL AND coin=? AND (side='above' AND price<=? OR side='below' AND price>=?)").run(now(), ref, coin, ref, ref);
    }
  }
  function add(user, b) {
    limit('al' + user.id, 30, 60e3);
    const coin = String(b.coin || ''), { side, price } = b;
    if (engine.coins.solo(coin) || !engine.coins.includes(coin) || engine.coins.closed(coin)) oops('Price alerts are not available for that coin.');
    if (side !== 'above' && side !== 'below') oops('Choose whether the price rises or falls.');
    if (!Number.isSafeInteger(price) || price <= 0 || price > MAX_PRICE) oops('Enter a valid price.');
    const ref = feed.ref(coin); if (!ref) oops('Alerts can be set again when live prices return.');
    if (side === 'above' && price <= ref) oops('The price is already there. Enter a price above the live price.');
    if (side === 'below' && price >= ref) oops('The price is already there. Enter a price below the live price.');
    return tx(() => {
      if (q('SELECT 1 FROM alerts WHERE user_id=? AND coin=? AND side=? AND price=? AND hit_at IS NULL').get(user.id, coin, side, price)) throw new Fail(409, 'You already have this alert.');
      if (q('SELECT COUNT(*) n FROM alerts WHERE user_id=? AND hit_at IS NULL').get(user.id).n >= MAX_WAITING) oops(`You can have ${MAX_WAITING} alerts waiting. Delete one first.`);
      q('DELETE FROM alerts WHERE user_id=? AND hit_at IS NOT NULL AND id NOT IN(SELECT id FROM alerts WHERE user_id=? AND hit_at IS NOT NULL ORDER BY hit_at DESC,id DESC LIMIT ?)').run(user.id, user.id, KEEP);
      return { id: Number(q('INSERT INTO alerts(user_id,coin,side,price,created) VALUES(?,?,?,?,?)').run(user.id, coin, side, price, now()).lastInsertRowid) };
    });
  }
  const list = user => q(`SELECT ${FIELDS} FROM alerts WHERE user_id=? ORDER BY hit_at IS NOT NULL,hit_at DESC,id DESC`).all(user.id);
  const unseen = id => q(`SELECT ${FIELDS} FROM alerts WHERE user_id=? AND hit_at IS NOT NULL AND seen=0 ORDER BY hit_at DESC,id DESC`).all(id);

  const routes = {
    'GET /api/alerts': ({ user }) => list(user),
    'GET /api/alerts/new': ({ user }) => unseen(user.id),
    'POST /api/alerts': ({ body, user }) => add(user, body),
    'POST /api/alerts/delete': ({ body, user }) => { if (!q('DELETE FROM alerts WHERE id=? AND user_id=?').run(Number(body.id) || 0, user.id).changes) oops('That alert was already deleted.'); return { ok: true }; },
    // The page names the alerts it showed, so one that triggered a moment ago is not dismissed unread.
    'POST /api/alerts/seen': ({ body, user }) => { const ids = Array.isArray(body.ids) ? body.ids.slice(0, 100) : []; for (const id of ids) q('UPDATE alerts SET seen=1 WHERE id=? AND user_id=? AND hit_at IS NOT NULL').run(Number(id) || 0, user.id); return { ok: true }; } };
  return { routes, needsUser: Object.keys(routes), check, unseen };
}
const PAGES = { '/alerts': ['Price alerts | Ekam Exchange', 'Choose a coin and a price, and see a message on Ekam when the price gets there.'] };
module.exports = { create, schema, PAGES, MAX_WAITING, KEEP };
