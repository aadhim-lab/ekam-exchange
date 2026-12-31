'use strict';
const $ = s => document.querySelector(s), ua = navigator.userAgent, android = /Android/i.test(ua), ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
if (ios) document.body.classList.add('is-ios');
if (android && $('#second')) { $('#second').href = '/app/'; $('#second').textContent = 'Get the Android app'; }
if ($('#get')) fetch('/app/version.json', { cache: 'no-store' }).then(r => { if (!r.ok) throw 0; return r.json(); }).then(v => { if (/^[\d.]+$/.test(v.name)) $('#ver').textContent = `Version ${v.name}. ` + $('#ver').textContent; }).catch(() => { $('#get').innerHTML = '<b>The download is being prepared.</b> Please check back soon.'; });
if ($('#market')) {
  const X = 'https://exchange.ekamcoin.io'; let B, cur; try { cur = localStorage.cur; } catch {} if (cur !== 'USD') cur = 'INR';
  const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const inr = () => cur === 'INR' && B.inr, money = (v, short) => { v *= inr() || 1; if (short && inr()) return '₹' + (v / (v >= 1e12 ? 1e12 : 1e7)).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + (v >= 1e12 ? ' lakh cr' : ' cr'); return (inr() ? '₹' : '$') + v.toLocaleString(inr() ? 'en-IN' : 'en-US', short ? { notation: 'compact', maximumFractionDigits: 2 } : { minimumFractionDigits: v < 1 || (inr() && v >= 1e5) ? 0 : 2, maximumFractionDigits: inr() && v >= 1e5 ? 0 : v >= 1 ? 2 : 6 }); };
  const pct = v => v == null ? el('span', 'soft', 'Not available') : el('span', Math.abs(v) < .005 ? 'soft' : v < 0 ? 'down' : 'up', (Math.abs(v) < .005 ? '' : v < 0 ? '−' : '+') + Math.abs(v).toFixed(2) + '%');
  const line = l => { const N = 'http://www.w3.org/2000/svg', s = document.createElementNS(N, 'svg'), p = document.createElementNS(N, 'path'); s.setAttribute('viewBox', '0 0 120 36'); s.setAttribute('aria-hidden', 'true'); if (l.length > 1) { const a = Math.min(...l), z = Math.max(...l); p.setAttribute('d', l.map((v, i) => `${i ? 'L' : 'M'}${(i / (l.length - 1) * 118 + 1).toFixed(1)} ${(33 - (v - a) / (z - a || 1) * 30).toFixed(1)}`).join('')); s.setAttribute('class', l.at(-1) < l[0] ? 'down' : 'up'); } s.append(p); return s; };
  const draw = () => {
    const c = B.coins, up = c.filter(x => x.d1 > 0).length, cap = c.reduce((n, x) => n + (x.cap || 0), 0);
    $('#mood').textContent = `${up} of the ${c.length} coins listed on Ekam rose in the past 24 hours.` + (cap ? ` Together they are worth about ${money(cap, true)}.` : '');
    $('#rows').replaceChildren(...c.slice(0, 8).map(x => { const r = el('tr'), n = el('td'), a = el('a', '', x.name); a.href = X + '/price/' + encodeURIComponent(x.id); a.append(el('small', '', x.sym)); n.append(a); r.append(n, el('td', '', money(x.price))); const d = el('td'); d.append(pct(x.d1)); const w = el('td', 'w'); w.append(pct(x.d7)); const s = el('td', 'w'); s.append(line(x.line || [])); r.append(d, w, el('td', 'w', x.cap ? money(x.cap, true) : 'Not known'), s); return r; }));
    document.querySelectorAll('[data-cur]').forEach(b => b.setAttribute('aria-pressed', b.dataset.cur === (inr() ? 'INR' : 'USD')));
    const g = el('a', '', 'CoinGecko'); g.href = 'https://www.coingecko.com'; g.rel = 'noopener'; $('#src').replaceChildren(B.sample ? 'Test copy with made-up sample prices. ' : `Prices at ${new Date(B.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. Powered by `, B.sample ? '' : g, B.sample ? '' : '. This is information, not advice.');
    $('#market').hidden = false;
  };
  document.querySelectorAll('[data-cur]').forEach(b => { b.onclick = () => { cur = b.dataset.cur; try { localStorage.cur = cur; } catch {} draw(); }; });
  const load = () => fetch(X + '/api/board').then(r => r.json()).then(j => { if (j.coins?.length) { B = j; draw(); } }).catch(() => {}); load(); setInterval(() => { if (!document.hidden) load(); }, 12e4);
}
