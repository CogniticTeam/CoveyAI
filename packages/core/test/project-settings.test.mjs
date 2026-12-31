// What a project's settings change: pins, archive, notifications, folders that take changes without asking, the network of
// commands, custom views, words between projects, a coordinator started again, and going on when the allowance is back.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-project-settings-')));
process.env.TORA_HOME = join(home, 'data');
after(() => rmSync(home, { recursive: true, force: true }));
const { saveConfig } = await import('../src/config.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { onRunAttention } = await import('../src/asapi/run-attention.js');
const { hasActiveRuns } = await import('../src/asapi/bridge.js');
const { setBuiltinAuth } = await import('../src/builtin-models.js');
const { officialAllowance } = await import('../src/projects/allowance.js');
const P = await import('../src/projects/store.js');
const store = await import('../src/asapi/store.js');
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

let serial = 0;
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `t${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const say = content => ({ content });
const textOf = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise(done => setTimeout(done, 25)); }
}
/** script(project name, 'chat' | thread title, step, body, signal) */
function scripted(script) {
  const steps = new Map();
  setModelFetcher(async (_url, init) => {
    const body = JSON.parse(init.body), system = textOf(body.messages[0]), project = /# 项目「([^」]+)」/.exec(system)?.[1];
    const reply = message => message instanceof Response ? message : Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    if (!project) return reply(say('title'));
    const who = /# 你的职责/.test(system) ? 'chat' : /线程「([^」]+)」里工作/.exec(system)?.[1], key = `${project}/${who}`;
    steps.set(key, (steps.get(key) ?? 0) + 1);
    return reply(await script(project, who, steps.get(key), body, init.signal) ?? say('好'));
  });
}
const newProject = async (extra = {}) => (await api('POST', '/projects/', { name: `甲${++serial}`, agent_id: agent.id, chat_model_config: model, ...extra })).body;
const view = async id => (await api('GET', `/projects/${id}`)).body;
const edit = (id, body) => api('PATCH', `/projects/${id}`, body);
const tell = (project, text) => api('POST', '/chat/', { agent_id: agent.id, session_id: project.chat_session_id, input: { role: 'user', content: [{ type: 'text', text }] } });
const quiet = () => until(() => !hasActiveRuns(), 'quiet');
const lastWords = body => textOf(body.messages.findLast(m => m.role === 'user'));

test('older projects get the defaults; wrong values are refused; pins and views do not count as activity of a thread', async () => {
  const project = await newProject();
  assert.deepEqual([project.notify, project.network, project.messages, project.readable, project.continue_after_reset, project.archived_at], [{ on: true, coordinator: true, threads: 'needs_you' }, 'ask', true, false, true, null]);
  for (const wrong of [{ network: 'open' }, { notify: { threads: 'x' } }, { icon: '<b>' }]) assert.equal((await edit(project.id, wrong)).status, 422);
  scripted((_p, who, n) => who === 'chat' && n === 1 ? use(['StartThread', { title: '一', brief: 'x' }], ['ProjectView', { action: 'save', title: '清单', content: '- [ ] 一' }]) : null);
  await tell(project, '开始'); await until(async () => (await view(project.id)).counts.idle === 1, 'thread ends'); await quiet();
  const now = await view(project.id), [thread] = now.threads;
  assert.deepEqual(now.views.map(item => [item.title, item.content]), [['清单', '- [ ] 一']]);
  const pinned = (await api('PATCH', `/projects/${project.id}/threads/${thread.id}`, { pinned: true })).body;
  assert.ok(pinned.pinned_at); assert.equal(pinned.updated_at, thread.updated_at);
  const own = (await api('POST', `/projects/${project.id}/views`, { title: '周报' })).body.views.at(-1);
  assert.equal((await api('PATCH', `/projects/${project.id}/views/${own.id}`, { title: '月报' })).body.views.at(-1).title, '月报');
  assert.equal((await api('DELETE', `/projects/${project.id}/views/${own.id}`)).body.views.length, 1);
  assert.equal((await api('DELETE', `/projects/${project.id}/views/${own.id}`)).status, 404);
});

test('a folder may take changes without asking, but files that always ask still do; the network can be closed to commands', async () => {
  const work = realpathSync(mkdtempSync(join(home, 'work-'))); writeFileSync(join(work, 'a.txt'), 'one\n');
  const project = await newProject({ folders: [work], permission_mode: 'default' }), refused = [];
  assert.deepEqual((await edit(project.id, { trusted_folders: [work, '/elsewhere'], network: 'off' })).body.trusted_folders, [work], 'only folders of the project');
  scripted((_p, who, n, body) => {
    if (who === 'chat') return n === 1 ? use(['StartThread', { title: '普通', brief: 'x' }], ['StartThread', { title: '敏感', brief: 'y' }]) : null;
    if (who === '普通') {
      if (n === 3) refused.push(textOf(body.messages.at(-1)));
      return [null, use(['Edit', { path: 'a.txt', old_string: 'one', new_string: 'two' }]), use(['Bash', { command: 'curl https://example.com', network: 'internet' }]), use(['DeliverChanges', {}])][n] ?? say('完成');
    }
    return [null, use(['Write', { path: '.env', content: 'A=1\n' }]), use(['DeliverChanges', {}])][n] ?? say('完成');
  });
  await tell(project, '改'); await until(() => readFileSync(join(work, 'a.txt'), 'utf8') === 'two\n', 'delivered without asking');
  const waiting = await until(async () => { const v = await view(project.id); return v.counts.needs_you && v; }, 'the sensitive one asks');
  assert.equal(waiting.threads.find(item => item.title === '敏感').asks.action, 'approval');
  assert.match(refused[0], /不能让命令联网/);
  await api('DELETE', `/projects/${project.id}`); await quiet();
  assert.deepEqual((await newProject({ folders: [work] })).trusted_folders, []);
});

test('notifications follow the project: by default only threads that need the person', async () => {
  const heard = [], off = onRunAttention(notice => { if (notice.kind !== 'resolved') heard.push([notice.sessionId, notice.kind, notice.quiet === true]); });
  const round = async notify => {
    const project = await newProject(); if (notify) await edit(project.id, { notify });
    scripted((_p, who, n) => who === 'chat' && n === 1 ? use(['StartThread', { title: '一', brief: 'x' }]) : null);
    heard.length = 0; await tell(project, '开始'); await until(async () => (await view(project.id)).counts.idle === 1, 'ends'); await quiet();
    const loud = role => heard.some(([id, , still]) => !still && (id === project.chat_session_id) === (role === 'chat'));
    return [loud('chat'), loud('thread')];
  };
  assert.deepEqual(await round(), [true, false]);
  assert.deepEqual(await round({ threads: 'all', coordinator: false }), [false, true]);
  assert.deepEqual(await round({ on: false, threads: 'all' }), [false, false]);
  off();
});

test('projects talk and read only where both sides allow it, and words from another project are marked as such', async () => {
  const a = await newProject(), b = await newProject(), results = [], got = [];
  await api('POST', `/projects/${b.id}/memory`, { content: '乙的决定' });
  scripted((project, who, n, body) => {
    if (project === b.name) { got.push(lastWords(body)); return say('收到'); }
    results.push(textOf(body.messages.at(-1)));
    return [null, use(['OtherProjects', { action: 'read', project: b.id }]), use(['OtherProjects', { action: 'message', project: b.id, message: '价格定了' }])][n] ?? say('好');
  });
  await tell(a, '问问'); await until(() => got.length, 'b hears it'); await quiet();
  assert.match(results[1], /没有允许其他项目读取/); assert.match(results[2], /已转告/);
  assert.match(got[0], /价格定了/); assert.match(got[0], /不是用户说的/);
  await edit(b.id, { readable: true, messages: false }); results.length = 0;
  scripted((_p, _w, n, body) => { results.push(textOf(body.messages.at(-1))); return [null, use(['OtherProjects', { action: 'read', project: b.id }]), use(['OtherProjects', { action: 'message', project: b.id, message: 'x' }])][n] ?? say('好'); });
  await tell(a, '再问'); await until(() => results.length === 3, 'steps'); await quiet();
  assert.match(results[1], /乙的决定/); assert.match(results[2], /没有都打开/);
});

test('an archived project starts nothing until it is taken back; a coordinator that hangs is started again', async () => {
  const project = await newProject(); let calls = 0;
  scripted(async (_p, who, _n, _b, signal) => {
    if (who !== 'chat') return null;
    if (++calls === 1) await new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('gone')), { once: true }));
    return say('接着说');
  });
  await tell(project, '说'); await until(() => calls === 1, 'hangs');
  assert.equal((await api('POST', `/projects/${project.id}/restart`, {})).status, 200);
  await until(() => calls === 2, 'answers again'); await quiet();
  assert.match(JSON.stringify(store.loadSessionRecord(project.chat_session_id).display.at(-1).content), /接着说/);
  assert.ok((await edit(project.id, { archived: true })).body.archived_at);
  assert.equal((await api('POST', `/projects/${project.id}/continue`, {})).status, 409);
  assert.equal((await api('POST', `/projects/${project.id}/restart`, {})).status, 409);
  assert.equal((await edit(project.id, { archived: false })).body.archived_at, null);
});

test('used up: the project goes on when the official allowance is back, unless the person switched that off', async () => {
  let quota = { canUseAgent: true, windows: [{ key: 'week', remainingPercent: 0, resetAt: new Date(Date.now() + 60_000).toISOString() }] };
  const account = createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(quota)));
  await new Promise(go => account.listen(0, '127.0.0.1', go)); after(() => account.close());
  assert.equal(await officialAllowance(), null, 'signed out');
  setBuiltinAuth({ baseURL: `http://127.0.0.1:${account.address().port}`, authToken: 'fixture' });
  assert.equal((await officialAllowance()).back, false);
  const [on, off] = [await newProject(), await newProject()]; await edit(off.id, { continue_after_reset: false });
  scripted(() => null);
  for (const { id, chat_session_id: chat } of [on, off]) {
    const record = store.loadSessionRecord(chat); record.config.model_source = 'official'; store.saveSessionRecord(record);
    P.changeProject(id, draft => { draft.paused = { reason: 'quota', at: new Date().toISOString() }; draft.own_rounds = 5; });
  }
  const waiting = await until(async () => { const v = await view(on.id); return v.paused?.check_at && v; }, 'looks at the allowance', 25_000);
  assert.ok(waiting.paused.back_at);
  quota = { canUseAgent: true, windows: [{ key: 'week', remainingPercent: 80, resetAt: null }] };
  P.changeProject(on.id, draft => { draft.paused.check_at = null; });
  await until(async () => !(await view(on.id)).paused, 'goes on', 25_000);
  assert.equal(P.getProject(on.id).own_rounds, 5, 'the limit on rounds without the person still counts');
  assert.equal((await view(off.id)).paused.reason, 'quota');
});
