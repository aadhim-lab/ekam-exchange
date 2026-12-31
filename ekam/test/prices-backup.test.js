'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { backup } = require('../prices-backup');
const now = () => Date.parse('2026-12-31T14:55:00Z');
const body = (data, at = '2026-12-31T14:50:01Z') => async () => ({ ok: true, json: async () => ({ data, meta: { synced_at: at } }) });
const btc = { id: '90', symbol: 'BTC', prices: { USD: '50967.48' }, percent_change_24h: '4.2' }, eth = { id: '80', symbol: 'ETH', prices: { USD: '1641.99' }, percent_change_24h: null };
test('backup prices: reads known coins and leaves out what it cannot trust', async () => {
  assert.deepEqual(await backup(['BTC', 'ETH', 'NEWCOIN'], { now, fetcher: body({ 90: btc, 80: eth }) }), { BTC: { price: 50967.48, change: 4.2 }, ETH: { price: 1641.99, change: null } });
  assert.deepEqual(await backup(['BTC', 'ETH'], { now, last: { BTC: 90000, ETH: 1600 }, fetcher: body({ 90: btc, 80: { ...eth, symbol: 'XETH' } }) }), {});
  assert.deepEqual(await backup(['BTC'], { now, fetcher: body({ 90: { ...btc, prices: { USD: null } } }) }), {});
  await assert.rejects(backup(['BTC'], { now, fetcher: body({ 90: btc }, '2026-12-31T14:00:00Z') }), /old/);
  await assert.rejects(backup(['BTC'], { now, fetcher: body({ 90: btc }, null) }), /old/);
  await assert.rejects(backup(['BTC'], { now, fetcher: async () => ({ ok: false, status: 429 }) }), /429/);
});

test('the feed uses the backup: fresh prices for the coins it knows, a pause for the rest, and the source is named', async () => {
  const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT)');
  let last; const give = async (syms, o) => { last = o.last; return { BTC: { price: 51000, change: null } }; }; give.source = 'CoinLore';
  const f = require('../feed').create({ db, backup: give }), row = (id, p) => ({ id, name: id, symbol: id, current_price: p, price_change_percentage_24h: 1 });
  f.apply([row('bitcoin', 50000), row('ethereum', 1600)], 85); assert.equal(f.snap.source, 'CoinGecko');
  f.snap.at -= 3600e3; for (const c of Object.values(f.snap.coins)) c.at -= 3600e3; assert.equal(f.ref('BTC'), undefined);
  await f.useBackup(); assert.deepEqual(last, { BTC: 50000, ETH: 1600 }); assert.equal(f.ref('BTC'), 51000e6); assert.equal(f.ref('ETH'), undefined); assert.equal(f.snap.source, 'CoinLore');
  assert.equal(f.snap.coins.ETH.price, 1600e6);
});
