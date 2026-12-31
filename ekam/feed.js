'use strict';
const COINS = [['bitcoin','BTC','Bitcoin'],['ethereum','ETH','Ethereum'],['binancecoin','BNB','BNB'],['solana','SOL','Solana'],['ripple','XRP','XRP'],
  ['cardano','ADA','Cardano'],['dogecoin','DOGE','Dogecoin'],['chainlink','LINK','Chainlink'],['avalanche-2','AVAX','Avalanche'],['polkadot','DOT','Polkadot'],
  ['litecoin','LTC','Litecoin'],['uniswap','UNI','Uniswap']];
const SYMS = COINS.map(c => c[1]);
const STALE = 20 * 60e3;

function create({ db, key, everyMs = 300e3, sample = false, onUpdate = () => {}, extra = () => [], backup = null }) {
  let snap = { at: 0, inr: null, sample, coins: {} }, inrAt = 0, top = { at: 0, ids: [] }, board = { at: 0, coins: [] };
  const charts = new Map(), load = k => { try { return JSON.parse(db.prepare('SELECT v FROM settings WHERE k=?').get(k)?.v || 'null'); } catch { return null; } };
  const store = (k, v) => db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
  if (!sample) { top = load('top') || top; board = load('board') || board; }
  const saved = db.prepare("SELECT v FROM settings WHERE k='snapshot'").get();
  if (saved && !sample) { const s = JSON.parse(saved.v); if (!s.sample) snap = s; }
  const get = async path => {
    const r = await fetch('https://api.coingecko.com/api/v3' + path, { headers: { accept: 'application/json', ...(key ? { 'x-cg-demo-api-key': key } : {}) }, signal: AbortSignal.timeout(15e3) });
    if (!r.ok) throw new Error('price service returned ' + r.status);
    return r.json();
  };
  const wanted = () => [...COINS.map(([id, sym, name]) => ({ id, sym, name })), ...extra().map(c => ({ id: c.cg, sym: c.sym, name: c.name, community: true, closed: c.status === 'hidden' }))];
  function apply(rows, inr) {
    const coins = {};
    for (const { id, sym, name, ...tag } of wanted()) {
      const r = rows.find(x => x.id === id);
      if (!r || !(r.current_price > 0)) continue;
      coins[sym] = { sym, name, ...tag, price: Math.round(r.current_price * 1e6), change: r.price_change_percentage_24h ?? null, high: r.high_24h, low: r.low_24h, volume: r.total_volume, cap: r.market_cap, at: Date.now(), line: (r.sparkline_in_7d?.price || []).map(Number) };
    }
    if (!Object.keys(coins).length) throw new Error('price service sent no usable prices');
    snap = { at: Date.now(), inr: inr || snap.inr, source: 'CoinGecko', sample, coins };
    store('snapshot', snap); setBoard(rows);
    onUpdate(Object.keys(coins));
  }
  // The market overview: the 100 largest coins by market size, from the same call as the trading prices.
  function setBoard(rows) {
    const n = v => typeof v === 'number' && isFinite(v) ? v : null, trade = new Map(wanted().filter(w => !w.closed).map(w => [w.id, w.sym])), want = new Set([...top.ids, ...trade.keys()]);
    const list = rows.filter(r => want.has(r.id) && r.current_price > 0).map(r => { const l = r.sparkline_in_7d?.price || []; return { id: r.id, sym: trade.get(r.id) || String(r.symbol || '').toUpperCase().slice(0, 12), name: String(r.name || trade.get(r.id) || r.id).slice(0, 60), rank: n(r.market_cap_rank), price: r.current_price, h1: n(r.price_change_percentage_1h_in_currency), d1: n(r.price_change_percentage_24h), d7: n(r.price_change_percentage_7d_in_currency), d30: n(r.price_change_percentage_30d_in_currency), cap: n(r.market_cap), volume: n(r.total_volume), high: n(r.high_24h), low: n(r.low_24h), supply: n(r.circulating_supply), max: n(r.max_supply), ath: n(r.ath), athAt: Date.parse(r.ath_date) || null, line: l.filter((_, i) => i % 6 === 0 || i === l.length - 1).map(v => +Number(v).toPrecision(5)), ...(trade.has(r.id) ? { trade: true } : {}) }; });
    if (list.length) { board = { at: Date.now(), coins: list.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9)) }; if (!sample) store('board', board); }
  }
  // CoinGecko refused, so only the price and the 24-hour change come from the backup. A coin it cannot price keeps its old time and stops trading.
  async function useBackup() {
    const got = await backup(wanted().map(c => c.sym), { last: Object.fromEntries(Object.values(snap.coins).map(c => [c.sym, c.price / 1e6])) }), coins = { ...snap.coins }, now = Date.now(), done = [];
    for (const [sym, r] of Object.entries(got || {})) if (coins[sym] && r.price > 0) { coins[sym] = { ...coins[sym], price: Math.round(r.price * 1e6), change: r.change ?? null, at: now }; done.push(sym); }
    if (!done.length) throw new Error('the backup source sent no usable prices');
    snap = { ...snap, at: now, source: backup.source || 'backup', coins }; store('snapshot', snap); onUpdate(done);
  }
  // Daily prices for the past year. Kept for a day, with at most 20 downloads a day, to stay inside CoinGecko's free monthly limit.
  let spent = { day: '', n: 0 };
  async function chart(sym, days) {
    const w = wanted().find(c => c.sym === sym); if (!w) return null;
    const old = charts.get(sym); let c = old;
    if (!c || Date.now() - c.at > 864e5) {
      if (sample) c = { at: Date.now(), points: Promise.resolve(Array.from({ length: 366 }, (_, i) => [Date.now() - (365 - i) * 864e5, (snap.coins[sym]?.price || 1e6) / 1e6 * (1 + .25 * Math.sin(i / 40) * (365 - i) / 365)])) };
      else {
        const day = new Date().toISOString().slice(0, 10); if (spent.day !== day) spent = { day, n: 0 };
        if (spent.n >= 20) { if (!old) throw new Error('daily chart limit reached'); c = old; }
        else { spent.n++; c = { at: Date.now(), points: get(`/coins/${encodeURIComponent(w.id)}/market_chart?vs_currency=usd&days=365&interval=daily`).then(r => { const l = r.prices.filter(x => x[1] > 0); if (l.length < 2) throw new Error('no history'); return l; }) }; }
      }
      charts.set(sym, c); c.points.catch(() => { if (charts.get(sym) === c) old ? charts.set(sym, { ...old, at: Date.now() - 864e5 + 36e5 }) : charts.delete(sym); });
    }
    const from = Date.now() - (days + .5) * 864e5; return (await c.points.catch(e => { if (old && old !== c) return old.points; throw e; })).filter(x => x[0] >= from);
  }
  function sampleRows() { // only with SAMPLE_PRICES=1; the site shows a banner
    const base = [100000, 4000, 700, 200, 2, .8, .3, 20, 35, 7, 100, 10];
    return wanted().map(({ id }, i) => {
      const line = []; for (let k = 0; k < 168; k++) line.push((base[i] || 5) * (1 + .03 * Math.sin(k / 17 + i) + .012 * Math.sin(k / 4.1 + i * 2) + .0002 * k));
      const p = line[167], d = line.slice(-24);
      return { id, current_price: p, price_change_percentage_24h: (p / line[143] - 1) * 100, high_24h: Math.max(...d), low_24h: Math.min(...d), total_volume: null, market_cap: null, sparkline_in_7d: { price: line } };
    });
  }
  async function poll() {
    if (sample) return apply(sampleRows(), 85);
    if (Date.now() - top.at > 864e5) try { const l = await get('/coins/markets?vs_currency=usd&per_page=100'); if (l.length) { top = { at: Date.now(), ids: l.map(r => r.id) }; store('top', top); } } catch (e) { top = { ...top, at: Date.now() - 864e5 + 36e5 }; console.error('Largest coins:', e.message); }
    const ids = [...new Set([...wanted().map(c => c.id), ...top.ids])].slice(0, 250);
    const rows = await get('/coins/markets?vs_currency=usd&sparkline=true&price_change_percentage=1h,7d,30d&per_page=250&ids=' + ids.map(encodeURIComponent).join(','));
    let inr = null;
    if (Date.now() - inrAt > 3 * 3600e3) try { inr = (await get('/simple/price?ids=tether&vs_currencies=inr')).tether?.inr; if (inr) inrAt = Date.now(); } catch (e) { console.error('INR rate:', e.message); }
    apply(rows, inr);
  }
  let timer, stopped = false, fails = 0;
  async function loop() {
    try { await poll(); fails = 0; } catch (e) { fails++; console.error('Price update failed:', e.message); if (backup && !stopped) try { await useBackup(); } catch (x) { console.error('Backup prices failed:', x.message); } }
    if (!stopped) timer = setTimeout(loop, fails && fails <= 5 ? Math.min(60e3, everyMs) : everyMs);
  }
  const fresh = () => Date.now() - snap.at < STALE;
  const refresh = () => poll().catch(e => console.error('Price update failed:', e.message)); // when a coin is added
  return { start: loop, refresh, get, stop() { stopped = true; clearTimeout(timer); }, apply, fresh, chart, useBackup, get snap() { return snap; }, get board() { return board; }, ref: s => fresh() && Date.now() - (snap.coins[s]?.at ?? snap.at) < STALE ? snap.coins[s]?.price : undefined };
}
module.exports = { create, COINS, SYMS };
