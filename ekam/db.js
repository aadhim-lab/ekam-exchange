'use strict';
const { DatabaseSync } = require('node:sqlite');
function open(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, notify INTEGER NOT NULL DEFAULT 0, terms_at INTEGER NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS balances(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, asset TEXT NOT NULL,
    available INTEGER NOT NULL DEFAULT 0 CHECK(available>=0), locked INTEGER NOT NULL DEFAULT 0 CHECK(locked>=0), PRIMARY KEY(user_id,asset));
  CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, coin TEXT NOT NULL,
    side TEXT NOT NULL CHECK(side IN('buy','sell')), type TEXT NOT NULL CHECK(type IN('market','limit')), price INTEGER NOT NULL, qty INTEGER NOT NULL CHECK(qty>0),
    remaining INTEGER NOT NULL CHECK(remaining>=0), locked INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS book ON orders(coin,side,status,price,id);
  CREATE INDEX IF NOT EXISTS mine ON orders(user_id,id);
  CREATE TABLE IF NOT EXISTS fills(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, coin TEXT NOT NULL, side TEXT NOT NULL,
    price INTEGER NOT NULL, qty INTEGER NOT NULL, fee INTEGER NOT NULL, venue TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS fo ON fills(order_id);
  CREATE TABLE IF NOT EXISTS activities(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, kind TEXT NOT NULL, points INTEGER NOT NULL, PRIMARY KEY(user_id,day,kind));
  CREATE TABLE IF NOT EXISTS waitlist(email TEXT PRIMARY KEY, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  require('./features').schema(db);
  require('./mail').schema(db);
  require('./twofa').schema(db);
  require('./alerts').schema(db);
  return db;
}
module.exports = { open };
