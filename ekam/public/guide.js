'use strict';
// The guided tour and the short hints. Loaded before app.js. The parts of the page that a step points at are marked in style.css, by the step's id.
const GUIDE = 'https://ekamcoin.io/how-to-use', TOUR = [
  ["start", "Welcome to Ekam", "Take a two-minute tour of your practice account. You can stop at any time and start it again from the menu.", "/rewards"],
  ["bonus", "Your joining bonus", "You start with $10,000 of practice cash, and the joining bonus adds $2,500. Finish the first steps on this page to collect up to $2,500 more. None of it is real money.", "/rewards"],
  ["pick", "Pick a coin", "Markets lists the 100 largest coins. Open one to see its chart and facts. The star keeps it on your watchlist, and the Practice tab shows the coins you can trade here.", "/markets"],
  ["trade", "Make your first trade", "Choose Buy, type an amount in dollars, and check the total. The fee is 0.1%. A small loss right after buying is normal, because of the fee and the price gap.", "/trade/BTC"],
  ["orders", "Market and limit orders", "Market trades now, at the current price. Limit waits until the price reaches the one you name, and it may never fill. Choosing a price in the order book fills it in for you.", "/trade/BTC"],
  ["wallet", "Follow your results", "Your wallet shows your practice cash, your coins and your open orders, which you can cancel. Profit shows the gain or loss on each coin.", "/wallet"],
  ["auto", "Let a plan trade for you", "Repeat buy places the same order on a schedule. Grid trades up and down inside a range. Stop-loss sells if the price falls to your level. Any plan can lose money.", "/auto"],
  ["points", "Earn EKAM points", "Log healthy habits, such as a walk or good sleep. You can earn up to 65 points a day, and a daily streak is worth keeping. Points have no cash value.", "/ekam"],
  ["coins", "Submit a coin", "Suggest a coin you want to practise with, or add your own. Ekam reviews every one. A coin with a live price on CoinGecko can be traded here. A new coin gets an information page.", "/coins"],
  ["done", "You are ready", "Start with a small practice trade. The full guide explains every screen, and you can take this tour again from the menu.", "/trade/BTC"]
];
const hint = (id, title, list) => `<details class="hint"><summary>${ic('help')}${title}</summary><ul>${list.map(t => `<li>${t}</li>`).join('')}</ul><p><a href="${GUIDE}#${id}">Read more in the guide</a></p></details>`;
const HINTS = {
  trade: () => hint('orders', 'New to this screen?', ['The large number is the live reference price. The chart shows how it moved.', '<b>Market</b> trades now. <b>Limit</b> waits for the price you name and may never fill.', 'The order book lists open orders. Choose a price in it to fill in a limit order.', 'Prices refresh about every five minutes, so your trade uses the latest price shown.']),
  auto: () => hint('plans', 'Which plan should I try?', ['<b>Repeat buy</b> is the simplest. Try $10 every day for five buys.', '<b>Grid</b> suits a price that moves sideways. It holds the coin at a loss if the price drops out of the range.', '<b>Stop-loss</b> protects a coin that you already hold. In a fast fall, it can sell below your level.']),
  profit: () => hint('wallet', 'How are these numbers worked out?', ['<b>Held</b> is the gain or loss on coins you still have. It changes with the price.', '<b>Sold</b> is the gain or loss you already took.', 'Joining bonus and rewards do not count as profit. Fees are always included.']),
  pekam: () => hint('pekam', 'How does this market work?', ['Collect 1,000 PEKAM once, then offer to sell some at a price you choose, or place a buy order.', 'A trade happens only when another member accepts your price. There is no practice desk here.', 'PEKAM has no value outside this simulation.']),
  coins: () => `<h2 class="box">How a coin gets listed</h2><ol class="steps four"><li><h3>You submit it</h3><p>Choose “Listed on CoinGecko” if it already has a live price there. Choose “My own coin” if it does not.</p></li><li><h3>Automatic checks</h3><p>Ekam looks for copied names, wrong addresses and promises of profit.</p></li><li><h3>Ekam decides</h3><p>The answer appears under “Your submissions”. If it is not approved, you see the reason.</p></li><li><h3>It appears here</h3><p>With a CoinGecko price, practice trading opens. Without one, the coin gets an information page.</p></li></ol>${hint('submit', 'What happens when a coin is new?', ['A new coin has no price until people trade it on a real market. Ekam never makes up a first price.', 'Submitting it here does not create the coin, sell it, or list it on any other exchange.', 'It is free, and no coins are added to your wallet.', 'If your own coin gets a CoinGecko price later, tell our support team. The change does not happen by itself.'])}`
};
let step = -1, moved = false; // moved: the member scrolled, so the tour leaves the page where it is
const tourSeen = () => { try { return localStorage.getItem('tour') === 'done'; } catch { return true; } };
function tourEnd() { step = -1; save('tour', 'done'); $('#tour').hidden = true; $('#tour').textContent = ''; delete document.body.dataset.tour; }
function tourDraw(focus) {
  const [id, title, text] = TOUR[step], last = step === TOUR.length - 1, box = $('#tour'); document.body.dataset.tour = id; box.hidden = false;
  box.innerHTML = `<div class="head"><span class="soft">${step && !last ? `Step ${step} of ${TOUR.length - 2}` : 'Guided tour'}</span><button type="button" class="icon" data-tour-end aria-label="Close the tour">${ic('x')}</button></div>${step ? `<progress max="${TOUR.length - 1}" value="${step}" aria-hidden="true"></progress>` : ''}<h2 id="tt" tabindex="-1">${title}</h2><p>${text}</p>${last ? `<p><a href="${GUIDE}">Read the full guide</a></p>` : ''}<div class="acts">${step ? '<button type="button" class="quiet" data-tour-go="-1">Back</button>' : '<button type="button" class="quiet" data-tour-end>Not now</button>'}<button type="button" class="gold" ${last ? 'data-tour-end' : 'data-tour-go="1"'}>${last ? 'Finish' : step ? 'Next' : 'Start the tour'}</button></div>`;
  if (focus) $('#tt').focus({ preventScroll: true });
}
function tourTo(n) {
  step = n; moved = false; const at = step, id = TOUR[n][0]; if (location.pathname !== TOUR[n][3]) go(TOUR[n][3]); tourDraw(true);
  // Screens load their data first, so wait a moment for the part this step is about.
  let tries = 0; const find = () => { if (step !== at) return; const el = [...document.querySelectorAll(`[data-tour="${id}"] :is(${MARKS[id] || 'h1'})`)].find(e => e.offsetParent !== null); if (!el) { if (tries++ < 20) setTimeout(find, 150); return; } if (getComputedStyle(el).position === 'sticky') return;
    const slow = matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', near = how => el.isConnected && el.scrollIntoView({ block: 'start', behavior: how }); near(slow);
    for (const ms of [900, 1800]) setTimeout(() => { if (step === at && !moved && el.isConnected && el.getBoundingClientRect().top > innerHeight / 3) near(slow); }, ms); }; find();
}
const MARKS = { bonus: '.rew', pick: '.tools2', trade: '#ord', orders: '.bk', wallet: '.lead', auto: '#k', points: '.habits', coins: '#cf' };
// Offered once, to a member who has not traded yet. app.js calls this after each page change.
function tourOffer() { if (step < 0 && me && !me.fills.length && !tourSeen() && !['confirm', 'reset', 'review', 'tour'].includes(location.pathname.split('/')[1])) { step = 0; tourDraw(); } else if (step >= 0 && !me) tourEnd(); }
document.addEventListener('click', e => { if (e.target.closest('[data-tour-end]')) return tourEnd(); const b = e.target.closest('[data-tour-go]'); if (b) tourTo(step + +b.dataset.tourGo); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && step >= 0 && !$('.ticket.open')) tourEnd(); });
for (const k of ['wheel', 'touchmove']) addEventListener(k, () => moved = true, { passive: true });
const guidePages = {
  tour() {
    if (me) { window.history.replaceState(null, '', TOUR[1][3]); step = 1; route(); return tourTo(1); }
    main.innerHTML = `<div class="wrap page text"><h1>Take the tour</h1><p>The tour walks you through your own practice account in about two minutes: your bonus, a first trade, orders, your wallet, automatic plans, EKAM points and submitting a coin.</p><p><a class="btn gold" href="/account?new">Create a practice account</a> <a class="btn" href="/account">Sign in</a></p><p>You can also <a href="${GUIDE}">read the full guide</a> without an account.</p></div>`;
  }
};
