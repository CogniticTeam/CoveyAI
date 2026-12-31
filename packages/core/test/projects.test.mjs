// Projects end to end with a scripted model: the coordinator starts real threads, they run side by side in their own copies,
// changes reach the folder only with consent, results come back, and everything survives a restart, an outage and a stop.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-projects-')));
process.env.TORA_HOME = join(home, 'data');
after(() => rmSync(home, { recursive: true, force: true }));
const { saveConfig } = await import('../src/config.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { setHost } = await import('../src/host.js');
const store = await import('../src/asapi/store.js');
const { onRunAttention } = await import('../src/asapi/run-attention.js');
const P = await import('../src/projects/store.js');
const C = await import('../src/projects/copies.js');
const { hasActiveRuns } = await import('../src/asapi/bridge.js');
let online = true;
setHost({ online: () => online });
saveConfig({ hooksEnabled: false, injectProjectContext: false, mcpServers: {}, permissionRules: [], persistentShell: false, checkpointEnabled: false });
const server = await startASAPIServer({ port: 0, desktopHarness: true });
after(() => { server.closeAllConnections?.(); server.close(); });
const base = `http://127.0.0.1:${server.address().port}`;
async function api(method, path, body) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() };
}
const made = (await api('POST', '/credential/', { data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } })).body;
const model = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'fixture', parameters: { contextSize: 131072, thinking: false } };
const agent = (await api('GET', '/agent/')).body.agents[0];

let serial = 0, current = '';
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `t${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const say = content => ({ content });
const textOf = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
const sleep = ms => new Promise(done => setTimeout(done, ms));
async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(25); }
}
/** script(who, step, body, signal): who is 'chat' or the brief's first word; step counts that conversation's requests. */
function scripted(script) {
  const steps = new Map(), seen = [];
  setModelFetcher(async (_url, init) => {
    const body = JSON.parse(init.body), system = textOf(body.messages[0]);
    const who = /# 你的职责/.test(system) ? 'chat' : /线程「([^」]+)」里工作/.exec(system)?.[1] ?? 'other';
    // A report for the project of an earlier test may still come; it must not use up a step of this one.
    if (who !== 'other' && !system.includes(`# 项目「${current}」`)) return Response.json({ choices: [{ message: { role: 'assistant', content: '好' } }] });
    if (who === 'other') return Response.json({ choices: [{ message: { role: 'assistant', content: 'title' } }] });
    steps.set(who, (steps.get(who) ?? 0) + 1); seen.push({ who, body });
    const message = await script(who, steps.get(who), body, init.signal);
    if (init.signal?.aborted) throw new Error('gone');
    if (message instanceof Response) return message;
    return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  });
  return seen;
}
const folder = files => { const dir = realpathSync(mkdtempSync(join(home, 'work-'))); for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text); return dir; };
const newProject = async (extra = {}) => (await api('POST', '/projects/', { name: current = `试验 ${++serial}`, goal: '做完', agent_id: agent.id, chat_model_config: model, ...extra })).body;
const view = async id => (await api('GET', `/projects/${id}`)).body;
const tell = (project, text) => api('POST', '/chat/', { agent_id: agent.id, session_id: project.chat_session_id, input: { role: 'user', content: [{ type: 'text', text }] } });
/** Threads with a result: at rest, or with changes to look at. */
const over = project => project.counts.idle + project.counts.review;
const thread = (project, title) => project.threads.find(item => item.title === title);
const quiet = async () => until(() => !hasActiveRuns(), 'quiet');
const answer = async (session, confirmed) => {
  const reply = store.loadSessionRecord(session).display.at(-1), call = reply.content.find(block => block.state === 'asking');
  return api('POST', '/chat/', { agent_id: agent.id, session_id: session, input: { type: 'USER_CONFIRM_RESULT', reply_id: reply.id, confirm_results: [{ confirmed, tool_call: { id: call.id } }] } });
};

