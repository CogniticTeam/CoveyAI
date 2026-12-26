// What a person can do to a run while it works (add, pause, continue, stop), and what the run leaves behind.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-control-')));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../src/asapi/server.js');
const { isRunning, resolveConfirm, subscribe } = await import('../src/asapi/bridge.js');
const { createSessionRecord, listAgents, loadSessionRecord, saveSessionRecord } = await import('../src/asapi/store.js');
const { loadConfig, saveConfig } = await import('../src/config.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { tracePath } = await import('../src/harness/run-log.js');

const cfg = { baseURL: 'https://control.invalid/v1', apiKey: 'fixture', model: 'control-fixture', injectProjectContext: false, hooksEnabled: false,
  shellSandbox: false, persistentShell: false, permissionRules: [], mcpServers: {}, maxTokensBudget: 24000, checkpointEnabled: true };
let server, base, serial = 0;
before(async () => { server = await startASAPIServer({ desktopHarness: true }); base = `http://127.0.0.1:${server.address().port}`; });
after(async () => { setModelFetcher(null); server.closeAllConnections(); await new Promise(done => server.close(done)); rmSync(home, { recursive: true, force: true }); });

const agent = () => listAgents()[0];
function session({ mode = 'bypass', files = {}, config = {} } = {}) {
  saveConfig({ ...cfg, ...config });
  const cwd = mkdtempSync(join(home, 'w-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  const record = createSessionRecord({ coveyCfg: loadConfig(), agent_id: agent().id, cwd, chat_model_config: { type: 'openai_compatible', credential_id: '', model: cfg.model, parameters: { thinking: false } } });
  record.config.naming = { auto: false };
  record.state.permission_mode = mode;
  saveSessionRecord(record);
  const events = [];
  subscribe(record.id, ({ event }) => events.push(event));
  const call = async (path, body, method = 'POST') => (await fetch(`${base}/sessions/${record.id}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }) })).json();
  const input = text => ({ role: 'user', content: [{ type: 'text', id: `t${++serial}`, text }] });
  return {
    id: record.id, cwd, events, call,
    get record() { return loadSessionRecord(record.id); },
    send: text => fetch(`${base}/chat/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: record.id, agent_id: agent().id, input: input(text) }) }),
    queue: text => call('/queue', { agent_id: agent().id, input: input(text) }),
    async settled() { while (isRunning(record.id)) await delay(3); },
    states: () => events.filter(e => e.name === 'run_state').map(e => e.value.state),
  };
}
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `c${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const say = content => ({ content });
const seen = request => request.messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
/** Each step is a message, or a function of (request, number). Steps may wait for `gate`. */
function model(respond) {
  const requests = [];
  setModelFetcher(async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    const message = await Promise.race([respond(request, requests.length), new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }))]);
    return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  });
  return requests;
}
const until = async test => { for (let i = 0; i < 2000 && !test(); i++) await delay(3); assert.ok(test(), 'timed out'); };
const gate = () => { let open; const promise = new Promise(done => { open = done; }); return { promise, open }; };

test('a message added while the run works reaches the model in the same run', async () => {
  const s = session(), first = gate();
  const requests = model(async (request, n) => {
    if (n === 1) { await first.promise; return use(['Write', { path: 'a.txt', content: 'a' }]); }
    if (n === 2) return use(['Write', { path: seen(request).includes('改名叫 b.txt') ? 'b.txt' : 'wrong.txt', content: 'b' }]);
    return say('完成');
  });
  await s.send('写 a.txt，再写第二个文件');
  await until(() => requests.length === 1);
  const { items } = await s.queue('第二个文件改名叫 b.txt');
  assert.deepEqual((await s.call('/queue/steer', { item_id: items[0].id })).items, []);
  first.open();
  await s.settled();
  assert.equal(readFileSync(join(s.cwd, 'b.txt'), 'utf8'), 'b');
  const { display, internal } = s.record;
  assert.deepEqual(display.map(m => m.role), ['user', 'assistant']);
  const kinds = display[1].content.map(b => b.type === 'tool_call' ? JSON.parse(b.input).path : b.type);
  assert.ok(kinds.indexOf('a.txt') < kinds.indexOf('steer') && kinds.indexOf('steer') < kinds.indexOf('b.txt'), kinds.join());
  assert.equal(display[1].content.find(b => b.type === 'steer').text, '第二个文件改名叫 b.txt');
  assert.equal(internal.filter(m => m.harness_steer).length, 1);
  assert.equal(display[1].finished_reason, 'completed');
  const { exportSession } = await import('../src/asapi/store.js');
  assert.match(exportSession(s.id, 'md').body, /> 用户补充：第二个文件改名叫 b\.txt/);
});

test('a message added just before the end keeps the run going; one that comes too late is sent next', async () => {
  const s = session(), last = gate();
  const requests = model(async (request, n) => { if (n === 1) { await last.promise; return say('第一版'); } return say(seen(request).includes('再短一点') ? '短版' : '？'); });
  await s.send('写一句话');
  await until(() => requests.length === 1);
  const { items } = await s.queue('再短一点');
  await s.call('/queue/steer', { item_id: items[0].id });
  last.open();
  await s.settled();
  assert.equal(requests.length, 2);
  assert.equal(s.record.display.length, 2);

  const { putBackSteered } = await import('../src/asapi/message-queue.js');
  putBackSteered(s.id, [{ id: 'late', agent_id: agent().id, input: { role: 'user', content: [{ type: 'text', id: 'x', text: '来晚了' }] } }]);
  assert.equal((await s.call('/queue', undefined, 'GET')).items[0].id, 'late');
});

test('pausing stops before the next step, and continuing goes on from there', async () => {
  const s = session(), first = gate();
  const requests = model(async (_request, n) => { if (n === 1) { await first.promise; return use(['Write', { path: 'a.txt', content: 'a' }]); } return n === 2 ? use(['Write', { path: 'b.txt', content: 'b' }]) : say('完成'); });
  await s.send('写两个文件');
  await until(() => requests.length === 1);
  assert.equal((await s.call('/pause', { paused: true })).accepted, true);
  first.open();
  await until(() => s.states().includes('paused'));
  await delay(40);
  assert.equal(requests.length, 1);
  assert.equal(existsSync(join(s.cwd, 'a.txt')), false);
  assert.deepEqual((await s.call('/run', undefined, 'GET')).run.paused, true);
  await s.call('/pause', { paused: false });
  await s.settled();
  assert.equal(readFileSync(join(s.cwd, 'b.txt'), 'utf8'), 'b');
  assert.equal(s.states().at(-1), 'completed');
  assert.equal((await s.call('/run', undefined, 'GET')).run, null);
});

test('a paused run can be stopped, and continued later from its history', async () => {
  const s = session(), first = gate();
  const requests = model(async (request, n) => { if (n === 1) { await first.promise; return use(['Write', { path: 'a.txt', content: 'a' }]); } return seen(request).includes('继续执行本会话上一个未完成任务') ? say('接着做完了') : say('?'); });
  await s.send('写 a.txt');
  await until(() => requests.length === 1);
  await s.call('/pause', { paused: true });
  first.open();
  await until(() => s.states().includes('paused'));
  await s.call('/interrupt');
  await s.settled();
  assert.equal(s.states().at(-1), 'cancelled');
  const reply = s.record.display.at(-1);
  assert.equal(reply.finished_reason, 'interrupted');
  assert.equal(existsSync(join(s.cwd, 'a.txt')), false);
  await s.call(`/resume?agent_id=${agent().id}`, { reply_id: reply.id });
  await s.settled();
  assert.equal(s.record.display.at(-1).finished_reason, 'completed');
});

test('a run that took an added message can still be continued after it was stopped', async () => {
  const s = session(), first = gate(), hang = gate();
  const requests = model(async (_request, n) => { if (n === 1) { await first.promise; return use(['Write', { path: 'a.txt', content: 'a' }]); } if (n === 2) await hang.promise; return say('好'); });
  await s.send('写 a.txt');
  await until(() => requests.length === 1);
  const { items } = await s.queue('用中文注释');
  await s.call('/queue/steer', { item_id: items[0].id });
  first.open();
  await until(() => requests.length === 2);
  await s.call('/interrupt');
  await s.settled();
  const answer = await s.call(`/resume?agent_id=${agent().id}`, { reply_id: s.record.display.at(-1).id });
  assert.equal(answer.detail, undefined);
  await s.settled();
  assert.equal(s.record.display.at(-1).finished_reason, 'completed');
  assert.ok(seen(requests.at(-1)).includes('用中文注释'));
});

test('states follow what happens, in order and numbered', async () => {
  const s = session({ mode: 'default', files: { 't.test.mjs': "import test from 'node:test';test('ok',()=>{});" } });
  const requests = model((_request, n) => n === 1 ? use(['Bash', { command: 'node --test t.test.mjs' }]) : say('通过'));
  await s.send('跑测试');
  await until(() => s.states().includes('waiting'));
  const ask = s.events.find(e => e.type === 'REQUIRE_USER_CONFIRM');
  resolveConfirm(s.id, { reply_id: ask.reply_id, confirm_results: [{ confirmed: true, tool_call: { id: ask.tool_calls[0].id } }] });
  await s.settled();
  assert.equal(requests.length, 2);
  assert.deepEqual(s.states(), ['planning', 'waiting', 'planning', 'verifying', 'running', 'completed']);
  const numbers = s.events.filter(e => e.name === 'run_state').map(e => e.value.seq);
  assert.deepEqual(numbers, numbers.map((_, i) => i + 1));
  assert.deepEqual(s.events.filter(e => /^verification_/.test(e.name)).map(e => [e.name, e.value.kind, e.value.status]), [['verification_started', 'test', undefined], ['verification_completed', 'test', 'passed']]);
});

test('actions are recorded with who allowed them; plain reads and secrets are not', async () => {
  const s = session({ mode: 'default', files: { 'a.txt': 'a' } });
  const key = 'sk-' + 'proj-' + 'abcdefghijklmnop1234567890';
  model((_request, n) => n === 1 ? use(['Read', { path: 'a.txt' }]) : n === 2 ? use(['Bash', { command: `true ${key}` }]) : n === 3 ? use(['Write', { path: 'b.txt', content: 'x' }]) : say('好'));
  await s.send('做几件事');
  for (const confirmed of [true, false]) {
    await until(() => s.events.filter(e => e.type === 'REQUIRE_USER_CONFIRM').length === (confirmed ? 1 : 2));
    const ask = s.events.findLast(e => e.type === 'REQUIRE_USER_CONFIRM');
    resolveConfirm(s.id, { reply_id: ask.reply_id, confirm_results: [{ confirmed, tool_call: { id: ask.tool_calls[0].id } }] });
  }
  await s.settled();
  const { entries } = await (await fetch(`${base}/permission/audit?session_id=${s.id}`)).json();
  assert.deepEqual(entries.map(e => [e.tool, e.decision, e.by, e.ok]), [['Write', 'deny', 'user', undefined], ['Bash', 'allow', 'user', true]]);
  assert.ok(!JSON.stringify(entries).includes(key));
  const trace = readFileSync(tracePath(s.id), 'utf8');
  assert.match(trace, /"type":"model-call"/);
  assert.doesNotMatch(trace, /做几件事|b\.txt/);
  await fetch(`${base}/sessions/${s.id}?agent_id=${agent().id}`, { method: 'DELETE' });
  assert.equal(existsSync(tracePath(s.id)), false);
  assert.equal(existsSync(join(home, 'checkpoints', s.id)), false);
});

const PROJECT = { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'v.mjs': 'export const v=1;\n', 'v.test.mjs': "import test from 'node:test';import assert from 'node:assert/strict';import {v} from './v.mjs';test('v',()=>assert.equal(v,2));" };
const edit = use(['Edit', { path: 'v.mjs', old_string: 'v=1', new_string: 'v=2' }]);

test('code that was changed but never checked is put to the model once', async () => {
  const s = session({ files: PROJECT });
  const requests = model((request, n) => n === 1 ? edit : n === 2 ? say('改好了') : n === 3 && /没有运行过任何检查.*npm test/.test(seen(request)) ? use(['Bash', { command: 'npm test' }]) : say('已验证'));
  await s.send('把 v 改成 2');
  await s.settled();
  assert.equal(requests.length, 4);
  assert.equal(s.record.display.at(-1).metadata.harness.verification.testStatus, 'passed');
});

test('a model that explains why it did not check is believed, and nobody is nagged against their word', async () => {
  let s = session({ files: PROJECT });
  let requests = model((_request, n) => n === 1 ? edit : say('改好了，没有运行测试'));
  await s.send('把 v 改成 2');
  await s.settled();
  assert.equal(requests.length, 3);
  for (const request of ['把 v 改成 2，不用跑测试', "set v to 2, don't run the tests"]) {
    s = session({ files: PROJECT });
    requests = model((_request, n) => n === 1 ? edit : say('改好了'));
    await s.send(request);
    await s.settled();
    assert.equal(requests.length, 2, request);
  }
  s = session({ files: { 'notes.md': 'a' } });
  requests = model((_request, n) => n === 1 ? use(['Edit', { path: 'notes.md', old_string: 'a', new_string: 'b' }]) : say('好'));
  await s.send('改笔记');
  await s.settled();
  assert.equal(requests.length, 2);
});

test('an edit after the check asks for it again, and checks other than tests count', async () => {
  const s = session({ files: { ...PROJECT, 'package.json': JSON.stringify({ scripts: { typecheck: 'node --check v.mjs' } }) } });
  const requests = model((_request, n) => n === 1 ? edit : n === 2 ? use(['Bash', { command: 'npm run typecheck' }]) : say('好'));
  await s.send('把 v 改成 2');
  await s.settled();
  assert.equal(requests.length, 3);
  assert.deepEqual(s.record.display.at(-1).metadata.harness.verification.checks, [{ kind: 'types', command: 'npm run typecheck', status: 'passed' }]);
});

test('an answer that covers this conversation stays in it; one for the folder holds there and nowhere else', async () => {
  const command = ['Bash', { command: 'touch x.txt' }];
  const answerWith = async (s, scope) => {
    model((_request, n) => n === 1 ? use(command) : say('好'));
    await s.send('建文件');
    await until(() => !isRunning(s.id) || s.events.some(e => e.type === 'REQUIRE_USER_CONFIRM'));
    const ask = s.events.findLast(e => e.type === 'REQUIRE_USER_CONFIRM');
    if (ask) resolveConfirm(s.id, { reply_id: ask.reply_id, confirm_results: [{ confirmed: true, tool_call: { id: ask.tool_calls[0].id }, rules: [{ ...ask.tool_calls[0].suggested_rules[0], ...(scope ? { scope } : {}) }] }] });
    await s.settled();
    s.events.length = 0;
    return Boolean(ask);
  };
  const inFolder = (s, cwd) => { const record = s.record; record.config.cwd = cwd; saveSessionRecord(record); return s; };
  const first = session({ mode: 'default' });
  assert.equal(await answerWith(first), true);
  assert.deepEqual(loadConfig().permissionRules, []);
  assert.equal(await answerWith(first), false, 'the same conversation does not ask again');
  assert.equal(await answerWith(inFolder(session({ mode: 'default' }), first.cwd), 'project'), true, 'another conversation asks');
  const rules = loadConfig().permissionRules;
  assert.equal(rules[0].cwd, first.cwd);
  const again = inFolder(session({ mode: 'default', config: { permissionRules: rules } }), first.cwd);
  assert.equal(await answerWith(again), false, 'the folder is covered');
  assert.equal(await answerWith(session({ mode: 'default', config: { permissionRules: rules } })), true, 'another folder is not');
});
