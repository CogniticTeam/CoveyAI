// 分支、编辑后重问、重新生成：原内容必须能找回，模型上下文必须与界面一致。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'covey-branch-'));
process.env.TORA_HOME = home;
writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'https://model.fixture.invalid/v1', apiKey: 'fixture', model: 'fixture' }));
const { setModelFetcher } = await import('../src/model-transport.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const store = await import('../src/asapi/store.js');

const seen = [];
let reply = 0;
let hold = null;
setModelFetcher(async (_url, init) => {
  const body = JSON.parse(String(init?.body ?? '{}'));
  seen.push(body.messages);
  if (hold) await hold;
  const text = `回答${++reply}`;
  if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
  return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
});
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { server.closeAllConnections?.(); await new Promise(done => server.close(done)); rmSync(home, { recursive: true, force: true }); });

const call = async (method, path, body) => {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
};
const agentId = (await call('GET', '/agent/')).body.agents[0].id;
const settled = async id => {
  for (let i = 0; i < 200; i++) {
    const { body } = await call('GET', `/sessions/${id}/messages`);
    if (!body.is_running && body.messages.at(-1)?.role === 'assistant') return body.messages;
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('run did not finish');
};
const words = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('');
let sentCount = 0;
const say = async (id, content, extra) => {
  const sent = await call('POST', '/chat/', { agent_id: agentId, session_id: id, input: { id: `client-${++sentCount}`, content }, ...extra });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  return settled(id);
};
const text = value => [{ type: 'text', text: value }];
const create = async () => {
  const id = (await call('POST', '/sessions/', { agent_id: agentId, workspace_mode: 'covey' })).body.session_id;
  await call('PATCH', `/sessions/${id}`, { name: '原对话', pinned: true });
  return id;
};
const lastAsked = () => JSON.stringify(seen.filter(messages => messages.length > 1).at(-1));

test('重新生成最后一轮：旧回答可以切回，模型看不到旧回答', async () => {
  const id = await create();
  await say(id, text('苹果问题'));
  const [, , user, first] = await say(id, text('香蕉问题'));
  assert.equal(user.id, `client-${sentCount}`, '界面与历史用同一个消息 id');
  const old = words(first);
  const again = await call('POST', `/sessions/${id}/messages/${first.id}/regenerate`, {});
  assert.equal(again.status, 202, JSON.stringify(again.body));
  assert.equal(again.body.session_id, id);
  const now = await settled(id);
  assert.equal(now.length, 4);
  assert.notEqual(words(now[3]), old);
  assert.ok(lastAsked().includes('香蕉问题') && !lastAsked().includes(old));
  assert.equal(lastAsked().split('香蕉问题').length, 2, '提问不能重复');

  const { versions } = (await call('GET', `/sessions/${id}/reply-versions`)).body;
  assert.equal(versions[user.id].items.length, 2);
  assert.equal(versions[user.id].active, 1);
  assert.equal(words(versions[user.id].items[0].messages[0]), old);
  assert.equal((await call('POST', `/sessions/${id}/reply-versions/${user.id}`, { index: 0 })).status, 200);
  const back = (await call('GET', `/sessions/${id}/messages`)).body.messages;
  assert.equal(words(back[3]), old);

  const next = await say(id, text('樱桃问题'));
  assert.equal(next.length, 6);
  assert.ok(lastAsked().includes(old) && !lastAsked().includes(words(now[3])), '后续对话基于选中的版本');
  assert.equal((await call('POST', `/sessions/${id}/reply-versions/${user.id}`, { index: 1 })).status, 409);
  // 三个版本，重启后（重新读盘）仍在。
  const last = next.at(-1);
  await call('POST', `/sessions/${id}/messages/${last.id}/regenerate`, {}); await settled(id);
  const tail = (await call('GET', `/sessions/${id}/messages`)).body.messages.at(-1);
  await call('POST', `/sessions/${id}/messages/${tail.id}/regenerate`, {}); await settled(id);
  assert.equal(store.loadSessionRecord(id).reply_versions[next[4].id].items.length, 3);
  // 删除回答时，其他版本一起删除。
  const shown = (await call('GET', `/sessions/${id}/messages`)).body.messages.at(-1);
  await call('DELETE', `/sessions/${id}/messages/${shown.id}`);
  assert.equal(store.loadSessionRecord(id).reply_versions[next[4].id], undefined);
});

test('编辑：在新会话重新回答，原会话不变，设置保留', async () => {
  const id = await create();
  const [user] = await say(id, text('原来的问题'), { auto_context: text('[Loaded context]\n- CWD: /x\nUser: 原来的问题') });
  await say(id, text('后面的问题'));
  const before = readFileSync(join(home, 'asapi', 'sessions', `${id}.json`), 'utf8');
  const edited = await call('POST', `/sessions/${id}/messages/${user.id}/edit`, { text: '改过的问题', name: '原对话（分支）' });
  assert.equal(edited.status, 202, JSON.stringify(edited.body));
  const branch = edited.body.session_id;
  assert.notEqual(branch, id);
  const messages = await settled(branch);
  assert.deepEqual([messages.length, words(messages[0])], [2, '改过的问题']);
  const asked = seen.filter(list => list.length > 1).at(-1).filter(message => message.role === 'user').map(message => String(message.content)).join('');
  assert.ok(asked.includes('改过的问题') && asked.includes('[Loaded context]') && !asked.includes('后面的问题'));
  assert.equal(readFileSync(join(home, 'asapi', 'sessions', `${id}.json`), 'utf8'), before);
  const record = store.loadSessionRecord(branch);
  assert.equal(record.config.workspace_mode, 'covey');
  assert.equal(record.config.pinned_at, undefined);
  assert.equal(record.config.branch_from.session_id, id);
  assert.equal(record.config.branch_from.message_id, null);
  assert.equal((await call('POST', `/sessions/${id}/messages/${user.id}/edit`, { text: '  ' })).status, 422);
});

test('重新生成较早的回答在新会话里进行；分支可从任意消息开始，生成中也行', async () => {
  const id = await create();
  const [, first] = await say(id, text('第一问'));
  const all = await say(id, text('第二问'));
  const older = await call('POST', `/sessions/${id}/messages/${first.id}/regenerate`, {});
  assert.notEqual(older.body.session_id, id);
  assert.equal((await settled(older.body.session_id)).length, 2);
  assert.ok(!lastAsked().includes('第二问'));
  assert.equal((await call('GET', `/sessions/${id}/messages`)).body.messages.length, 4);

  const atUser = await call('POST', `/sessions/${id}/messages/${all[2].id}/branch`, {});
  assert.equal(atUser.status, 200);
  assert.equal((await call('GET', `/sessions/${atUser.body.session_id}/messages`)).body.messages.length, 3);
  // 停在提问上的分支可以直接生成回答。
  assert.equal((await call('POST', `/sessions/${atUser.body.session_id}/messages/${all[2].id}/regenerate`, {})).status, 202);
  assert.equal((await settled(atUser.body.session_id)).length, 4);

  let release; hold = new Promise(done => { release = done; });
  await call('POST', '/chat/', { agent_id: agentId, session_id: id, input: { content: text('第三问') } });
  assert.equal((await call('POST', `/sessions/${id}/messages/${first.id}/regenerate`, {})).status, 409);
  const live = await call('POST', `/sessions/${id}/messages/${first.id}/branch`, {});
  assert.equal(live.status, 200);
  release(); hold = null;
  await settled(id);
  assert.equal((await settled(live.body.session_id)).length, 2);
});

test('附件：图片、文档内容在编辑和重新生成后都还在', async () => {
  const id = await create();
  const image = { type: 'data', id: 'i1', name: 'a.png', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
  const doc = { type: 'data', id: 'd1', name: 'b.pdf', source: { type: 'url', url: 'x', media_type: 'application/pdf' }, extracted: { kind: 'pdf', text: '合同正文内容', meta: { pages: 2 } } };
  for (const content of [[...text('看附件'), doc], [image, ...text('看附件'), doc], [doc], [image]]) {
    const messages = await say(id, content, { auto_context: text('[Loaded context]\n- CWD: /x') });
    const user = messages.at(-2);
    const edited = await call('POST', `/sessions/${id}/messages/${user.id}/edit`, { text: '换一种问法' });
    const branch = await settled(edited.body.session_id);
    const question = branch.at(-2);
    assert.equal(words(question), '换一种问法');
    assert.equal(question.content.filter(block => block.type === 'data').length, content.filter(block => block.type === 'data').length);
    const entry = store.loadSessionRecord(edited.body.session_id).internal.findLast(message => message.harness_user_id === question.id);
    const sent = JSON.stringify(entry.content);
    assert.equal(sent.includes('合同正文内容'), content.includes(doc), sent);
    assert.equal(sent.includes('iVBORw0KGgo='), content.includes(image), sent);
    assert.ok(sent.includes('换一种问法') && sent.includes('[Loaded context]') && !sent.includes('看附件'), sent);
  }
});

test('没有快照的旧对话按可见内容重建上下文', async () => {
  const id = await create();
  const record = store.loadSessionRecord(id);
  const at = '2025-01-01T00:00:00.000Z';
  const made = (role, name, value, extra = []) => ({ id: name, name: role, role, content: [...extra, { type: 'text', id: `t-${name}`, text: value }], metadata: {}, created_at: at, finished_at: at });
  record.display = [made('user', 'u1', '旧问题一'), made('assistant', 'a1', '旧回答一', [{ type: 'tool_call', id: 'c', name: 'Edit', input: '{}', state: 'finished' }, { type: 'tool_result', id: 'c', name: 'Edit', output: [], state: 'success' }]), made('user', 'u2', '旧问题二'), made('assistant', 'a2', '旧回答二')];
  record.internal = [{ role: 'user', content: '压缩后的旧历史' }];
  store.saveSessionRecord(record);
  const again = await call('POST', `/sessions/${id}/messages/a2/regenerate`, {});
  assert.equal(again.status, 202, JSON.stringify(again.body));
  await settled(id);
  assert.ok(['旧问题一', '旧回答一', '旧问题二'].every(part => lastAsked().includes(part)) && !lastAsked().includes('旧回答二'));
  const branch = await call('POST', `/sessions/${id}/messages/u1/edit`, { text: '新问题' });
  await settled(branch.body.session_id);
  assert.equal(store.loadSessionRecord(branch.body.session_id).config.branch_from.kept_changes, true, '提醒文件改动没有撤销');
});