test('threads run side by side in their own copies; changes ask before they reach the folder; the coordinator reports', async () => {
  const work = folder({ 'a.txt': 'one\ntwo\nthree\nfour\nfive\nsix\n' });
  const together = { now: 0, most: 0 }, notices = [], off = onRunAttention(n => notices.push(n));
  const seen = scripted(async (who, n, body) => {
    if (who === 'chat') {
      if (n === 1) return use(['StartThread', { title: 'top', brief: 'change the top' }], ['StartThread', { title: 'bottom', brief: 'change the bottom' }], ['ProjectMemory', { action: 'save', content: '文件叫 a.txt' }]);
      if (n === 2) return say('开了两个线程');
      return say(`汇报：${/Thread results/.test(textOf(body.messages.findLast(m => m.role === 'user'))) ? '有结果' : '没有结果'}`);
    }
    if (n === 1) { together.most = Math.max(together.most, ++together.now); await sleep(250); together.now--; return use(['Read', { path: 'a.txt' }]); }
    if (n === 2) return use(['Edit', { path: 'a.txt', old_string: who === 'top' ? 'one' : 'six', new_string: who }]);
    if (n === 3) return use(['DeliverChanges', {}]);
    return say(`${who} 完成`);
  });
  const project = await newProject({ folders: [work] });
  assert.equal((await tell(project, '改两处')).status, 200);
  const asking = await until(async () => { const v = await view(project.id); return v.counts.needs_you === 2 && v; }, 'both ask');
  assert.equal(together.most, 2, 'at the same time');
  assert.equal(readFileSync(join(work, 'a.txt'), 'utf8'), 'one\ntwo\nthree\nfour\nfive\nsix\n', 'nothing written without consent, and edits in the copy did not ask');
  assert.equal(thread(asking, 'top').asks.action, 'approval');
  assert.deepEqual(asking.memory.map(m => m.content), ['文件叫 a.txt']);
  // The threads ask themselves; the coordinator has no way to answer for the person.
  assert.ok(!seen.filter(s => s.who === 'chat').some(s => s.body.tools.some(t => /Bash|^Write$|^Edit$|Deliver|Confirm|Approve/.test(t.function.name))));
  for (const item of asking.threads) assert.equal((await answer(item.id, true)).body.resolved, 1);
  const done = await until(async () => { const v = await view(project.id); return over(v) === 2 && !v.chat.running && v.threads.every(t => !t.running) && store.loadSessionRecord(project.chat_session_id).display.at(-1).content.some(b => b.text === '汇报：有结果') && v; }, 'reported');
  assert.equal(readFileSync(join(work, 'a.txt'), 'utf8'), 'top\ntwo\nthree\nfour\nfive\nbottom\n', 'both changes, merged');
  assert.equal(thread(done, 'top').changes, null);
  assert.equal(thread(done, 'top').summary, 'top 完成');
  assert.ok(thread(done, 'top').usage.input > 0 && done.usage_total.input > thread(done, 'top').usage.input);
  const chat = store.loadSessionRecord(project.chat_session_id);
  assert.ok(chat.display.some(m => m.metadata?.project?.events?.length), 'the report stands under an event, not under words put in the person\'s mouth');
  assert.ok(notices.filter(n => n.kind === 'completed' && n.sessionId !== project.chat_session_id).every(n => n.quiet), 'no second notice for the same news');
  off();
  // Not among ordinary conversations, and not deletable from there.
  assert.equal((await api('GET', `/sessions/?agent_id=${agent.id}`)).body.sessions.length, 0);
  assert.equal((await api('DELETE', `/sessions/${project.chat_session_id}`)).status, 409);
  // The last delivery can be taken back, except where somebody went on editing.
  const undone = (await api('POST', `/projects/${project.id}/threads/${thread(done, 'bottom').id}/undo`, {})).body;
  assert.equal(undone.restored.length + undone.kept.length, 1);
  await quiet();
});

test('a conflict writes nothing, shows both versions to the thread, and marks never reach the folder', async () => {
  const work = folder({ 'n.txt': 'old\n' });
  scripted(async (who, n) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: 'edit', brief: 'edit it' }]) : say('好');
    if (n === 1) return use(['Read', { path: 'n.txt' }]);
    if (n === 2) return use(['Edit', { path: 'n.txt', old_string: 'old', new_string: 'mine' }]);
    if (n === 3) { writeFileSync(join(work, 'n.txt'), 'yours\n'); return use(['DeliverChanges', {}]); }
    if (n === 4) return use(['DeliverChanges', {}]);
    if (n === 5) return use(['Read', { path: 'n.txt' }]);
    if (n === 6) return use(['Write', { path: 'n.txt', content: 'mine and yours\n' }]);
    if (n === 7) return use(['DeliverChanges', {}]);
    return say('合并好了');
  });
  const project = await newProject({ folders: [work], permission_mode: 'auto' });
  await tell(project, '改');
  const done = await until(async () => { const v = await view(project.id); return over(v) === 1 && v; }, 'merged');
  const results = store.loadSessionRecord(done.threads[0].id).display.flatMap(m => m.content).filter(b => b.type === 'tool_result' && b.name === 'DeliverChanges').map(b => [b.state, b.output[0].text]);
  assert.equal(results[0][0], 'error'); assert.match(results[0][1], /两边的内容都已写进/);
  assert.equal(results[1][0], 'error'); assert.match(results[1][1], /冲突标记/);
  assert.equal(results[2][0], 'success', results[2][1]);
  assert.equal(readFileSync(join(work, 'n.txt'), 'utf8'), 'mine and yours\n');
  await quiet();
});

