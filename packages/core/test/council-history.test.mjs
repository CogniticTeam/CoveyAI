// 多模型议会已下线：旧记录在启动时变成普通对话，可打开、搜索、导出、删除、继续；原文件不动。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-council-history-'));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../src/asapi/server.js');
const { ASAPI_DIR, exportSession, listSessionRecords, loadSessionRecord, searchSessions, clearAllSessions } = await import('../src/asapi/store.js');
const { importCouncilHistory, councilReply, demoteHeadings } = await import('../src/asapi/council-history.js');
const dir = join(ASAPI_DIR, 'councils');
mkdirSync(dir, { recursive: true });

const stage = (status, text = '', error = null) => ({ status, text, error, started_at: null, finished_at: null });
const member = (letter, model, answer, critique) => ({ type: 'openai_compatible', credential_id: `cred-${letter}`, model, label: `${model} / Provider`, official: false, letter, answer, critique: { ...critique, ranking: null } });
const done = {
  version: 1, id: '11111111-1111-4111-8111-111111111111', title: null, question: '地球为什么是圆的？\n请简单说明', created_at: '2026-12-15T01:00:00.000Z', updated_at: '2026-12-15T01:02:00.000Z',
  status: 'done', stage: null, quick: false, chair: 0, memory_context: 'PRIVATE-MEMORY',
  members: [
    member('A', 'model-a', stage('done', '# 引力\n自身引力拉成球形'), stage('done', '- B 说得较浅\n{"ranking":["B"]}')),
    member('B', 'model-b', stage('done', '流体静力平衡'), stage('done', '- A 很完整\n{"ranking":["A"]}')),
    member('C', 'model-c', stage('error', '', '超时（90 秒）'), stage('skipped')),
  ],
  synthesis: { ...stage('done', '因为引力。\n\n## 分歧点\n没有实质分歧'), by: 'A' },
  tally: { voters: 2, points: { A: 1, B: 1 }, firsts: { A: 1, B: 1 }, order: ['A', 'B'] }, error: null, note: null,
};
const running = {
  ...done, id: '22222222-2222-4222-8222-222222222222', title: 'My council', question: 'Why is the sky blue?', created_at: '2026-12-16T01:00:00.000Z', updated_at: '2026-12-16T01:00:05.000Z', status: 'running', stage: 'answer',
  members: [member('A', 'model-a', stage('running', 'Rayleigh scat'), undefined), member('B', 'model-b', stage('pending'), undefined)],
  synthesis: stage('pending'), tally: null,
};
const file = id => join(dir, `${id}.json`);
const put = record => writeFileSync(file(record.id), JSON.stringify(record));
put(done); put(running);
writeFileSync(file('broken'), '{not json');
writeFileSync(file('empty'), '{}');
writeFileSync(join(dir, 'x.json.123.tmp'), '');
const before = Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), 'utf8')]));

const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});
const doneId = `council-${done.id}`, runningId = `council-${running.id}`;
const textOf = message => message.content.map(block => block.text).join('');

test('启动后旧议会出现在对话历史里，时间、标题和内容都保留', async () => {
  const { sessions } = await (await fetch(`${base}/sessions/`)).json();
  assert.deepEqual(sessions.map(view => view.session.id), [runningId, doneId], '按原来的时间排序，坏文件跳过');
  const session = loadSessionRecord(doneId);
  assert.equal(session.config.name, '地球为什么是圆的？');
  assert.equal(session.updated_at, done.updated_at);
  assert.equal(session.origin.type, 'council', '仍只留在本机，不进入同步');
  assert.equal(session.config.workspace_mode, undefined);
  const [question, reply] = session.display;
  assert.equal(textOf(question), done.question);
  const text = textOf(reply);
  assert.match(text, /^因为引力。/);
  assert.match(text, /_综合答案由 model-a 给出_/);
  assert.match(text, /### A\. model-a · 第 1 名（1 分）\n\n#### 引力\n自身引力拉成球形/);
  assert.match(text, /### C\. model-c\n\n_没有回答: 超时（90 秒）_/);
  assert.match(text, /#### 对其他回答的评审\n\n- A 很完整/);
  assert.doesNotMatch(text, /"ranking"|PRIVATE-MEMORY/);
  assert.doesNotMatch(JSON.stringify(session.internal), /评审/, '互评不占继续对话的上下文');
});

test('中断在运行中的议会显示已有内容，不会继续跑', () => {
  const session = loadSessionRecord(runningId);
  assert.equal(session.config.name, 'My council');
  const text = textOf(session.display[1]);
  assert.match(text, /^_No final answer_/);
  assert.match(text, /Rayleigh scat\n\n_Unfinished_/);
  assert.match(text, /### B\. model-b\n\n_No answer_/);
});

test('可以搜索、导出；旧接口已不存在', async () => {
  assert.ok(JSON.stringify(searchSessions('流体静力平衡')).includes(doneId));
  assert.match(exportSession(doneId, 'md').body, /流体静力平衡/);
  for (const [method, path] of [['GET', '/admin/council'], ['GET', `/admin/council/${done.id}`], ['POST', '/admin/council']]) {
    const response = await fetch(base + path, { method, ...(method === 'POST' ? { body: '{}', headers: { 'content-type': 'application/json' } } : {}) });
    assert.equal(response.status, 404, `${method} ${path}`);
  }
});

test('没有可用的默认模型时沿用当时的模型', () => {
  assert.deepEqual(loadSessionRecord(doneId).config.chat_model_config, { type: 'openai_compatible', credential_id: 'cred-A', model: 'model-a' });
});

test('重复启动不重复生成，原文件一字不改', () => {
  assert.equal(importCouncilHistory(), 0);
  assert.equal(listSessionRecords().length, 2);
  for (const [name, text] of Object.entries(before)) assert.equal(readFileSync(join(dir, name), 'utf8'), text, name);
});

test('删除对话会连原文件一起删，下次启动不再出现', async () => {
  const response = await fetch(`${base}/sessions/${doneId}`, { method: 'DELETE' });
  assert.ok(response.ok, String(response.status));
  assert.equal(existsSync(file(done.id)), false);
  assert.equal(existsSync(file(running.id)), true, '其他记录不受影响');
  assert.equal(importCouncilHistory(), 0);
  assert.equal(loadSessionRecord(doneId), null);
});

test('清空所有会话时旧议会也清空', () => {
  clearAllSessions();
  assert.equal(existsSync(dir), false);
  assert.equal(importCouncilHistory(), 0);
});

test('长回答只在上下文里截短；代码块里的 # 不当标题', () => {
  const long = { ...done, members: [member('A', 'm', stage('done', 'x'.repeat(9000)))], tally: null };
  assert.ok(councilReply(long).includes('x'.repeat(9000)));
  assert.ok(councilReply(long, { full: false }).length < 5000);
  assert.equal(demoteHeadings('# a\n```sh\n# b\n```\n## c', 2), '### a\n```sh\n# b\n```\n#### c');
});
