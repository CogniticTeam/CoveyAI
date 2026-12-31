// 临时对话：回答过程中和结束后都不在磁盘上留下内容，不进列表和搜索，不读写记忆，不用后台生成，关闭后读不到。
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-temporary-'));
process.env.TORA_HOME = home;
const ASK = 'marker-question-7f3a', ANSWER = 'marker-answer-91bc', MEMORY = 'marker-memory-55de';
const requests = [];
const model = createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; }).on('end', () => {
    requests.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: ANSWER } }] })}\n\n`);
    setTimeout(() => {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    }, 2200); // 足够触发一次进度保存
  });
});
await new Promise(done => model.listen(0, '127.0.0.1', done));
writeFileSync(join(home, 'config.json'), JSON.stringify({ baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'test', model: 'test-model' }));

const { startASAPIServer, closeTemporarySessions } = await import('../src/asapi/server.js');
const { saveMemory, saveMemoryConfig } = await import('../src/asapi/memory.js');
const { resolveRunCfg } = await import('../src/asapi/bridge.js');
const { describeSession } = await import('../src/asapi/run-content.js');
saveMemory({ content: MEMORY, kind: 'preference', scope: 'global' }, { desktop: true });
saveMemoryConfig({ inject_enabled: true, auto_save_enabled: true });
const server = await startASAPIServer({ port: 0, desktopMemory: true, desktopHarness: true });
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (path, method = 'GET', body) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() };
};
const onDisk = text => readdirSync(home, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name)).filter(path => readFileSync(path).includes(text));
const until = async check => { for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 60)); } throw new Error('等待超时'); };
const agent = (await call('/agent/')).body.agents[0];
const start = async temporary => {
  const { session_id } = (await call('/sessions/', 'POST', { agent_id: agent.id, model_source: 'custom', temporary })).body;
  await call('/chat/', 'POST', { agent_id: agent.id, session_id, input: { role: 'user', content: [{ type: 'text', text: ASK }] } });
  return session_id;
};
const idle = async id => !(await call(`/sessions/${id}`)).body.is_running;

test.after(() => { closeTemporarySessions(); server.close(); model.close(); server.closeAllConnections(); model.closeAllConnections(); rmSync(home, { recursive: true, force: true }); });

test('临时对话只在内存里，关闭后不存在', async () => {
  const id = await start(true);
  assert.match(id, /^temp-/);
  await new Promise(done => setTimeout(done, 1700));
  assert.deepEqual(onDisk(ASK), []);
  await until(() => idle(id));
  const { messages } = (await call(`/sessions/${id}/messages`)).body;
  assert.equal(messages.length, 2);
  assert.ok(JSON.stringify(messages).includes(ANSWER));
  assert.deepEqual([...onDisk(ASK), ...onDisk(ANSWER), ...onDisk(id)], []);
  assert.equal((await call(`/sessions/?agent_id=${agent.id}`)).body.total, 0);
  assert.equal((await call(`/sessions/search?q=${ANSWER}`)).body.total, 0);
  assert.equal((await call(`/sessions/${id}/fork`, 'POST', {})).status, 409);
  // 只有回答本身这一次请求：没有起标题，也没有提炼记忆。
  assert.equal(requests.length, 1);
  assert.ok(!requests[0].body.includes(MEMORY));
  assert.ok(!requests[0].body.includes('MemorySave'));
  assert.deepEqual(describeSession(id), { temporary: true });
  assert.equal((await call(`/sessions/${id}`, 'DELETE')).status, 200);
  assert.equal((await call(`/sessions/${id}/messages`)).status, 404);
});

test('回答途中关闭：停下来，之后不会重新出现', async () => {
  const id = await start(true);
  await new Promise(done => setTimeout(done, 400));
  assert.equal((await call(`/sessions/${id}`, 'DELETE')).status, 200);
  await new Promise(done => setTimeout(done, 600));
  assert.equal((await call(`/sessions/${id}`)).status, 404);
  assert.deepEqual([...onDisk(ASK), ...onDisk(id)], []);
});

test('官方模型不用后台生成；普通对话照旧保存并使用记忆', async () => {
  assert.equal(resolveRunCfg({ config: { model_source: 'custom', temporary: true, chat_model_config: {} } }).backgroundReplies, false);
  assert.equal(resolveRunCfg({ config: { model_source: 'custom', chat_model_config: {} } }).backgroundReplies, undefined);
  requests.length = 0;
  const id = await start(false);
  await until(() => idle(id));
  assert.ok(onDisk(ASK).length > 0);
  assert.ok(requests.some(request => request.body.includes(MEMORY)));
});
