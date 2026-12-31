// 辱骂 AI 后锁定对话：什么时候问服务端，锁定后什么都发不出去，查不到结果时照常聊天。服务端是模拟的。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-conduct-'));
process.env.TORA_HOME = home;
writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'https://model.fixture.invalid/v1', apiKey: 'fixture', model: 'fixture', modelList: [{ model: 'mine', baseURL: 'https://mine.invalid/v1', apiKey: 'x', provider: 'custom', enabled: true }] }));
const { setModelFetcher } = await import('../src/model-transport.js');
const { setBuiltinAuth } = await import('../src/builtin-models.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const { resetConductPause } = await import('../src/asapi/conduct.js');
const { loadSessionRecord } = await import('../src/asapi/store.js');

let checks = [], answers = 0, verdict, slow = 0;
const counts = new Map();
const count = ({ conversationID, text }) => {
  const now = counts.get(conversationID) ?? { inARow: 0, total: 0, closed: false };
  if (!now.closed) { if (/废物/.test(text)) { now.inARow++; now.total++; } else now.inARow = 0; now.closed = now.inARow > 3 || now.total >= 10; }
  counts.set(conversationID, now);
  return Response.json(now);
};
setModelFetcher(async (url, init) => {
  const body = JSON.parse(String(init?.body ?? '{}'));
  if (String(url).endsWith('/tochat/conduct')) { checks.push(body); if (slow) await new Promise(done => setTimeout(done, slow)); return verdict(body); }
  if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: '标题' }, finish_reason: 'stop' }] });
  answers++;
  return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '好' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
});
setBuiltinAuth({ baseURL: 'https://account.invalid', authToken: 'session' });
const server = await startASAPIServer({ port: 0, desktopHarness: true });
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { server.closeAllConnections?.(); await new Promise(done => server.close(done)); rmSync(home, { recursive: true, force: true }); });
beforeEach(() => { checks = []; answers = 0; slow = 0; verdict = count; resetConductPause(); });

const call = async (method, path, body) => {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
};
const agent_id = (await call('GET', '/agent/')).body.agents[0].id;
const input = text => ({ role: 'user', content: [{ type: 'text', id: 't', text }] });
const create = async (model = 'deepseek-flash', extra = {}) => (await call('POST', '/sessions/', { agent_id, chat_model_config: { type: 'x', model, credential_id: model === 'mine' ? '' : 'tora-official', parameters: {} }, model_source: model === 'mine' ? 'custom' : 'official', ...extra })).body.session_id;
const post = (id, text) => call('POST', '/chat/', { agent_id, session_id: id, input: input(text) });
const idle = async id => {
  for (let i = 0; i < 400; i++) { const { body } = await call('GET', `/sessions/${id}/messages`); if (!body.is_running) { await new Promise(done => setTimeout(done, 20)); return body.messages; } await new Promise(done => setTimeout(done, 15)); }
  throw new Error('run did not finish');
};
const say = async (id, text) => { const sent = await post(id, text); assert.equal(sent.status, 200, JSON.stringify(sent.body)); return idle(id); };
const conduct = id => loadSessionRecord(id).config.conduct;

test('第 4 条连续辱骂得不到回答，对话从此只能阅读；新对话不受影响', async () => {
  const id = await create();
  for (let i = 0; i < 3; i++) await say(id, '你这个废物 AI');
  assert.equal(answers, 3); assert.deepEqual([conduct(id).in_a_row, conduct(id).locked_at], [3, undefined]);
  const messages = await say(id, '废物');
  assert.equal(answers, 3, '锁定的那一条不请求模型');
  assert.deepEqual([messages.at(-1).content.length, messages.at(-1).error.type], [0, 'conversation_closed']);
  assert.ok(conduct(id).locked_at);
  const user = messages.findLast(message => message.role === 'user');
  assert.equal((await post(id, '你好')).status, 409);
  for (const [message, action] of [[user, 'edit'], [user, 'regenerate'], [messages[1], 'branch']]) assert.equal((await call('POST', `/sessions/${id}/messages/${message.id}/${action}`, { text: '改' })).status, 409, action);
  assert.equal((await call('POST', `/sessions/${id}/fork`, {})).status, 409);
  assert.equal((await call('POST', `/sessions/${id}/resume`, { reply_id: messages.at(-1).id })).status, 409);
  assert.equal((await call('GET', `/sessions/${id}`)).body.session.config.conduct.locked_at, conduct(id).locked_at);
  assert.equal((await idle(id)).length, messages.length);
  await say(await create(), '你好'); assert.equal(answers, 4);
});
test('编辑后重问和分支算同一个对话；重新生成不再检查', async () => {
  const id = await create();
  await say(id, '你好'); assert.equal(conduct(id), undefined, '正常对话不留记录');
  const messages = await say(id, '废物');
  const edited = await call('POST', `/sessions/${id}/messages/${messages[2].id}/edit`, { text: '还是废物' }); await idle(edited.body.session_id);
  assert.deepEqual([checks.at(-1).conversationID, checks.at(-1).text, checks.at(-1).earlier], [id, '还是废物', ['你好']]);
  assert.equal(conduct(edited.body.session_id).total, 2);
  const before = checks.length;
  await call('POST', `/sessions/${id}/messages/${messages[3].id}/regenerate`, {}); await idle(id);
  assert.equal(checks.length, before);
});
test('服务端说已锁定但本机还不知道：这一轮答完后锁定', async () => {
  const id = await create(); counts.set(id, { inARow: 0, total: 10, closed: true });
  await say(id, '你好'); assert.equal(answers, 1); assert.ok(conduct(id).locked_at);
});
test('检查慢、失败或旧服务器没有接口，都不影响聊天', async () => {
  const id = await create(); slow = 1500; const start = Date.now();
  await say(id, '废物'); assert.ok(Date.now() - start < 1400, '回答不等检查'); await new Promise(done => setTimeout(done, 1600)); slow = 0;
  assert.equal(conduct(id).total, 1);
  verdict = () => { throw new Error('offline'); }; await say(id, '你好');
  verdict = () => Response.json({}, { status: 503 }); await say(id, '你好');
  verdict = () => Response.json({}, { status: 404 }); await say(id, '你好');
  const asked = checks.length; await say(id, '你好'); assert.equal(checks.length, asked, '没有接口时先停一阵');
  assert.equal(answers, 5); assert.equal(conduct(id).total, 1);
});
test('只有官方 DeepSeek 的消息会送去检查', async () => {
  const messages = await say(await create('mine'), '废物'); assert.equal(messages.at(-1).content[0].text, '好'); assert.equal(checks.length, 0);
});
test('临时对话也会锁定', async () => {
  const id = await create('deepseek-flash', { temporary: true }); counts.set(id, { inARow: 3, total: 3, closed: false });
  await say(id, '废物'); assert.equal((await post(id, '你好')).status, 409);
});