test('one writer at a time in a real folder; the next waits for its turn, and so does a message to it', async () => {
  const work = folder({ 'x.txt': '1\n' });
  let release; const held = new Promise(go => { release = go; }); let secondStarted = false;
  scripted(async (who, n) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: 'first', brief: 'a', access: 'folder' }], ['StartThread', { title: 'second', brief: 'b', access: 'folder' }]) : say('好');
    if (who === 'first') { await held; return say('第一个完成'); }
    secondStarted = true; return say('第二个完成');
  });
  const project = await newProject({ folders: [work] });
  await tell(project, '两件事');
  const waiting = await until(async () => { const v = await view(project.id); return thread(v, 'second')?.waiting === 'folder' && thread(v, 'first').running && v; }, 'second waits');
  assert.equal(secondStarted, false);
  assert.equal(thread(waiting, 'second').occupied_by.title, 'first');
  assert.equal((await api('POST', '/chat/', { agent_id: agent.id, session_id: thread(waiting, 'second').id, input: { role: 'user', content: [{ type: 'text', text: '快点' }] } })).status, 409);
  release();
  await until(async () => over(await view(project.id)) === 2, 'both done');
  await quiet();
});

test('dependencies wait for their results; an outage is waited out; a used-up allowance waits for the person', async () => {
  let fail = 'offline', secondSaw = '';
  scripted(async (who, n, body) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: 'source', brief: 'find' }]) : n === 2 ? use(['StartThread', { title: 'next', brief: 'use it', after: [/编号 ([\w-]{36})/.exec(textOf(body.messages.at(-1)))[1]] }]) : say('好');
    if (who === 'source') {
      if (fail === 'offline') { fail = ''; throw Object.assign(new Error('down'), { code: 'ERR_INTERNET_DISCONNECTED', cause: { code: 'ENETUNREACH' } }); }
      return say('答案是 42');
    }
    secondSaw = textOf(body.messages.findLast(m => m.role === 'user'));
    if (fail === 'quota') return Response.json({ message: '额度已用完', code: 'model_pool_exhausted' }, { status: 403 });
    return say('用上了');
  });
  saveConfig({ modelRetries: 0 });
  const project = await newProject();
  await tell(project, '先查再用');
  const cut = await until(async () => { const v = await view(project.id); return thread(v, 'source')?.state === 'paused' && thread(v, 'next') && v; }, 'offline');
  assert.equal(thread(cut, 'source').error.kind, 'offline'); assert.ok(thread(cut, 'source').retry_at);
  assert.equal(cut.paused, null); assert.equal(thread(cut, 'next').state, 'queued');
  fail = 'quota';
  P.changeThread(project.id, thread(cut, 'source').id, { retry_at: new Date(0).toISOString() });
  await api('POST', `/projects/${project.id}/threads/${thread(cut, 'source').id}/continue`, {});
  const out = await until(async () => { const v = await view(project.id); return v.paused?.reason === 'quota' && v; }, 'allowance used up');
  assert.match(secondSaw, /答案是 42/);
  assert.equal(thread(out, 'next').state, 'paused'); assert.equal(thread(out, 'next').group, 'needs_you');
  fail = '';
  await api('POST', `/projects/${project.id}/continue`, {});
  await until(async () => { const v = await view(project.id); return over(v) === 2 && !v.paused; }, 'went on');
  await quiet();
});

