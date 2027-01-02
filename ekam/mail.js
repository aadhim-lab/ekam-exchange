'use strict';
// Account emails: confirm an address, reset a password, and notices about password and two-step changes. Off until MAIL_USER and MAIL_PASS_B64 are set (ekam mail-setup).
// They go through the domain's own mail provider, so SPF, DKIM and DMARC match. Never send from this server directly.
const crypto = require('node:crypto'), nodemailer = require('nodemailer');
const HOUR = 3600e3, DAY = 24 * HOUR, LIFE = { confirm: 2 * DAY, reset: HOUR };
const RETRY = [60e3, 5 * 60e3, 15 * 60e3, HOUR]; // a new domain is slowed down by the provider for its first 30 days
// One person's mailbox, whatever they add after a plus sign, and with Gmail's dots ignored.
const mailbox = e => { let [n, d] = e.toLowerCase().split('@'); n = n.split('+')[0]; if (d === 'googlemail.com') d = 'gmail.com'; if (d === 'gmail.com') n = n.replaceAll('.', ''); return n + '@' + d; };
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const clean = e => `${e.responseCode || e.code || ''} ${e.response || e.message || e}`.replace(/[^\s<>"]+@[^\s<>"]+/g, '(address)').replace(/https?:\S+/g, '(link)').slice(0, 200).trim();

const schema = db => db.exec(`
  CREATE TABLE IF NOT EXISTS confirmed(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS mail_tokens(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS mails(id INTEGER PRIMARY KEY, who TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, note TEXT NOT NULL DEFAULT '');
  CREATE INDEX IF NOT EXISTS mails_at ON mails(at);`);

const fromEnv = env => env.MAIL_USER && env.MAIL_PASS_B64 ? {
  user: env.MAIL_USER, pass: Buffer.from(env.MAIL_PASS_B64, 'base64').toString(), host: env.MAIL_HOST || 'smtp.hostinger.com', port: Number(env.MAIL_PORT) || 465,
  perDay: Math.max(1, Number(env.MAIL_PER_DAY) || 90) } : {};

const transport = c => nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, requireTLS: c.port !== 465, name: c.user.split('@')[1], auth: { user: c.user, pass: c.pass },
  connectionTimeout: 15e3, greetingTimeout: 15e3, socketTimeout: 30e3, disableFileAccess: true, disableUrlAccess: true, ...c.options });

// Short, plain messages with one link to our own domain and no images or tracking: these are the least likely to be filtered.
const html = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
function message(cfg, support, to, subject, lines, link) {
  const end = ['Ekam Innolabs', support ? `Questions? Write to ${support}.` : ''].filter(Boolean);
  return { from: { name: 'Ekam', address: cfg.user }, to, subject, ...(support && support !== cfg.user ? { replyTo: support } : {}), headers: { 'Auto-Submitted': 'auto-generated' },
    text: [...lines.slice(0, 1), ...(link ? [link[1]] : []), ...lines.slice(1), end.join('\n')].join('\n\n') + '\n',
    html: `<!doctype html><html lang="en"><body style="margin:0;padding:24px;font:16px/1.5 Arial,sans-serif;color:#12343b;background:#fff"><div style="max-width:520px">${[`<p>${html(lines[0])}</p>`, ...(link ? [`<p><a href="${html(link[1])}" style="display:inline-block;padding:12px 20px;background:#0f4c5c;color:#fff;text-decoration:none;border-radius:8px">${html(link[0])}</a></p><p style="font-size:14px">If the button does not work, open this link:<br>${html(link[1])}</p>`] : []), ...lines.slice(1).map(l => `<p>${html(l)}</p>`)].join('')}<p style="font-size:14px;color:#4c666b">${end.map(html).join('<br>')}</p></div></body></html>` };
}

