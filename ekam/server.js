'use strict';
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), zlib = require('node:zlib');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const Engine = require('./engine'), Feed = require('./feed'), Ai = require('./ai'), Features = require('./features'), Mail = require('./mail'), Twofa = require('./twofa'), { open } = require('./db');

const ACTIVITIES = { yoga: ['Yoga or stretching', 20], walk: ['Walk of 30 minutes', 15], breath: ['Breathing or meditation', 15], sleep: ['Seven hours of sleep', 10], water: ['Eight glasses of water', 5] };
const DAY = 864e5, SESSION = 14 * DAY;
const today = (t = Date.now()) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10); // India date
let backup = null; try { const p = require('./prices-backup'); backup = Object.assign((...a) => p.backup(...a), { source: p.NAME }); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const PAGES = {
  '/': ['Ekam Exchange: practice crypto trading at live prices', 'Track live crypto prices, practise trading with $12,500 of practice cash and earn EKAM wellness points.'],
  '/markets': ['Live crypto prices in USD and INR | Ekam Exchange', 'Prices, 24-hour changes and seven-day charts for leading crypto assets.'],
  '/trade': ['Practice trading | Ekam Exchange', 'Place market and limit orders with practice cash at live reference prices.'],
  '/wallet': ['Your practice wallet | Ekam Exchange', 'Balances, open orders and history.'],
  '/ekam': ['EKAM wellness points | Ekam Exchange', 'Earn points for yoga, walking, breathing, sleep and water.'],
  '/coin': ['What is EKAM? | Ekam Exchange', 'EKAM is earned through daily wellness activities. It is not trading and has no price.'],
  '/account': ['Your account | Ekam Exchange', 'Sign in or create a practice account.'],
  '/forgot': ['Reset your password | Ekam Exchange', 'Get a link to choose a new password.'], '/reset': ['Choose a new password | Ekam Exchange', 'Choose a new password for your practice account.'], '/confirm': ['Confirm your email | Ekam Exchange', 'Confirm the email address of your practice account.'],
  '/security': ['Password and two-step sign-in | Ekam Exchange', 'Change your password and set up an authenticator app.'],
  '/tour': ['Take the tour | Ekam Exchange', 'A two-minute tour of your practice account on Ekam.'],
  '/help': ['Help | Ekam Exchange', 'Ask how Ekam works, or contact the support team.'],
  '/terms': ['Beta terms | Ekam Exchange', 'Terms for the Ekam practice beta.'], '/privacy': ['Privacy | Ekam Exchange', 'What Ekam stores and how to delete it.'], ...Features.PAGES };
class Fail extends Error { constructor(code, msg, need) { super(msg); this.code = code; this.need = need; } }

function build(cfg) {
  const db = open(cfg.dbPath);
  let engine, features;
  const feed = Feed.create({ db, key: cfg.key, everyMs: cfg.everyMs, sample: cfg.sample, backup: cfg.backup === undefined ? null : cfg.backup, extra: () => features ? features.listed() : [], onUpdate: syms => { for (const s of syms) try { engine.onPrice(s); } catch (e) { console.error('Order fill failed', s, e); } try { features.tick(); } catch (e) { console.error('Plans:', e); } } });
  engine = Engine.create(db, { getRef: feed.ref, coins: { solo: s => s === Features.PEKAM, includes: s => s === Features.PEKAM || Feed.SYMS.includes(s) || features.listed().some(c => c.sym === s), closed: s => features.listed().some(c => c.sym === s && c.status === 'hidden') } });
  const { q, tx } = engine;
  const paused = () => q("SELECT v FROM settings WHERE k='paused'").get()?.v === '1';

  const hits = new Map();
  const limit = (key, max, ms) => {
    const now = Date.now(), h = hits.get(key);
    if (!h || h.until < now) { hits.set(key, { n: 1, until: now + ms }); return; }
    if (++h.n > max) throw new Fail(429, 'Too many attempts. Wait a few minutes and try again.');
  };
  const twofa = Twofa.create({ db, q, tx, Fail, now: cfg.now, keyFile: cfg.dbPath === ':memory:' ? null : path.join(path.dirname(cfg.dbPath), 'twofa.key') });
  features = Features.create({ db, q, engine, feed, base: Feed.COINS, paused, limit, today, Fail, now: cfg.now, twoStep: twofa.isOn });
  const ai = Ai.create({ db, q, cfg: cfg.ai, snap: () => feed.snap, fresh: feed.fresh, coins: Feed.SYMS, activities: ACTIVITIES, today, support: cfg.support, mail: !!cfg.mail?.user, limit, Fail });
  const origin = cfg.domain ? 'https://' + cfg.domain : '';
  const mail = Mail.create({ db, q, cfg: cfg.mail, origin, support: cfg.support, Fail, now: cfg.now, retry: cfg.mail?.retry });
  const sweep = setInterval(() => { const n = Date.now(); for (const [k, h] of hits) if (h.until < n) hits.delete(k); q('DELETE FROM sessions WHERE expires<?').run(n); mail.sweep(); twofa.sweep(); }, 60e3); sweep.unref();

  const hash = async p => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + (await scrypt(p, salt, 64)).toString('hex'); };
  const check = async (p, h) => { const [s, k] = h.split(':'); return crypto.timingSafeEqual(await scrypt(p, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); };
  const DUMMY = '00'.repeat(16) + ':' + '00'.repeat(64);
  const sha = t => crypto.createHash('sha256').update(t).digest('hex');
  const COMMON = /^(pass(word|code)|qwerty(uiop)?|asdfghjkl|zxcvbnm|letmein|welcome|iloveyou|admin(istrator)?|bitcoin|crypto|ekam(coin|exchange)?|india|abcdef(gh|ghij)?|abc|changeme|secret|login)*$/;
  const goodPass = (v, mailAddress = '') => {
    const p = String(v || ''); if (p.length < 10 || p.length > 200) throw new Fail(400, 'Use a password of at least 10 characters.');
    const low = p.toLowerCase(), core = low.replace(/[^a-z]/g, ''), name = mailAddress.split('@')[0].replace(/[^a-z]/g, ''), rest = low.replace(/[a-z]/g, '');
    // Guessers try these first: well-known words or the member's own address with a few numbers added, digit runs, and one or two repeated characters.
    if (new Set(low).size < 4 || low === mailAddress || '01234567890123456789'.includes(low) || '98765432109876543210'.includes(low) || rest.length < 6 && (COMMON.test(core) || name.length > 3 && core === name)) throw new Fail(400, 'That password is too easy to guess. Try three or four unrelated words.');
    return p;
  };
  const changed = () => new Fail(409, 'Your password was just changed. Sign in again.'); // for example by a reset while this request was waiting
  // Security changes ask for the password again, and for a code when two-step sign-in is on. An open session alone is not enough.
  const again = async (user, body) => { limit('d' + user.id, 8, 900e3); if (!await check(String(body.password || '').slice(0, 200), user.pass)) throw new Fail(403, 'Password is wrong.'); await twofa.prove(user.id, body.code); if (q('SELECT pass FROM users WHERE id=?').get(user.id)?.pass !== user.pass) throw changed(); hits.delete('d' + user.id); };
  const othersOut = (user, req) => q('DELETE FROM sessions WHERE user_id=? AND token<>?').run(user.id, sha(tokenOf(req)));
  const cookieName = cfg.secure ? '__Host-ekam' : 'ekam';
  const cookie = (v, age) => `${cookieName}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${cfg.secure ? '; Secure' : ''}`;
  const tokenOf = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const userOf = req => { const t = tokenOf(req); return t && q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?').get(sha(t), Date.now()); };
  const login = (res, id) => { const t = crypto.randomBytes(32).toString('base64url'); q('INSERT INTO sessions VALUES(?,?,?)').run(sha(t), id, Date.now() + SESSION); res.setHeader('Set-Cookie', cookie(t, SESSION / 1000)); };
  const email = v => { v = String(v || '').trim().toLowerCase(); if (v.length > 200 || !/^[^\s@"<>,;=]+@[^\s@"<>,;=]+\.[^\s@"<>,;=]{2,}$/.test(v)) throw new Fail(400, 'Enter a valid email address.'); return v; };

  function me(u) {
    const bals = q('SELECT asset,available,locked FROM balances WHERE user_id=? AND available+locked>0').all(u.id);
    const orders = q("SELECT id,coin,side,type,price,qty,remaining,status,created,EXISTS(SELECT 1 FROM plan_orders x WHERE x.order_id=orders.id) plan FROM orders WHERE user_id=? AND status='open' ORDER BY id DESC").all(u.id);
    const fills = q('SELECT f.id,f.coin,f.side,f.price,f.qty,f.fee,f.venue,f.created FROM fills f JOIN orders o ON o.id=f.order_id WHERE o.user_id=? ORDER BY f.id DESC LIMIT 50').all(u.id);
    const points = q('SELECT COALESCE(SUM(points),0) n FROM activities WHERE user_id=?').get(u.id).n + features.bonus(u.id).points;
    const done = q('SELECT kind FROM activities WHERE user_id=? AND day=?').all(u.id, today()).map(r => r.kind);
    const days = new Set(q('SELECT DISTINCT day FROM activities WHERE user_id=? ORDER BY day DESC LIMIT 400').all(u.id).map(r => r.day));
    let streak = 0, t = Date.now(); if (!days.has(today(t))) t -= DAY; while (days.has(today(t))) { streak++; t -= DAY; }
    return { email: u.email, confirmed: mail.isConfirmed(u.id), twofa: twofa.state(u.id), start: features.startOf(u.id), pekam: features.pekamFlow(u.id), owner: features.isOwner(u), balances: bals, orders, fills, ekam: { points, done, streak } };
  }

  const routes = {
    'GET /api/health': () => ({ ok: true, prices: feed.fresh() }),
    'GET /api/markets': () => { const f = feed.fresh(), p = paused(); return share('markets', [feed.snap, f, p], () => ({ ...feed.snap, fresh: f, paused: p })); },
    'GET /api/board': ({ res }) => { res.setHeader('Access-Control-Allow-Origin', '*'); return share('board', [feed.board, feed.snap], () => ({ at: feed.board.at, inr: feed.snap.inr, source: 'CoinGecko', sample: !!cfg.sample, coins: feed.board.coins })); }, // public prices only, also read by the main site
    'GET /api/chart': async ({ url, ip }) => { limit('h' + ip, 60, 60e3); const days = Number(url.searchParams.get('days')); if (![30, 90, 365].includes(days)) throw new Fail(400, 'Choose 30, 90 or 365 days.'); let points; try { points = await feed.chart(url.searchParams.get('coin'), days); } catch (e) { console.error('Chart:', e.message); throw new Fail(503, 'Longer charts are not available right now. Try again later.'); } if (!points) throw new Fail(404, 'That chart is not available.'); return { points }; },
    'GET /api/ai': () => ai.state(),
    'POST /api/ai/chat': ai.chat,
    'POST /api/ai/wellness': ai.wellness,
    'GET /api/activities': () => Object.entries(ACTIVITIES).map(([id, [name, points]]) => ({ id, name, points })),
    'GET /api/book': ({ url }) => { const c = url.searchParams.get('coin'); if (!engine.coins.includes(c)) throw new Fail(404, 'That market is not available.'); return engine.book(c); },
    'GET /api/me': ({ user }) => user ? me(user) : null,
    'POST /api/waitlist': ({ body, ip }) => { limit('w' + ip, 60, 3600e3); q('INSERT INTO waitlist VALUES(?,?) ON CONFLICT DO NOTHING').run(email(body.email), Date.now()); return { ok: true }; },
    'POST /api/signup': async ({ body, ip, res }) => {
      limit('s' + ip, 300, 3600e3);
      const e = email(body.email), p = goodPass(body.password, e);
      if (body.adult !== true || body.terms !== true) throw new Fail(400, 'Confirm that you are 18 or older and accept the beta terms.');
      const h = await hash(p);
      const id = tx(() => {
        if (q('SELECT 1 FROM users WHERE email=?').get(e)) throw new Fail(409, 'An account with this email already exists. Sign in instead.');
        const n = Number(q('INSERT INTO users(email,pass,notify,terms_at,created) VALUES(?,?,?,?,?)').run(e, h, body.notify === true ? 1 : 0, Date.now(), Date.now()).lastInsertRowid);
        engine.openAccount(n); return n;
      });
      const bonus = features.welcome({ id, email: e }, ip);
      mail.confirm({ id, email: e }); // the account works even if this email cannot be sent
      login(res, id); return { ok: true, start: features.startOf(id), bonus };
    },
    'POST /api/signin': async ({ body, ip, res }) => {
      const e = email(body.email); limit('i' + ip, 150, 900e3); limit('e' + ip + e, 8, 900e3);
      const all = 'account ' + e; limit(all, 100, 3600e3); // wrong passwords from every address together, so changing address does not give endless guesses. Unknown emails count the same way
      const u = q('SELECT * FROM users WHERE email=?').get(e), ok = await check(String(body.password || '').slice(0, 200), u ? u.pass : DUMMY);
      if (!u || !ok) throw new Fail(401, 'Email or password is wrong.');
      hits.delete('e' + ip + e); const h = hits.get(all); if (h) h.n--; await twofa.prove(u.id, body.code); // the password was right, so only wrong codes count from here, for the account and not the address
      if (q('SELECT pass FROM users WHERE id=?').get(u.id)?.pass !== u.pass) throw new Fail(401, 'Email or password is wrong.'); // changed while we were checking
      login(res, u.id); return { ok: true };
    },
    'POST /api/forgot': ({ body, ip }) => { // the answer is the same for every address, so it does not show who has an account
      const e = email(body.email); limit('f' + ip, 40, 900e3);
      if (!mail.on) throw new Fail(503, 'Password emails are not available yet. Write to the support team instead.');
      const u = q('SELECT id,email FROM users WHERE email=?').get(e); if (u) mail.reset(u); return { ok: true };
    },
    'POST /api/reset': async ({ body, ip }) => {
      limit('r' + ip, 20, 900e3); const p = goodPass(body.password);
      mail.use(body.token, 'reset'); const h = await hash(p);
      const u = tx(() => { const id = mail.use(body.token, 'reset'); // checked again, because hashing takes a moment and a link works once
        q('UPDATE users SET pass=? WHERE id=?').run(h, id); q('DELETE FROM sessions WHERE user_id=?').run(id); mail.clear(id); mail.mark(id); return q('SELECT id,email FROM users WHERE id=?').get(id); });
      mail.changed(u); return { ok: true };
    },
    'POST /api/confirm': ({ body, ip }) => { limit('c' + ip, 200, 900e3); tx(() => { const id = mail.use(body.token, 'confirm'); mail.mark(id); mail.clear(id, 'confirm'); }); return { ok: true }; },
    'POST /api/confirm-again': ({ user }) => {
      if (mail.isConfirmed(user.id)) return { ok: true };
      const no = mail.confirm(user); if (no) throw new Fail(no === 'address' ? 429 : 503, no === 'address' ? 'We already sent this a few times. Check your spam folder, or try again tomorrow.' : 'We cannot send this right now. Please try again tomorrow.'); return { ok: true };
    },
    'POST /api/password': async ({ body, user, req }) => {
      const p = goodPass(body.next, user.email); await again(user, body); const h = await hash(p);
      tx(() => { if (!q('UPDATE users SET pass=? WHERE id=? AND pass=?').run(h, user.id, user.pass).changes) throw changed(); othersOut(user, req); mail.clear(user.id, 'reset'); });
      mail.changed(user, true); return { ok: true };
    },
    'POST /api/2fa/start': async ({ body, user }) => { await again(user, body); return twofa.start(user); },
    'POST /api/2fa/on': async ({ body, user, req }) => { const codes = await twofa.confirm(user.id, body.code); othersOut(user, req); mail.twofa(user, true); return { codes }; },
    'POST /api/2fa/codes': async ({ body, user }) => { await again(user, body); return { codes: await twofa.renew(user.id) }; },
    'POST /api/2fa/off': async ({ body, user }) => { await again(user, body); if (twofa.off(user.id)) mail.twofa(user, false); return { ok: true }; },
    'POST /api/signout': ({ req, res }) => { const t = tokenOf(req); if (t) q('DELETE FROM sessions WHERE token=?').run(sha(t)); res.setHeader('Set-Cookie', cookie('', 0)); return { ok: true }; },
    'POST /api/order': ({ body, user }) => {
      limit('o' + user.id, 60, 60e3);
      if (paused()) throw new Fail(503, 'Practice trading is paused. Your balances are unchanged.');
      const o = engine.place(user.id, body); features.grids(); return { id: o.id, status: o.status, remaining: o.remaining };
    },
    'POST /api/cancel': ({ body, user }) => { if (features.inPlan(user.id, Number(body.id) || 0)) throw new Fail(409, 'This order belongs to an automatic plan. Stop the plan on the Auto page to cancel it.'); engine.cancel(user.id, Number(body.id) || 0); return { ok: true }; },
    'POST /api/activity': ({ body, user }) => {
      const a = typeof body.kind === 'string' && Object.hasOwn(ACTIVITIES, body.kind) && ACTIVITIES[body.kind]; if (!a) throw new Fail(400, 'Choose an activity from the list.');
      if (!q('INSERT INTO activities VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(user.id, today(), body.kind, a[1]).changes) throw new Fail(409, 'You already logged that today.');
      return { points: a[1] };
    },
    'POST /api/delete-account': async ({ body, user, res }) => {
      limit('d' + user.id, 8, 900e3);
      if (!await check(String(body.password || '').slice(0, 200), user.pass)) throw new Fail(401, 'Password is wrong.');
      await twofa.prove(user.id, body.code);
      tx(() => { features.leave(user); q('DELETE FROM waitlist WHERE email=?').run(user.email); q('DELETE FROM users WHERE id=?').run(user.id); });
      res.setHeader('Set-Cookie', cookie('', 0)); return { ok: true };
    }, ...features.routes };
  const NEEDS_USER = new Set(['POST /api/order', 'POST /api/cancel', 'POST /api/activity', 'POST /api/ai/wellness', 'POST /api/confirm-again', 'POST /api/delete-account', 'POST /api/password', 'POST /api/2fa/start', 'POST /api/2fa/on', 'POST /api/2fa/codes', 'POST /api/2fa/off', ...features.needsUser]);

  const readBody = req => new Promise((ok, no) => {
    let n = 0; const parts = [];
    req.on('data', d => { n += d.length; if (n > 10_000) { no(new Fail(413, 'That request is too large.')); req.resume(); } else parts.push(d); });
    req.on('end', () => { try { const b = JSON.parse(Buffer.concat(parts) || '{}'); if (!b || typeof b !== 'object' || Array.isArray(b)) throw 0; ok(b); } catch { no(new Fail(400, 'That request could not be read.')); } });
    req.on('error', no);
  });

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
  const pub = path.join(__dirname, 'public'), files = new Map();
  (function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else files.set('/' + path.relative(pub, p).split(path.sep).join('/'), fs.readFileSync(p)); } })(pub);
  const ver = sha(Buffer.concat(['/app.js', '/style.css', '/theme.js', '/coins.svg', '/market.js', '/content.json', '/features.js', '/security.js'].map(f => files.get(f)))).slice(0, 10);
  const shell = files.get('/index.html').toString().replaceAll('{{v}}', ver).replace('{{support}}', () => esc(cfg.support || '')).replace('{{mail}}', mail.on ? '1' : ''); files.delete('/index.html');

  const packed = new WeakMap(), pack = b => { let z = packed.get(b); if (!z) packed.set(b, z = zlib.gzipSync(b)); return z; }; // files and shared prices are compressed once, not for every visitor
  const shared = new Map(), share = (k, tag, make) => { const o = shared.get(k); if (o && o.tag.every((t, i) => t === tag[i])) return o.buf; const buf = Buffer.from(JSON.stringify(make())); shared.set(k, { tag, buf }); return buf; };
  const send = (req, res, code, type, data, cache) => {
    const once = Buffer.isBuffer(data); data = once ? data : Buffer.from(data); res.statusCode = code; res.setHeader('Content-Type', type + (/font|image/.test(type) ? '' : '; charset=utf-8')); res.setHeader('Cache-Control', cache);
    if (data.length > 1000 && !type.startsWith('font') && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { data = once ? pack(data) : zlib.gzipSync(data); res.setHeader('Content-Encoding', 'gzip'); res.setHeader('Vary', 'Accept-Encoding'); }
    res.setHeader('Content-Length', data.length); res.end(req.method === 'HEAD' ? undefined : data);
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (cfg.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const url = URL.parse(req.url.startsWith('/') ? 'http://x' + req.url : req.url); if (!url) throw new Fail(400, 'That address could not be read.');
      const p = url.pathname, method = req.method === 'HEAD' ? 'GET' : req.method;
      if (p.startsWith('/api/')) {
        const name = method + ' ' + p, h = Object.hasOwn(routes, name) && routes[name]; if (!h) throw new Fail(404, 'Not found.');
        let body = {};
        if (method === 'POST') {
          // Browsers cannot send JSON cross-site without permission, so this and the Origin check stop forged requests.
          if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Fail(415, 'Send JSON.');
          const o = req.headers.origin; if (o && URL.parse(o)?.host !== req.headers.host) throw new Fail(403, 'Request blocked.');
          body = await readBody(req);
        }
        const user = userOf(req); if (NEEDS_USER.has(name) && !user) throw new Fail(401, 'Sign in first.');
        const ip = (cfg.proxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
        const out = await h({ req, res, url, body, user, ip });
        return send(req, res, 200, 'application/json', Buffer.isBuffer(out) ? out : JSON.stringify(out), 'no-store');
      }
      if (method !== 'GET') throw new Fail(405, 'Not allowed.');
      if (files.has(p)) return send(req, res, 200, TYPES[path.extname(p)] || 'application/octet-stream', files.get(p), url.search || p.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
      if (p === '/robots.txt') return send(req, res, 200, 'text/plain', `User-agent: *\nDisallow: /api/\n${origin ? `Sitemap: ${origin}/sitemap.xml\n` : ''}`, 'public, max-age=3600');
      const coin = /^\/trade\/([A-Z]+)$/.exec(p)?.[1];
      if (p === '/sitemap.xml' && origin) return send(req, res, 200, 'application/xml', `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/markets', '/auto', '/profit', '/rewards', '/coins', '/practice-ekam', '/ekam', '/coin', '/tour', '/help', '/terms', '/privacy', ...Feed.SYMS.map(s => '/trade/' + s), ...feed.board.coins.map(c => '/price/' + c.id)].map(u => `<url><loc>${origin}${u}</loc></url>`).join('')}</urlset>`, 'public, max-age=3600');
      let meta = Object.hasOwn(PAGES, p) && PAGES[p];
      const pid = /^\/price\/([a-z0-9._-]{1,80})$/.exec(p)?.[1], pc = pid && feed.board.coins.find(c => c.id === pid);
      if (pc) meta = [`${pc.name} (${pc.sym}) price, market size and supply | Ekam Exchange`, `Live ${pc.name} price in dollars and rupees, with market size, supply, trading volume and charts.`];
      const n = coin && (Feed.COINS.find(c => c[1] === coin)?.[2] || features.listed().find(c => c.sym === coin)?.name);
      if (coin === Features.PEKAM) meta = PAGES['/practice-ekam'];
      if (n) { meta = [`${n} (${coin}) price and practice trading | Ekam Exchange`, `Live ${n} price, seven-day chart and practice trading.`]; }
      const html = shell.replace('{{title}}', () => esc(meta ? meta[0] : 'Page not found | Ekam Exchange')).replaceAll('{{desc}}', () => esc(meta ? meta[1] : '')).replace('{{canon}}', origin && meta ? `<link rel="canonical" href="${origin}${p}">` : '');
      send(req, res, meta ? 200 : 404, 'text/html', html, 'no-cache');
    } catch (e) {
      const code = e instanceof Fail ? e.code : e instanceof Engine.OrderError ? 400 : 500;
      if (code === 500) console.error(e);
      if (!res.headersSent) send(req, res, code, 'application/json', JSON.stringify({ error: code === 500 ? 'Something failed on our side. Try again.' : e.message, ...(e.need ? { need: e.need } : {}) }), 'no-store');
    }
  });
  server.requestTimeout = 20e3;
  return { server, db, feed, engine, ai, features, mail, twofa, close() { mail.stop(); feed.stop(); features.stop(); ai.stop(); clearInterval(sweep); server.close(); server.closeAllConnections(); db.close(); } };
}

if (require.main === module) {
  const env = process.env, dir = env.DATA_DIR || path.join(__dirname, 'data'); fs.mkdirSync(dir, { recursive: true });
  const prod = env.NODE_ENV === 'production';
  const app = build({ dbPath: path.join(dir, 'ekam.db'), key: env.COINGECKO_API_KEY, sample: env.SAMPLE_PRICES === '1', secure: prod, proxy: prod, backup, domain: env.DOMAIN, support: env.SUPPORT_EMAIL, ai: Ai.fromEnv(env), mail: Mail.fromEnv(env), everyMs: Math.max(60, Number(env.PRICE_SECONDS) || 300) * 1000 });
  app.server.listen(Number(env.PORT) || 3000, () => console.log('Ekam is running on port', Number(env.PORT) || 3000));
  app.feed.start(); app.ai.start();
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { app.close(); process.exit(0); });
}
module.exports = { build, today, ACTIVITIES };
