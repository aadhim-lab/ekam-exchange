'use strict';
// Backup prices from CoinLore, used only when CoinGecko cannot be reached. Free, no key. Commercial use is allowed with a visible "Data provided by CoinLore" link.
// Coins are asked for by CoinLore id, never by symbol, because many coins share a symbol. A coin that is not listed here has no backup price.
const NAME = 'CoinLore', URL_ = 'https://www.coinlore.com', IDS = { BTC: 90, ETH: 80, BNB: 2710, SOL: 48543, XRP: 58, ADA: 257, DOGE: 2, LINK: 2751, AVAX: 44883, DOT: 45219, LTC: 1, UNI: 47305 };
const MAX_AGE = 15 * 60e3, MAX_MOVE = 0.25;
// Returns { BTC: { price, change } } in USD. `last` (optional) is { BTC: price } in USD: a price more than 25% away from it is left out, because a wrong price is worse than a pause.
async function backup(symbols, { last = {}, fetcher = fetch, now = Date.now } = {}) {
  const want = symbols.filter(s => Object.hasOwn(IDS, s)); if (!want.length) return {};
  const r = await fetcher(`https://api.coinlore.net/api/v2/price/?ids=${want.map(s => IDS[s]).join(',')}&vs=usd&include=change_24h`, { signal: AbortSignal.timeout(15e3), redirect: 'error', headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${NAME} answered ${r.status}`);
  const j = await r.json(), at = Date.parse(j?.meta?.synced_at); if (!(now() - at < MAX_AGE)) throw new Error(`${NAME} prices are old`);
  const out = {};
  for (const s of want) {
    const c = j.data?.[IDS[s]], price = Number(c?.prices?.USD), change = Number(c?.percent_change_24h ?? NaN);
    if (!c || c.symbol !== s || !Number.isFinite(price) || price <= 0 || (last[s] > 0 && Math.abs(price / last[s] - 1) > MAX_MOVE)) continue;
    out[s] = { price, change: Number.isFinite(change) ? change : null };
  }
  return out;
}
module.exports = { backup, NAME, URL: URL_, IDS };