const stepMail = on => [`Two-step sign-in was turned ${on ? 'on' : 'off'}`, [`Two-step sign-in was just turned ${on ? 'on for your Ekam Exchange account. From now on, signing in needs a code from your authenticator app.' : 'off for your Ekam Exchange account. Signing in now needs only your email and password.'}`, 'If this was not you, reset your password on the sign-in page and write to us.']];
// For `ekam 2fa-off`, which runs outside the server. Returns whether the member was told.
async function tell(to, on) { const c = fromEnv(process.env); if (!c.user) return false; const t = transport(c); try { await t.sendMail(message(c, process.env.SUPPORT_EMAIL, to, ...stepMail(on))); return true; } catch { return false; } finally { t.close(); } }

function create({ db, q, cfg = {}, origin, support, Fail, now = Date.now, retry = RETRY }) {
  const on = !!(cfg.user && cfg.pass && origin), tx = on && (cfg.transport || transport(cfg)), queue = new Set(); let stopped = false;
  const count = () => q("SELECT COUNT(*) n FROM mails WHERE at>? AND state<>'failed'").get(now() - DAY).n;
  const recent = (who, ms) => q("SELECT COUNT(*) n FROM mails WHERE who=? AND at>? AND kind NOT IN('changed','twofa')").get(who, now() - ms).n;
  // One address gets at most 3 emails an hour and 6 a day, so nobody can use us to flood a mailbox. The last third of the daily allowance is kept for password emails, and the last tenth for safety notices.
  function refuse(to, kind) {
    const who = sha(mailbox(to)), notice = kind === 'changed' || kind === 'twofa'; // safety notices need the password first, so strangers cannot trigger them or use up their place
    if (!notice && (recent(who, HOUR) >= 3 || recent(who, DAY) >= 6)) return 'address';
    const cap = cfg.perDay || 90; return count() >= (kind === 'confirm' ? Math.ceil(cap * 2 / 3) : notice ? cap : Math.max(1, Math.floor(cap * .9))) ? 'day' : '';
  }
  async function attempt(job) {
    if (stopped) return;
    try { await tx.sendMail(job.msg); if (!stopped) q("UPDATE mails SET state='sent',note='' WHERE id=?").run(job.id); queue.delete(job); }
    catch (e) {
      if (stopped) return;
      const note = clean(e), wait = retry[job.tries++], final = e.responseCode >= 500 && e.code !== 'EAUTH' && !/rate limit|try again/i.test(e.response || '');
      if (final || !wait || now() + wait > job.until) { q("UPDATE mails SET state='failed',note=? WHERE id=?").run(note, job.id); queue.delete(job); console.error('Email not sent:', job.kind, note); return; }
      q("UPDATE mails SET state='waiting',note=? WHERE id=?").run(note, job.id); job.timer = setTimeout(() => attempt(job), wait); job.timer.unref();
    }
  }
  function send(to, kind, subject, lines, link) { // never throws and never waits, so a page is as fast with a known address as with an unknown one
    const no = refuse(to, kind); if (no) { if (no === 'day') console.error('Email not sent: daily limit reached.', kind); return no; }
    const id = Number(q("INSERT INTO mails(who,kind,at,state) VALUES(?,?,?,'waiting')").run(sha(mailbox(to)), kind, now()).lastInsertRowid);
    const job = { id, kind, tries: 0, until: now() + (LIFE[kind] || DAY), msg: message(cfg, support, to, subject, lines, link) }; queue.add(job); setImmediate(() => attempt(job)); return '';
  }
  const token = (id, kind) => { const t = crypto.randomBytes(32).toString('base64url'); q('INSERT INTO mail_tokens VALUES(?,?,?,?)').run(sha(t), id, kind, now() + LIFE[kind]); return t; };
  // The token sits after the #, so it never reaches a server log. The page asks for a press, because mail scanners open links by themselves.
  const link = (id, kind) => `${origin}/${kind}#${token(id, kind)}`;
  const isConfirmed = id => !!q('SELECT 1 n FROM confirmed WHERE user_id=?').get(id);
  const use = (t, kind) => { const r = q('SELECT * FROM mail_tokens WHERE token=? AND kind=? AND expires>?').get(sha(String(t || '')), kind, now()); if (!r) throw new Fail(400, kind === 'reset' ? 'This link has expired or was already used. Ask for a new one.' : 'This link has expired or was already used. Sign in and ask for a new one on the Account page.'); return r.user_id; };
  const mark = id => q('INSERT INTO confirmed VALUES(?,?) ON CONFLICT DO NOTHING').run(id, now());
  return {
    on, isConfirmed, use, mark,
    clear: (id, kind) => kind ? q('DELETE FROM mail_tokens WHERE user_id=? AND kind=?').run(id, kind) : q('DELETE FROM mail_tokens WHERE user_id=?').run(id),
    confirm(u) { if (!on) return 'off'; const no = refuse(u.email, 'confirm'); return no || send(u.email, 'confirm', 'Confirm your email address', ['You created a practice account on Ekam Exchange with this address. Please confirm that it is yours.', 'The link works for two days. If you did not create this account, you can ignore this email.'], ['Confirm email', link(u.id, 'confirm')]); },
    reset(u) { if (!on) return 'off'; const no = refuse(u.email, 'reset'); return no || send(u.email, 'reset', 'Reset your Ekam password', ['We received a request to reset the password of your Ekam Exchange account.', 'The link works for one hour and only once. If you did not ask for this, ignore this email and your password stays the same.'], ['Choose a new password', link(u.id, 'reset')]); },
    changed(u, here) { if (on) send(u.email, 'changed', 'Your Ekam password was changed', ['The password of your Ekam Exchange account was just changed, and all ' + (here ? 'other ' : '') + 'devices were signed out.', 'If this was not you, reset your password on the sign-in page and write to us.']); },
    twofa(u, turnedOn) { if (on) send(u.email, 'twofa', ...stepMail(turnedOn)); },
    sweep() { q('DELETE FROM mail_tokens WHERE expires<?').run(now()); q('DELETE FROM mails WHERE at<?').run(now() - 2 * DAY); },
    stop() { stopped = true; for (const j of queue) clearTimeout(j.timer); if (tx && tx.close) tx.close(); }
  };
}

