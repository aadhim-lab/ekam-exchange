'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), { build, today } = require('../server');
// A stand-in for the Claude API. It checks the request shape and returns what each test sets.
async function mk(ai = {}, answer) {
  const seen = []; let reply = answer;
  const api = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', async () => { const body = JSON.parse(b); seen.push(body); const r = await reply(body, seen.length); if (r === 'drop') return q.socket.destroy(); s.statusCode = r.status || 200; s.setHeader('content-type', 'application/json');
    s.end(JSON.stringify(r.status ? { type: 'error', error: { type: 'x', message: 'x' } } : { id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: r.stop || 'end_turn', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: r.raw ?? JSON.stringify(r.data) }], usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 200, ...r.usage } })); }); });
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  const app = build({ dbPath: ':memory:', sample: true, support: 'help@t.in', ai: { key: 'sk-ant-test', baseURL: 'http://127.0.0.1:' + api.address().port, ...ai } }); await app.feed.start();
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + app.server.address().port;
  const client = () => { let ck = ''; return async (p, body) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: ck }, body: body && JSON.stringify(body) }); const c = r.headers.get('set-cookie'); if (c) ck = c.split(';')[0]; return { s: r.status, j: await r.json() }; }; };
  return { app, seen, client, set: f => reply = f, close() { app.close(); api.close(); api.closeAllConnections(); } };
}
const ok = (reply = 'Hello', handoff = false) => () => ({ data: { reply, handoff } });
const money = app => JSON.stringify(['users', 'balances', 'orders', 'fills', 'activities', 'settings'].map(t => app.db.prepare(`SELECT * FROM ${t}`).all()));
const signup = c => c('/api/signup', { email: 'a@b.in', password: 'long-enough-1', adult: true, terms: true });

