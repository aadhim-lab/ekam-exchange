'use strict';
// Price alerts: the page to manage them, and the message that appears on every page when one triggers. app.js loads after this file.
const alertText = a => `${esc(M.coins[a.coin]?.name || a.coin)} ${a.side === 'above' ? 'rose' : 'fell'} to your price of ${usd(a.price / 1e6)}`;
let alertsShown = '';
function alertBar() { // called by header(), and only redrawn on a change so that screen readers say it once
  const l = me?.alerts || [], key = l.length ? !!M.at + l.map(a => a.id).join() : '', box = $('#alerted'); if (key === alertsShown) return; alertsShown = key;
  box.innerHTML = l.length ? `<div class="wrap"><ul>${l.slice(0, 3).map(a => `<li><b>${alertText(a)}.</b> It was ${usd(a.hit_price / 1e6)} on ${when(a.hit_at)}. <a href="/trade/${a.coin}">Open ${a.coin}</a></li>`).join('')}${l.length > 3 ? `<li><a href="/alerts">See all ${l.length} alerts</a></li>` : ''}</ul><button type="button" class="icon" data-alerts-seen aria-label="Dismiss">${ic('x')}</button></div>` : '';
}
async function loadAlerts() { const who = me; if (!who) return; const l = await api('alerts/new'); if (me?.email !== who.email) return; me.alerts = l; alertBar(); }
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-alerts-seen]'); if (!b || !me) return; b.disabled = true;
  try { await api('alerts/seen', { ids: me.alerts.map(a => a.id) }); await loadAlerts(); } catch (x) { toast(x.message); b.disabled = false; }
});
setInterval(() => document.hidden || loadAlerts().catch(() => {}), 60e3);
document.addEventListener('visibilitychange', () => document.hidden || loadAlerts().catch(() => {}));

const alertPages = {
  alerts() {
    const how = 'Choose a coin and a price. When the price gets there, a message appears at the top of Ekam.';
    if (!me) return signUp('Price alerts', how);
    const open = coins().filter(c => !c.closed); if (!open.length) { main.innerHTML = '<div class="wrap page"><h1>Price alerts</h1><p>Live prices have not loaded yet. Reload the page in a minute.</p></div>'; return; }
    const mine = view, want = new URLSearchParams(location.search).get('coin'), first = open.find(c => c.sym === want) || open[0]; let side = 'above', list = null;
    main.innerHTML = `<div class="wrap page"><h1>Price alerts</h1><p>${how} Alerts never buy or sell anything.</p><div class="two auto"><form id="alf" class="card"><label for="alc" style="margin-top:0">Coin</label><select id="alc">${open.map(c => `<option value="${c.sym}" ${c === first ? 'selected' : ''}>${esc(c.name)} (${c.sym})</option>`).join('')}</select><p class="soft" id="alv"></p><div style="margin:14px 0">${seg('alside', [['above', 'Rises to'], ['below', 'Falls to']], side)}</div><label for="alp">Price in US dollars</label><input id="alp" inputmode="decimal" autocomplete="off" aria-describedby="alr"><p class="soft" id="alr"></p><button class="gold" style="width:100%">Set alert</button><p class="err" role="alert"></p><p class="soft">Prices update every few minutes, so a very short jump can be missed. You see the message the next time you open Ekam. We do not send an email.</p></form><div id="all"><p class="soft">Loading your alerts</p></div></div></div>`;
    const c = () => M.coins[$('#alc').value];
    const hint = () => { const p = c()?.price / 1e6, v = micro($('#alp').value) / 1e6; $('#alv').textContent = p ? `Live price ${usd(p)}.` : 'No live price right now.'; $('#alp').placeholder = p ? 'For example ' + plain(p * (side === 'above' ? 1.05 : .95)) : '';
      $('#alr').textContent = v > 0 && p ? `${Math.abs((v / p - 1) * 100).toFixed(1)}% ${v >= p ? 'above' : 'below'} the live price${M.inr ? `, about ${new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: digits(v * M.inr) }).format(v * M.inr)}` : ''}.` : ''; };
    const row = a => `<li><div class="name">${coinIc(a.coin)}<div><b>${a.coin} ${a.side === 'above' ? 'rises to' : 'falls to'} ${usd(a.price / 1e6)}</b><br><span class="soft">${a.hit_at ? `Reached on ${when(a.hit_at)}, at ${usd(a.hit_price / 1e6)}` : M.coins[a.coin] ? `Now ${usd(M.coins[a.coin].price / 1e6)}` : 'No live price right now'}</span></div></div><button type="button" class="quiet" data-aldel="${a.id}" aria-label="Delete the ${a.coin} alert at ${usd(a.price / 1e6)}">Delete</button></li>`;
    const draw = () => { const on = list.filter(a => !a.hit_at), hit = list.filter(a => a.hit_at); $('#all').innerHTML = `<h2>Waiting</h2>${on.length ? `<ul class="plain">${on.map(row).join('')}</ul>` : '<p class="empty">No alerts waiting. Set one and it appears here.</p>'}${hit.length ? `<h2 class="box">Reached</h2><ul class="plain">${hit.map(row).join('')}</ul>` : ''}`; };
    const load = async () => { const l = await api('alerts'); if (view !== mine) return; list = l; draw(); };
    hint(); load().catch(e => toast(e.message));
    $('#alf').addEventListener('input', hint);
    main.addEventListener('click', e => { const b = e.target.closest('[data-alside]'); if (!b) return; side = b.dataset.alside; main.querySelectorAll('[data-alside]').forEach(x => x.setAttribute('aria-pressed', x === b)); hint(); }, { signal: ctl.signal });
    onClick('[data-aldel]', async b => { await api('alerts/delete', { id: +b.dataset.aldel }); await Promise.all([load(), loadAlerts()]); toast('Alert deleted'); });
    submit('#alf', async () => { const price = micro($('#alp').value); if (!(price > 0)) throw new Error('Enter a price in dollars.'); await api('alerts', { coin: $('#alc').value, side, price }); toast('Alert set'); await load(); if (view === mine) { $('#alp').value = ''; hint(); } });
    every(() => Promise.all([loadM(), load()]).then(() => view === mine && hint()).catch(() => {}), 30e3);
  }
};