// ---------- server commands ----------
async function run(db, cmd, arg) {
  if (cmd === 'mail-status') {
    const c = fromEnv(process.env); if (!c.user) return console.log('Account emails are off. Turn them on with: ekam mail-setup');
    console.log(`Sending as ${c.user} through ${c.host}. Limit: ${c.perDay} a day.`);
    const n = s => db.prepare('SELECT COUNT(*) n FROM mails WHERE at>? AND state=?').get(Date.now() - DAY, s).n; console.log(`Last 24 hours: ${n('sent')} sent, ${n('waiting')} waiting, ${n('failed')} failed.`);
    const l = db.prepare("SELECT note FROM mails WHERE note<>'' ORDER BY id DESC LIMIT 1").get(); if (l) console.log('Latest problem:', l.note); return;
  }
  // mail-check reads "address, base64 password, host, port" from stdin, so nothing secret is in the process list. mail-test uses the saved settings.
  let c = fromEnv(process.env);
  if (cmd === 'mail-check') { const [user, b64, host, port] = require('node:fs').readFileSync(0, 'utf8').trim().split('\n'); c = fromEnv({ MAIL_USER: user, MAIL_PASS_B64: b64, MAIL_HOST: host, MAIL_PORT: port }); }
  if (!c.user) { console.error('Account emails are off. Run: ekam mail-setup'); process.exit(1); }
  const t = transport(c);
  try {
    if (cmd === 'mail-check') { await t.verify(); console.log('Signed in to the mail server.'); }
    else { await t.sendMail(message(c, process.env.SUPPORT_EMAIL, arg, 'Test email from Ekam Exchange', ['This is a test of the emails that Ekam Exchange sends to its members.', 'If it arrived in your inbox, sending works. In Gmail, open the three dots and choose Show original: SPF, DKIM and DMARC should all say PASS.'], ['Open Ekam Exchange', 'https://' + process.env.DOMAIN + '/'])); console.log('Sent. Check the inbox, then the spam folder.'); }
  } catch (e) { console.error(e.code === 'EAUTH' ? 'The mail server refused the address or password.' : 'The mail server did not accept it: ' + clean(e)); process.exit(1); } finally { t.close(); }
}
module.exports = { create, schema, fromEnv, transport, run, tell, mailbox };