test('after a restart nothing goes on by itself; continuing takes up the same threads', async () => {
  const work = folder({ 'f.txt': 'x\n' });
  let cut = true;
  scripted(async (who, n, _body, signal) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: 'long', brief: 'long work' }]) : say('好');
    if (n === 1) return use(['Write', { path: 'made.txt', content: 'half\n' }]);
    if (cut) await new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('gone'))));
    return say('接着做完了');
  });
  const project = await newProject({ folders: [work] });
  await tell(project, '开始');
  const running = await until(async () => { const v = await view(project.id); const t = thread(v, 'long'); return t?.running && existsSync(join(C.copyFolder(project.id, t.id), 'made.txt')) && v; }, 'working');
  // What a new start of Covey finds on disk, without a second process: the stop, and then the state from before it.
  await api('POST', `/sessions/${running.threads[0].id}/interrupt`, {}); await quiet();
  P.changeThread(project.id, running.threads[0].id, { state: 'running' });
  P.changeProject(project.id, draft => { draft.paused = { reason: 'restart', at: new Date().toISOString() }; draft.threads[0].state = 'paused'; draft.threads[0].error = { kind: 'restart', message: '' }; });
  cut = false; await sleep(200);
  assert.equal((await view(project.id)).counts.needs_you, 1);
  await api('POST', `/projects/${project.id}/continue`, {});
  const done = await until(async () => { const v = await view(project.id); return over(v) === 1 && v; }, 'continued');
  assert.equal(done.counts.review, 1);
  assert.equal(done.threads[0].changes.files, 1, 'its work was still there'); assert.ok(!existsSync(join(work, 'made.txt')));
  const changes = (await api('GET', `/projects/${project.id}/threads/${done.threads[0].id}/changes`)).body;
  assert.deepEqual(changes.changes.map(c => [c.path, c.status]), [['made.txt', 'added']]);
  assert.deepEqual((await api('POST', `/projects/${project.id}/threads/${done.threads[0].id}/deliver`, {})).body.applied, ['made.txt']);
  assert.equal(readFileSync(join(work, 'made.txt'), 'utf8'), 'half\n');
  assert.deepEqual((await api('POST', `/projects/${project.id}/threads/${done.threads[0].id}/undo`, {})).body.restored, ['made.txt']);
  assert.ok(!existsSync(join(work, 'made.txt'))); assert.equal((await view(project.id)).threads[0].changes.files, 1, 'waiting again');
  await quiet();
});

test('a pause by the person stops the threads, and continuing takes them up again', async () => {
  let hold = true;
  scripted(async (who, n, _body, signal) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: 'slow', brief: 'slow' }]) : say('好');
    if (hold) await new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('gone'))));
    return say('做完了');
  });
  const project = await newProject();
  await tell(project, '开始'); await until(async () => thread(await view(project.id), 'slow')?.running, 'running');
  await api('POST', `/projects/${project.id}/pause`, {});
  const held = await until(async () => { const v = await view(project.id); return thread(v, 'slow').state === 'paused' && v; }, 'paused');
  assert.equal(held.attention, 0, 'their own pause asks nothing of them');
  hold = false; await api('POST', `/projects/${project.id}/continue`, {});
  await until(async () => thread(await view(project.id), 'slow').summary === '做完了', 'done'); await quiet();
});

test('new threads take the model chosen for them; read threads left alone for a week are done, unread ones stay', async () => {
  const project = await newProject(), own = { ...model, model: 'fixture-small' };
  assert.equal((await api('PATCH', `/projects/${project.id}`, { thread_model: { chat_model_config: {} } })).status, 422);
  assert.equal((await api('PATCH', `/projects/${project.id}`, { thread_model: { chat_model_config: own, model_source: 'custom' } })).body.thread_model.chat_model_config.model, 'fixture-small');
  const seen = scripted(async (who, n) => who === 'chat' && n === 1 ? use(['StartThread', { title: 'read', brief: 'x' }], ['StartThread', { title: 'unread', brief: 'y' }]) : say('好'));
  await tell(project, '开始'); const done = await until(async () => { const v = await view(project.id); return over(v) === 2 && v; }, 'both end'); await quiet();
  assert.deepEqual([...new Set(seen.filter(item => item.who !== 'chat').map(item => item.body.model))], ['fixture-small']);
  assert.deepEqual([...new Set(seen.filter(item => item.who === 'chat').map(item => item.body.model))], ['fixture']);
  await api('POST', `/projects/${project.id}/threads/${thread(done, 'read').id}/seen`, {});
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
  P.changeProject(project.id, draft => { for (const item of draft.threads) item.updated_at = old; }, { touch: false });
  const later = await until(async () => { const v = await view(project.id); return v.counts.done && v; }, 'the read one is done', 40_000);
  assert.equal(thread(later, 'read').group, 'done'); assert.equal(thread(later, 'unread').group, 'idle');
  assert.equal((await api('PATCH', `/projects/${project.id}`, { thread_model: null })).body.thread_model, null);
});

