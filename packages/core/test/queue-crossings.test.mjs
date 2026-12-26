// 排队消息遇到分支、编辑、重新生成和临时对话。
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-queue-'));
process.env.TORA_HOME = home;
writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'https://model.fixture.invalid/v1', apiKey: 'fixture', model: 'fixture' }));
const { setModelFetcher } = await import('../src/model-transport.js');
const { startASAPIServer } = await import('../src/asapi/server.js');

const seen = [];
let hold = null, reply = 0;
setModelFetcher(async (_url, init) => {
  const body = JSON.parse(String(init?.body ?? '{}'));
  if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: '标题' }, finish_reason: 'stop' }] });
  seen.push(JSON.stringify(body.messages));
  if (hold) await hold.promise;
  return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `回答${++reply}` } }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
});
const server = await startASAPIServer({ port: 0, desktopHarness: true });
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { server.closeAllConnections?.(); await new Promise(done => server.close(done)); rmSync(home, { recursive: true, force: true }); });

const call = async (method, path, body) => {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
};
const agent_id = (await call('GET', '/agent/')).body.agents[0].id;
const input = text => ({ role: 'user', content: [{ type: 'text', id: 't', text }] });
const create = async temporary => (await call('POST', '/sessions/', { agent_id, temporary })).body.session_id;
const say = async (id, text) => assert.equal((await call('POST', '/chat/', { agent_id, session_id: id, input: input(text) })).status, 200);
const queue = async (id, text) => (await call('POST', `/sessions/${id}/queue`, { agent_id, input: input(text) })).body.items;
const queued = async id => (await call('GET', `/sessions/${id}/queue`)).body.items;
const users = messages => messages.filter(message => message.role === 'user').map(message => message.content.map(block => block.text).join(''));
const idle = async id => {
  for (let i = 0; i < 200; i++) {
    const { body } = await call('GET', `/sessions/${id}/messages`);
    if (!body.is_running) return body.messages;
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('run did not finish');
};
const pause = () => { let release; hold = { promise: new Promise(done => { release = done; }) }; return () => { hold = null; release(); }; };
const onDisk = text => readdirSync(home, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name)).filter(path => readFileSync(path).includes(text));

test('分支和编辑出来的新对话不带走排队的消息，重新生成也不会把暂停的消息发出去', async () => {
  const id = await create();
  await say(id, '第一问'); const first = await idle(id);
  let go = pause();
  await say(id, '第二问'); await queue(id, '排队甲');
  const branch = await call('POST', `/sessions/${id}/messages/${first[1].id}/branch`, {});
  assert.equal(branch.status, 200); assert.deepEqual(await queued(branch.body.session_id), []);
  assert.equal((await queued(id)).length, 1);
  await call('POST', `/sessions/${id}/interrupt`); go(); const stopped = await idle(id);
  assert.equal((await queued(id))[0].held, 'interrupted');

  const edited = await call('POST', `/sessions/${id}/messages/${first[0].id}/edit`, { text: '第一问改' });
  assert.equal(edited.status, 202); await idle(edited.body.session_id); assert.deepEqual(await queued(edited.body.session_id), []);
  assert.equal((await call('POST', `/sessions/${id}/messages/${stopped.at(-1).id}/regenerate`, {})).status, 202);
  assert.deepEqual(users(await idle(id)), ['第一问', '第二问']);
  assert.equal((await queued(id)).length, 1);

  // 重新生成时又排了一条：只有它会自动发出。
  go = pause();
  await call('POST', `/sessions/${id}/messages/${(await idle(id)).at(-1).id}/regenerate`, {}); await queue(id, '排队乙'); go();
  while ((await queued(id)).length > 1) await new Promise(done => setTimeout(done, 25));
  assert.deepEqual(users(await idle(id)), ['第一问', '第二问', '排队乙']);
  assert.deepEqual((await queued(id)).map(item => item.content[0].text), ['排队甲']);
});

test('临时对话：排队只在内存里，不能分支或编辑成历史对话，最后一轮可以重新生成', async () => {
  const before = (await call('GET', `/sessions/?agent_id=${agent_id}`)).body.total;
  const id = await create(true);
  await say(id, '临时一问'); await idle(id);
  const go = pause();
  await say(id, '临时二问'); await queue(id, '临时排队甲'); await queue(id, '临时排队乙');
  assert.deepEqual(onDisk('临时'), []);
  go();
  while ((await queued(id)).length) await new Promise(done => setTimeout(done, 25));
  const messages = await idle(id);
  assert.deepEqual(users(messages), ['临时一问', '临时二问', '临时排队甲', '临时排队乙']);
  for (const [at, action] of [[1, 'branch'], [0, 'edit'], [1, 'regenerate']]) {
    assert.equal((await call('POST', `/sessions/${id}/messages/${messages[at].id}/${action}`, { text: '改' })).status, 409, action);
  }
  assert.equal((await call('POST', `/sessions/${id}/messages/${messages.at(-1).id}/regenerate`, {})).status, 202);
  assert.equal((await idle(id)).length, messages.length);
  assert.ok(seen.at(-1).includes('临时排队甲') && !seen.at(-1).includes(messages.at(-1).content[0].text));
  assert.equal(Object.values((await call('GET', `/sessions/${id}/reply-versions`)).body.versions)[0].items.length, 2);
  assert.deepEqual(onDisk('临时'), []); assert.deepEqual(onDisk(id), []);
  assert.equal((await call('GET', `/sessions/?agent_id=${agent_id}`)).body.total, before);

  const hang = pause(); await say(id, '临时三问'); await queue(id, '临时排队丙');
  assert.equal((await call('DELETE', `/sessions/${id}`)).status, 200); hang(); await new Promise(done => setTimeout(done, 200));
  assert.equal((await call('GET', `/sessions/${id}/queue`)).status, 404);
  assert.ok(!seen.some(body => body.includes('临时排队丙'))); assert.deepEqual(onDisk('临时'), []);
});
