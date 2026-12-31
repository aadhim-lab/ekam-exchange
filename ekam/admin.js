'use strict';
// Run on the server: docker compose exec app node admin.js <command>
const path = require('node:path'), crypto = require('node:crypto'), { open } = require('./db');
const db = open(path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'ekam.db')), [cmd, arg] = process.argv.slice(2);
const set = v => db.prepare("INSERT INTO settings VALUES('paused',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(v);
const n = s => db.prepare(s).get().n;
if (cmd === 'stats') console.table({ members: n('SELECT COUNT(*) n FROM users'), waitlist: n('SELECT COUNT(*) n FROM waitlist'), orders: n('SELECT COUNT(*) n FROM orders'), fills: n('SELECT COUNT(*) n FROM fills'), activities: n('SELECT COUNT(*) n FROM activities') });
else if (cmd === 'emails') { console.log('email,confirmed'); for (const r of db.prepare('SELECT email,MAX(ok) ok FROM (SELECT email,0 ok FROM waitlist UNION ALL SELECT email,EXISTS(SELECT 1 FROM confirmed c WHERE c.user_id=users.id) FROM users WHERE notify=1) GROUP BY email').all()) console.log((/^[=+\-@]/.test(r.email) ? "'" : '') + r.email + (r.ok ? ',yes' : ',no')); }
else if (cmd === 'pause') { set('1'); console.log('Practice trading paused.'); }
else if (cmd === 'resume') { set('0'); console.log('Practice trading resumed.'); }
else if (cmd === 'reset-password' && arg) {
  const p = crypto.randomBytes(12).toString('base64url'), s = crypto.randomBytes(16), u = db.prepare('SELECT id FROM users WHERE email=?').get(arg.toLowerCase());
  if (!u) { console.error('No member with that email.'); process.exit(1); }
  db.prepare('UPDATE users SET pass=? WHERE id=?').run(s.toString('hex') + ':' + crypto.scryptSync(p, s, 64).toString('hex'), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); db.prepare('DELETE FROM mail_tokens WHERE user_id=?').run(u.id); console.log('Temporary password:', p); if (db.prepare('SELECT 1 n FROM twofa WHERE user_id=? AND on_at>0').get(u.id)) console.log('This member also needs a code from their authenticator app.');
} else if (cmd === '2fa-off' && arg) { // the member lost both the phone and the backup codes; the password still protects the account
  const u = db.prepare('SELECT id,email FROM users WHERE email=?').get(arg.toLowerCase()); if (!u) { console.error('No member with that email.'); process.exit(1); }
  if (!require('./twofa').remove(db, u.id)) console.log('Two-step sign-in is not on for that member. Nothing changed.');
  else { db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); console.log(`Two-step sign-in is off for ${u.email}. They sign in with their password and can set it up again.`); require('./mail').tell(u.email, false).then(ok => console.log(ok ? 'They were told by email.' : 'No email was sent, so please tell them yourself.')); }
} else if (cmd === 'backup') { const f = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), `backup-${new Date().toISOString().slice(0, 10)}.db`); require('node:fs').rmSync(f, { force: true }); db.prepare('VACUUM INTO ?').run(f); console.log('Saved', f); }
else if (cmd === 'owner' && arg) { // this member may review submitted coins on the website
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(arg.toLowerCase()); if (!u) { console.error('No member with that email. Create the account on the website first.'); process.exit(1); }
  db.prepare("INSERT INTO settings VALUES('owner',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(String(u.id)); console.log(arg.toLowerCase(), 'can now review coins at /review');
} else if (cmd === 'hide-name' && arg) console.log(db.prepare('UPDATE profiles SET show=0 WHERE nick=?').run(arg).changes ? 'Removed from the leaderboard.' : 'No member uses that name.');
else if (/^mail-(status|check|test)$/.test(cmd)) require('./mail').run(db, cmd, arg);
else if (/^ai-(status|on|off|test)$/.test(cmd)) require('./ai-admin').run(db, cmd);
else console.log('Commands: stats, emails, pause, resume, reset-password <email>, 2fa-off <email>, owner <email>, hide-name <name>, backup, ai-status, ai-on, ai-off, ai-test, mail-status, mail-test <email>');