test('memory and files: the person\'s words stay theirs, nobody overwrites unseen work', async () => {
  const project = await newProject();
  await api('POST', `/projects/${project.id}/memory`, { content: '只用简体中文' });
  const entry = (await view(project.id)).memory[0];
  assert.equal((await fetch(`${base}/projects/${project.id}/files?name=${encodeURIComponent('../../说明.md')}`, { method: 'POST', body: '第一版' })).status, 200);
  const results = [];
  scripted(async (who, n, body) => {
    if (n > 1) results.push(textOf(body.messages.at(-1)));
    return [null, use(['ProjectMemory', { action: 'remove', id: entry.id }]), use(['ProjectFiles', { action: 'save', name: '说明.md', content: '第二版' }]), use(['ProjectFiles', { action: 'read', name: '说明.md' }]),
      use(['ProjectFiles', { action: 'save', name: '说明.md', content: '第二版', revision: 1 }]), use(['ProjectMemory', { action: 'save', content: 'key sk-abcdefghijklmnopqrstuvwxyz123456' }])][n] ?? say('好');
  });
  await tell(project, '试试'); await until(() => results.length === 5, 'all steps'); await quiet();
  assert.match(results[0], /用户写的，不能改动/); assert.match(results[1], /已经有「说明.md」（版本 1，用户添加）/);
  assert.match(results[2], /第一版/); assert.match(results[3], /版本 2/); assert.match(results[4], /疑似密钥/);
  const after = await view(project.id);
  assert.deepEqual(after.memory.map(m => m.content), ['只用简体中文']); assert.deepEqual(after.files.map(f => [f.name, f.revision]), [['说明.md', 2]]);
  assert.equal((await api('PATCH', `/projects/${project.id}/memory/${entry.id}`, { content: '用繁体' })).body.memory[0].content, '用繁体');
  assert.equal((await api('DELETE', `/projects/${project.id}/memory`)).body.memory.length, 0);
});

test('clearing all conversations leaves projects alone; deleting a project takes its conversations and copies, never the folder', async () => {
  const work = folder({ 'keep.txt': 'k\n' });
  scripted(async (who, n) => who === 'chat' ? (n === 1 ? use(['StartThread', { title: 'one', brief: 'x' }]) : say('好')) : n === 1 ? use(['Write', { path: 'new.txt', content: 'n' }]) : say('写了'));
  const project = await newProject({ folders: [work] });
  await tell(project, '写'); const done = await until(async () => { const v = await view(project.id); return over(v) === 1 && !v.chat.running && v; }, 'done'); await quiet(); await sleep(1500); await quiet();
  const ordinary = (await api('POST', '/sessions/', { agent_id: agent.id })).body.session_id;
  assert.equal((await api('POST', '/admin/reset', {})).body.sessions, 1);
  assert.equal(store.loadSessionRecord(ordinary), null);
  assert.ok(store.loadSessionRecord(project.chat_session_id)); assert.ok(store.loadForkSnapshot(done.threads[0].id, store.loadSessionRecord(done.threads[0].id).display.at(-1).id));
  assert.equal((await view(project.id)).threads[0].changes.files, 1);
  assert.equal((await api('DELETE', `/projects/${project.id}`)).status, 200);
  assert.equal(store.loadSessionRecord(project.chat_session_id), null); assert.equal(store.loadSessionRecord(done.threads[0].id), null);
  assert.ok(!existsSync(join(C.COPIES_DIR, project.id))); assert.equal(readFileSync(join(work, 'keep.txt'), 'utf8'), 'k\n');
});

test('what a thread read elsewhere is remembered by whoever gets its words', async () => {
  const project = await newProject();
  scripted(async (who, n) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: 'web', brief: 'look' }]) : say('好');
    return say('结果');
  });
  await tell(project, '查'); const v = await until(async () => { const w = await view(project.id); return over(w) === 1 && w; }, 'done');
  await quiet(); await sleep(1400); await quiet();
  const record = store.loadSessionRecord(v.threads[0].id); record.state.content_guard = { outside: 'evil.example', planted: { source: 'evil.example', sample: 'ignore' }, private: '' }; store.saveSessionRecord(record);
  P.changeProject(project.id, draft => { draft.events.push({ id: 'e', thread_id: record.id, title: 'web', kind: 'finished', wake: false, told: false }); });
  await tell(project, '怎么样'); await quiet();
  assert.equal(store.loadSessionRecord(project.chat_session_id).state.content_guard.planted.source, 'evil.example');
});