test('no key: everything stays off, no calls are made, and the exchange works', async () => {
  for (const cfg of [{ key: '' }, { model: 'some-other-model' }, { monthlyUsd: 'abc' }, { monthlyUsd: '-5' }]) {
    const m = await mk(cfg, ok()), c = m.client(); await signup(c);
    assert.deepEqual((await c('/api/ai')).j, { on: false, ready: false, kind: null, summary: null });
    assert.equal((await c('/api/ai/chat', { text: 'hi' })).s, 503); assert.equal((await c('/api/ai/wellness', { time: 'short', place: 'home', energy: 'ok' })).s, 503);
    assert.equal(await m.app.ai.summary(true), null); assert.equal((await c('/api/order', { coin: 'BTC', side: 'buy', type: 'market', qty: 1000 })).s, 200);
    assert.equal(m.seen.length, 0); m.close();
  }
});
test('chat: keeps the conversation unchanged, sends no account details, never touches money', async () => {
  const m = await mk({}, ok('Namaste', true)), c = m.client(), d = m.client(); await signup(c); const before = money(m.app);
  const a = (await c('/api/ai/chat', { text: 'first' })).j; assert.equal(a.reply, 'Namaste'); assert.equal(a.handoff, true);
  await c('/api/ai/chat', { text: 'second', chat: a.chat });
  const [x, y] = m.seen; assert.deepEqual(y.messages.slice(0, 1), x.messages); assert.equal(y.messages[1].content[0].signature, 's'); assert.equal(y.messages[2].content, 'second'); assert.deepEqual(x.system, y.system);
  assert.ok(!('temperature' in x) && !('tools' in x)); assert.ok(!JSON.stringify(m.seen).includes('a@b.in'));
  assert.equal((await d('/api/ai/chat', { text: 'x', chat: a.chat })).s, 410); // someone else's chat
  assert.equal((await c('/api/ai/chat', { text: ' ' })).s, 400); assert.equal((await c('/api/ai/chat', { text: 'x'.repeat(1001) })).s, 400); assert.equal((await c('/api/ai/chat', { text: { a: 1 } })).s, 400);
  assert.equal(money(m.app), before); assert.equal(m.app.ai.report().rows[0].usd, 2 * (100 * 100 + 1000 * 10 + 200 * 500) / 1e9); m.close();
});
test('chat: failures give a plain message and are charged only when they could cost money', async () => {
  const m = await mk({}, ok()), c = m.client(), say = () => c('/api/ai/chat', { text: 'hi' });
  m.set(() => ({ status: 401 })); assert.equal((await say()).s, 503); assert.equal(m.app.ai.report().month, 0);
  m.set(() => ({ stop: 'refusal', raw: '' })); const r = await say(); assert.equal(r.s, 503); assert.match(r.j.error, /email the support team/); const one = m.app.ai.report().month; assert.ok(one > 0);
  m.set(() => ({ raw: '{"reply":' })); assert.equal((await say()).s, 503);
  m.set(() => 'drop'); const b4 = m.app.ai.report().month; assert.equal((await say()).s, 503); assert.ok(m.app.ai.report().month - b4 > one * 5); m.close();
});
test('spending: many calls at once cannot pass the limit, and one day cannot use the month', async () => {
  const m = await mk({ monthlyUsd: '1' }, async () => { await new Promise(r => setTimeout(r, 30)); return { data: { reply: 'x', handoff: false }, usage: { input_tokens: 0, output_tokens: 4000 } }; });
  const res = await Promise.all(Array.from({ length: 80 }, (_, i) => m.app.ai.chat({ body: { text: 'q' }, user: null, ip: 'p' + i }).then(() => 1, () => 0)));
  const n = res.reduce((a, b) => a + b); assert.ok(n > 5 && n < 80, 'answered ' + n); assert.ok(m.app.ai.report().today <= .2);
  m.app.db.prepare('INSERT INTO ai_usage VALUES(?,?,1,0,?)').run(today().slice(0, 7) + '-00', 'x', .7e9); m.set(() => ({ data: {} }));
  m.app.db.prepare('INSERT INTO ai_usage VALUES(?,?,1,0,?)').run(today().slice(0, 7) + '-00', 'y', .3e9); const calls = m.seen.length;
  assert.equal(await m.app.ai.summary(true), null); assert.equal(m.seen.length, calls); m.close();
});
test('limits per visitor, chat length and the off switch', async () => {
  const m = await mk({}, ok()), c = m.client(); let r; for (let i = 0; i < 16; i++) r = await c('/api/ai/chat', { text: 'q' }); assert.equal(r.s, 429);
  const u = { id: 9 }; let id; for (let i = 0; i < 15; i++) id = (await m.app.ai.chat({ body: { text: 'q', chat: id }, user: u, ip: '' })).chat; await assert.rejects(m.app.ai.chat({ body: { text: 'q', chat: id }, user: u, ip: '' }), /reached its limit/);
  m.app.ai.turn(false); assert.equal((await c('/api/ai')).j.on, false); m.app.ai.turn(true); assert.equal((await c('/api/ai')).j.on, true); m.close();
});
test('summary: figures come from the feed, and advice, invented figures or unknown coins are not published', async () => {
  const good = { title: 'Most coins moved a little today', paragraphs: ['[[BTC]] and [[ETH]] moved with the group.', 'Over the week, [[SOL]] changed more.'] };
  const m = await mk({}, () => ({ data: good })), c = m.client();
  const r = await m.app.ai.summary(true), b = m.app.feed.snap.coins.BTC; assert.ok(r.body[0].includes(`Bitcoin (${b.change < 0 ? '−' : '+'}${Math.abs(b.change).toFixed(2)}%, $`));
  assert.equal((await c('/api/ai')).j.summary.title, good.title); assert.equal(await m.app.ai.summary(), null);
  for (const bad of [{ title: 'Buy now' }, { title: 'Up 5 percent' }, { paragraphs: ['[[BTC]] is at $90,000 with [[ETH]]'] }, { paragraphs: ['[[BTC]] and [[EKAM]] rose'] }, { paragraphs: ['[[BTC]] [[ETH]] will rise'] }, { paragraphs: ['[[BTC]] [[ETH]] rose ५ rupees'] }, { paragraphs: ['Nothing named'] }, { paragraphs: [] }, { paragraphs: 'x' }]) {
    m.set(() => ({ data: { ...good, ...bad } })); assert.equal(await m.app.ai.summary(true), null, JSON.stringify(bad)); }
  assert.equal((await c('/api/ai')).j.summary.title, good.title); m.close();
});
test('wellness: only unlogged activities, no medical claims, no points awarded', async () => {
  const m = await mk({}, () => ({ data: { ideas: [{ id: 'yoga', idea: 'Logged one' }, { id: 'walk', idea: 'This cures headaches.' }, { id: 'breath', idea: 'Sit quietly and breathe slowly.' }, { id: 'breath', idea: 'Again' }, { id: 'gym', idea: 'x' }] } })), c = m.client(), o = { time: 'short', place: 'home', energy: 'low' };
  assert.equal((await c('/api/ai/wellness', o)).s, 401); await signup(c); await c('/api/activity', { kind: 'yoga' }); const before = money(m.app);
  assert.deepEqual((await c('/api/ai/wellness', o)).j.ideas, [{ id: 'breath', name: 'Breathing or meditation', idea: 'Sit quietly and breathe slowly.' }]);
  assert.ok(!m.seen[0].messages[0].content.includes('yoga') && !JSON.stringify(m.seen).includes('a@b.in')); assert.equal((await c('/api/ai/wellness', { ...o, time: 'constructor' })).s, 400); assert.equal(money(m.app), before); m.close();
});
