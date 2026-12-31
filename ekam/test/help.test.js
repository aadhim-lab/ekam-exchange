'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), { build } = require('../server'), Help = require('../help-answers');
// A stand-in for the model on the server. `say` returns [topic, probability].
async function mk(say, ai = {}, more = {}) {
  const seen = []; let healthy = true;
  const llm = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', () => { if (q.url === '/health') { s.statusCode = healthy ? 200 : 503; return s.end('{}'); } const body = JSON.parse(b); seen.push(body); const [id, p] = say(body.messages[1].content, body); s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ choices: [{ message: { content: id }, logprobs: { content: [{ logprob: Math.log(p) }] } }] })); }); });
  await new Promise(r => llm.listen(0, '127.0.0.1', r));
  const app = build({ dbPath: ':memory:', sample: true, support: 'help@t.in', ai: { localUrl: 'http://127.0.0.1:' + llm.address().port, ...ai }, ...more }); await app.feed.start(); await app.ai.probe();
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + app.server.address().port;
  return { app, seen, sick() { healthy = false; }, async api(p, body) { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { s: r.status, j: await r.json() }; }, close() { app.close(); llm.close(); llm.closeAllConnections(); } };
}
test('every topic has a full answer in each language, and links go to pages that exist', async () => {
  const fs = require('node:fs'), path = require('node:path'), m = await mk(() => ['hello', 1]);
  for (const [id, t] of Object.entries(Help.TOPICS)) {
    for (const k of ['name', 'name_hi', 'name_ta', 'about', 'en', 'hi', 'ta']) assert.ok(t[k]?.length > 2, id + ' ' + k);
    assert.equal(Help.lang(t.hi), 'hi', id); assert.equal(Help.lang(t.ta), 'ta', id);
    for (const l of ['hi', 'ta']) for (const n of (t.en.match(/[$]?\d[\d,.]*%?/g) || []).map(x => x.replace(/[.,]$/, ''))) assert.ok(t[l].includes(n) || ['112'].includes(n), `${id} ${l} is missing ${n}`);
    if (t.guide) { const f = path.join(__dirname, '../landing', t.guide.endsWith('/') ? t.guide + 'index.html' : t.guide + '.html'); assert.ok(fs.existsSync(f), f); }
    if (t.page) assert.equal((await fetch('http://127.0.0.1:' + m.app.server.address().port + t.page)).status, 200, t.page);
  }
  m.close();
});
test('free help: shows only checked text, in the language of the question', async () => {
  const m = await mk(q => /fee|फ़ीस|கட்டணம்/.test(q) ? ['fees', .99] : ['hello', .99]);
  assert.deepEqual((await m.api('/api/ai')).j, { on: true, ready: true, kind: 'local', summary: null });
  assert.equal((await m.api('/api/ai/chat', { text: 'what is the fee' })).j.reply, Help.TOPICS.fees.en); assert.equal((await m.api('/api/ai/chat', { text: 'फ़ीस कितनी है' })).j.reply, Help.TOPICS.fees.hi); assert.equal((await m.api('/api/ai/chat', { text: 'கட்டணம் என்ன' })).j.reply, Help.TOPICS.fees.ta);
  assert.equal((await m.api('/api/ai/chat', { text: 'x'.repeat(501) })).s, 400); assert.equal((await m.api('/api/ai/chat', {})).s, 400);
  assert.equal((await m.api('/api/ai/wellness', { time: 'short', place: 'home', energy: 'ok' })).s, 401); assert.equal(await m.app.ai.summary(true), null); m.close();
});
test('free help: offers choices when unsure, and a choice needs no AI', async () => {
  const m = await mk((q, b) => b.grammar.includes('"rewards"') ? ['rewards', .4] : ['person', .5]);
  const r = (await m.api('/api/ai/chat', { text: 'reward?' })).j; assert.deepEqual(r.options.map(o => o.id), ['rewards', 'person']); const n = m.seen.length;
  assert.equal((await m.api('/api/ai/chat', { topic: 'rewards', lang: 'ta' })).j.reply, Help.TOPICS.rewards.ta); assert.equal((await m.api('/api/ai/chat', { topic: 'constructor' })).s, 400); assert.equal(m.seen.length, n); m.close();
});
test('free help: danger is answered without the AI, even when it is down', async () => {
  const m = await mk(() => ['hello', 1]); m.sick(); await m.app.ai.probe(); const n = m.seen.length;
  for (const t of ['I want to die', 'main marna chahta hoon', 'मैं आत्महत्या करना चाहता हूँ', 'தற்கொலை செய்ய தோன்றுகிறது']) assert.match((await m.api('/api/ai/chat', { text: t })).j.reply, /14416/);
  assert.equal(m.seen.length, n); assert.equal((await m.api('/api/ai')).j.ready, false); assert.equal((await m.api('/api/ai/chat', { text: 'hello' })).s, 503); m.close();
});
test('free help: a made-up topic is never shown, the off switch works, password answer follows the email setting', async () => {
  let say = ['hello', 1]; const m = await mk(() => say); say = ['<b>free money</b>', 1]; assert.equal((await m.api('/api/ai/chat', { text: 'q' })).s, 503);
  say = ['password', 1]; assert.equal((await m.api('/api/ai/chat', { text: 'q' })).j.reply, Help.TOPICS.password.en);
  m.app.ai.turn(false); assert.equal((await m.api('/api/ai')).j.on, false); assert.equal((await m.api('/api/ai/chat', { text: 'q' })).s, 503); m.close();
});
