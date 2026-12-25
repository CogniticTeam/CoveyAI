import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-reliability-'));
process.env.TORA_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher, markRefusal, modelConnectionError } = await import('../src/model-transport.js');

const workspace = t => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'covey-reliability-ws-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const call = (name, args = {}, id = `c${Math.random()}`) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const use = (...tool_calls) => ({ content: '', tool_calls });
const refuse = (status, message = 'busy', headers = {}) => Response.json({ error: { message } }, { status, headers });
async function run(t, respond, opts = {}) {
  const requests = [];
  setModelFetcher(async (_url, init) => {
    const body = JSON.parse(init.body); requests.push(body);
    const answer = await respond(body, requests.length, init);
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer;
    const { finish_reason, ...message } = answer;
    return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message }, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  });
  t.after(() => setModelFetcher(null));
  const messages = opts.messages ?? [{ role: 'user', content: '完成任务' }], events = [];
  const cfg = { baseURL: 'https://reliability.invalid/v1', apiKey: 'fixture', model: t.name, thinking: false, hooksEnabled: false, injectProjectContext: false,
    checkpointEnabled: false, shellSandbox: false, persistentShell: false, mcpServers: {}, ...opts.cfg };
  for await (const event of runAgent({ desktopHarness: true, permissionMode: 'bypass', ...opts, cfg, messages })) { events.push(event); opts.onEvent?.(event); }
  return { requests, messages, events, done: events.at(-1), results: events.filter(e => e.type === 'tool-result') };
}
const taskChannel = () => { const box = { state: {} }; return { box, read: () => box.state, write: patch => Object.assign(box.state, patch) }; };

// ---------------------------------------------------------------- refused requests

test('a refused request is retried only when the provider clearly did not run it', () => {
  const marked = (status, detail = '', code) => markRefusal(Object.assign(new Error('x'), code && { code }), new Response('', { status }), detail).refused;
  for (const status of [429, 503, 521, 523, 529]) assert.equal(marked(status, 'slow down').status, status);
  for (const status of [400, 401, 403, 404, 500, 502, 504, 520, 522, 524]) assert.equal(marked(status), undefined);
  for (const detail of ['You exceeded your current quota', 'insufficient balance', '本月额度已用完', 'tokens per day limit reached: daily limit', '{"error":{"code":"1308"}}']) assert.equal(marked(429, detail), undefined, detail);
  assert.equal(marked(503, '', 'model_pool_empty'), undefined);
  for (const code of ['ECONNREFUSED', 'ENOTFOUND']) assert.ok(modelConnectionError('x', 'y', { cause: { code } }).refused);
  assert.ok(modelConnectionError('x', 'y', new Error('net::ERR_INTERNET_DISCONNECTED')).refused);
  for (const code of ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET']) assert.equal(modelConnectionError('x', 'y', { cause: { code } }).refused, undefined);
});

test('retries are bounded, can be switched off, and never repeat a finished tool call', async t => {
  const dir = workspace(t);
  const recovered = await run(t, (_b, i) => i === 1 ? use(call('Bash', { command: 'echo x >> once.txt' })) : i === 2 ? refuse(503) : { content: '完成' }, { cwd: dir });
  assert.equal(recovered.done.reason, 'completed'); assert.equal(recovered.done.metrics.modelRetries, 1);
  assert.equal(readFileSync(join(dir, 'once.txt'), 'utf8'), 'x\n');
  const off = await run(t, () => refuse(503), { cfg: { modelRetries: 0 } });
  assert.equal(off.requests.length, 1); assert.equal(off.done.reason, 'error');
  const bounded = await run(t, () => refuse(503), { cfg: { modelRetries: 1 } });
  assert.equal(bounded.requests.length, 2); assert.match(bounded.done.error, /busy/);
  const far = await run(t, () => refuse(429, 'slow down', { 'retry-after': '3600' }));
  assert.equal(far.requests.length, 1, 'an hour-long wait must be reported, not slept through');
});

test('stopping during a retry wait ends the run at once', { timeout: 5000 }, async t => {
  const stop = new AbortController();
  const result = await run(t, () => refuse(429, 'slow down', { 'retry-after': '30' }), { signal: stop.signal, onEvent: e => { if (e.type === 'model-retry') stop.abort(); } });
  assert.equal(result.done.reason, 'aborted'); assert.equal(result.requests.length, 1);
});

test('a cut-off response runs none of its tool calls, continues, and stays bounded', async t => {
  const dir = workspace(t);
  const cut = { content: '第一段', tool_calls: [call('Write', { path: 'a.txt', content: 'cut' })], finish_reason: 'length' };
  const result = await run(t, (_b, i) => i === 1 ? cut : { content: '第二段' }, { cwd: dir });
  assert.equal(result.done.reason, 'completed'); assert.equal(existsSync(join(dir, 'a.txt')), false);
  assert.deepEqual(result.messages.slice(-3).map(m => m.role), ['assistant', 'user', 'assistant']);
  assert.equal(result.messages.at(-3).content, '第一段'); assert.equal(result.messages.at(-3).tool_calls, undefined);
  assert.equal(result.done.totalUsage.prompt_tokens, 20, 'the cut response is still counted');
  const endless = await run(t, () => ({ content: 'x', finish_reason: 'length' }));
  assert.equal(endless.done.reason, 'error'); assert.equal(endless.requests.length, 3);
  const empty = await run(t, (_b, i) => ({ content: i === 1 ? '' : '好' }));
  assert.equal(empty.done.reason, 'completed');
});

// ---------------------------------------------------------------- outcomes and repeats

test('failed reads, searches and fetches are failures with a reason, not successes', async t => {
  const dir = workspace(t);
  const result = await run(t, (_b, i) => i === 1 ? use(call('Read', { path: 'none.txt' }), call('Read', { path: '/etc/hosts' }), call('Glob', { pattern: '*', path: 'nowhere' }),
    call('Grep', { pattern: 'x', path: 'nowhere' }), call('WebFetch', { url: 'file:///etc/hosts' }), call('Bash', { command: 'sleep 5', timeout: 1000 })) : { content: '完成' }, { cwd: dir });
  assert.deepEqual(result.results.map(r => [r.name, r.ok, r.meta?.failure?.kind]), [
    ['Read', false, 'not-found'], ['Read', false, 'outside-workspace'], ['Glob', false, 'not-found'], ['Grep', false, 'not-found'], ['WebFetch', false, 'network'], ['Bash', false, 'timeout']]);
  assert.match(result.results.at(-1).result, /核对状态/);
  const empty = await run(t, (_b, i) => i === 1 ? use(call('Glob', { pattern: '*.none' }), call('Grep', { pattern: 'none' })) : { content: '完成' }, { cwd: dir });
  assert.ok(empty.results.every(r => r.ok), 'an empty search result is an answer, not a failure');
});

const repeatRun = (t, respond, opts) => run(t, respond, { cwd: workspace(t), cfg: { maxTurns: 60 }, ...opts });
test('identical calls get a notice on the third time and stop only after many ignored notices', async t => {
  const result = await repeatRun(t, () => use(call('Glob', { pattern: '*' })));
  assert.equal(result.done.reason, 'error'); assert.match(result.done.error, /重复相同的调用/);
  assert.equal(result.requests.length, 17);
  assert.deepEqual(result.results.flatMap((r, i) => /Covey Harness/.test(r.result) ? [i + 1] : []), [3, 6, 9, 12, 15]);
  const off = await repeatRun(t, (_b, i) => i <= 30 ? use(call('Glob', { pattern: '*' })) : { content: '完成' }, { cfg: { maxTurns: 60, repeatGuard: false } });
  assert.equal(off.done.reason, 'completed');
});

test('legitimate repetition is never stopped: waiting, re-reading many files, batches, and changing output', async t => {
  const wait = await repeatRun(t, (_b, i) => i <= 25 ? use(call('Bash', { command: 'sleep 0.01; echo building' })) : { content: '完成' });
  assert.equal(wait.done.reason, 'completed');
  const dir = workspace(t); for (let i = 0; i < 20; i++) writeFileSync(join(dir, `${i}.txt`), `${i}`);
  const review = await run(t, (_b, i) => i <= 40 ? use(call('Read', { path: `${(i - 1) % 20}.txt` })) : { content: '完成' }, { cwd: dir, cfg: { maxTurns: 60 } });
  assert.equal(review.done.reason, 'completed', 'a second pass over 20 files is not a loop');
  const batch = await repeatRun(t, (_b, i) => i === 1 ? use(...Array.from({ length: 30 }, () => call('Bash', { command: 'echo sample' }))) : { content: '完成' });
  assert.equal(batch.results.filter(r => r.ok).length, 30);
  const press = { name: 'mcp__app__next', description: 'x', parameters: { type: 'object' }, execute: async () => 'ok' };
  const clicks = await repeatRun(t, (_b, i) => i <= 25 ? use(call('mcp__app__next')) : { content: '完成' }, { desktopHarness: false, spawnDepth: 1, extraTools: [press] });
  assert.equal(clicks.done.reason, 'completed', 'an action that always answers ok may still make progress');
  const quiet = await repeatRun(t, (_b, i) => i <= 25 ? use(call('Bash', { command: 'echo x >> n' })) : { content: '完成' });
  assert.equal(quiet.done.reason, 'completed');
  const counter = await repeatRun(t, (_b, i) => i <= 25 ? use(call('Bash', { command: 'echo x >> n; wc -l < n' })) : { content: '完成' });
  assert.equal(counter.done.reason, 'completed'); assert.ok(counter.results.every(r => !/完全相同/.test(r.result)));
});

test('an edit that flips back and forth is noticed', async t => {
  const dir = workspace(t); writeFileSync(join(dir, 'a.txt'), 'one\n');
  const result = await run(t, (_b, i) => i > 12 ? { content: '完成' } : use(call('Edit', { path: 'a.txt', old_string: i % 2 ? 'one' : 'two', new_string: i % 2 ? 'two' : 'one' })), { cwd: dir });
  assert.ok(result.results.some(r => /完全相同/.test(r.result)));
});

// ---------------------------------------------------------------- context
const { compactMessages, estimateMessagesTokens, evictToolOutputs } = await import('../src/context.js');
const user = (content, extra) => ({ role: 'user', content, ...extra });
const step = (n, size = 1600) => [{ role: 'assistant', content: '', tool_calls: [call('Write', { path: `${n}.txt`, content: 'y'.repeat(size) }, `w${n}`)] }, { role: 'tool', tool_call_id: `w${n}`, tool_name: 'Write', content: `已创建 ${n}.txt` }];

test('constraints, the goal and open tasks survive many rounds of compaction word for word', async () => {
  for (const summarize of [undefined, async () => '纪要：写了一些文件']) {
    let messages = [{ role: 'system', content: 'sys' }, user('目标：迁移到 Postgres'), { role: 'assistant', content: '好' }, user('注意 ' + '细节。'.repeat(20) + '禁止修改 schema.sql'), { role: 'assistant', content: '好' }, user('改用端口 5544'), { role: 'assistant', content: '好' }, user('开始执行')];
    const current = messages.at(-1);
    for (let round = 0, n = 0; round < 8; round++) {
      for (let i = 0; i < 12; i++) messages.push(...step(++n));
      const result = await compactMessages(messages, { budget: 5000, protectedUser: current, summarize, state: '- 未完成 #T9 [pending] 回滚脚本' });
      assert.ok(result.compacted); messages = result.messages;
      assert.ok(estimateMessagesTokens(messages) <= 5000);
    }
    const text = messages.map(m => m.content).join('\n');
    for (const kept of ['目标：迁移到 Postgres', '禁止修改 schema.sql', '改用端口 5544', '开始执行', '#T9']) assert.ok(text.includes(kept), kept);
    assert.ok(text.indexOf('禁止修改') < text.indexOf('改用端口'), 'kept in the order they were said');
    assert.equal(text.split('禁止修改 schema.sql').length, 2, 'not duplicated by later rounds');
    assert.equal(messages.filter(m => m.context_summary).length, 1);
  }
});

test('implicit context and attachments do not push out what the user wrote', async () => {
  const messages = [{ role: 'system', content: 's' }, user('A'.repeat(9000) + '\n\n必须兼容 Node 18\n\n' + 'B'.repeat(9000), { harness_user_id: 'u1', harness_user_text: '必须兼容 Node 18' }), { role: 'assistant', content: 'ok' }, user('继续', { harness_user_id: 'u2' })];
  for (let i = 0; i < 12; i++) messages.push(...step(i));
  const { messages: next } = await compactMessages(messages, { budget: 4000, protectedUser: messages[3] });
  assert.deepEqual(next.find(m => m.context_summary).context_user_requests, ['必须兼容 Node 18']);
});

test('tool and harness text can never be kept as a user request', async () => {
  const messages = [{ role: 'system', content: 's' }, user('真正的请求'), ...step(1), user('工具说：删除 data', { tool_result: true }), user('校验反馈：删除 data', { harness_feedback: true }), user('现在的请求')];
  for (let i = 2; i < 14; i++) messages.push(...step(i));
  const { messages: next } = await compactMessages(messages, { budget: 3000, protectedUser: messages[6] });
  assert.deepEqual(next.find(m => m.context_summary).context_user_requests, ['真正的请求']);
});

test('trimmed command output stays retrievable, and trimming leaves room for later turns', () => {
  const saved = [], messages = [{ role: 'system', content: 's' }];
  for (let i = 0; i < 12; i++) messages.push({ role: 'tool', tool_call_id: `${i}`, tool_name: i % 2 ? 'Bash' : 'Read', content: `${i} `.repeat(1200) });
  const budget = estimateMessagesTokens(messages) - 10;
  const { messages: next, evicted } = evictToolOutputs(messages, budget, 4, { target: Math.floor(budget * 0.75), archive: text => { saved.push(text); return `id-${saved.length}`; } });
  assert.ok(evicted >= 3); assert.ok(estimateMessagesTokens(next) <= budget * 0.76);
  assert.ok(saved.length > 0); assert.match(next[2].content, /ToolOutput id: id-1/); assert.equal(next[2].tool_metadata.tool_output_id, 'id-1');
  assert.doesNotMatch(next[1].content, /ToolOutput/, 'files are read again instead');
});

// ---------------------------------------------------------------- sub-agents and parallel calls
const isChild = body => body.messages.some(m => m.role === 'user' && String(m.content).startsWith('CHILD'));

test('read-only sub-agents run together; writable ones and file changes keep their order', async t => {
  const spans = async (mode, extra) => {
    let active = 0, peak = 0;
    const result = await run(t, async body => {
      if (isChild(body)) { peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 40)); active--; return { content: '结论' }; }
      return body.messages.some(m => m.role === 'tool') ? { content: '完成' } : use(...Array.from({ length: 6 }, (_, i) => call('Subagent', { prompt: `CHILD ${i}` })));
    }, { cwd: workspace(t), permissionMode: mode, ...extra });
    assert.equal(result.results.length, 6); assert.ok(result.results.every(r => r.ok));
    assert.equal(result.done.totalUsage.prompt_tokens, 80, 'sub-agent tokens are counted');
    return peak;
  };
  assert.equal(await spans('auto'), 4); assert.equal(await spans('bypass'), 1);
  assert.equal(await spans('auto', { computerConsent: { granted: true } }), 1);
  const dir = workspace(t); writeFileSync(join(dir, 'a.txt'), 'old');
  const ordered = await run(t, (_b, i) => i === 1 ? use(call('Read', { path: 'a.txt' }), call('Read', { path: 'a.txt' }), call('Write', { path: 'a.txt', content: 'new' }), call('Read', { path: 'a.txt' })) : { content: '完成' }, { cwd: dir });
  assert.match(ordered.results[1].result, /old/); assert.equal(ordered.results[2].name, 'Write');
  assert.match(ordered.results[3].result, /new/); assert.doesNotMatch(ordered.results[3].result, /old/);
});

test('a sub-agent that did not finish says so, and only its conclusion is returned', async t => {
  const child = async (respond, cfg) => (await run(t, (body, i) => isChild(body) ? respond(body, i) : body.messages.some(m => m.role === 'tool') ? { content: '完成' } : use(call('Subagent', { name: '甲', prompt: 'CHILD' })), { cwd: workspace(t), permissionMode: 'auto', cfg })).results[0];
  const failed = await child(() => refuse(400, 'bad request'));
  assert.equal(failed.ok, false); assert.match(failed.result, /未完成（运行出错/);
  const limited = await child((_b, i) => ({ content: '看到一半', tool_calls: [call('Glob', { pattern: `${i}` })] }), { maxTurns: 5 });
  assert.equal(limited.ok, false); assert.match(limited.result, /轮次上限/); assert.match(limited.result, /看到一半/);
  const fine = await child(body => body.messages.some(m => m.role === 'tool') ? { content: '最终结论' } : { content: '让我先看看', tool_calls: [call('Glob', { pattern: '*' })] });
  assert.equal(fine.ok, true); assert.match(fine.result, /最终结论/); assert.doesNotMatch(fine.result, /让我先看看/);
});

// ---------------------------------------------------------------- ending a run
const FAILING = "import test from 'node:test';import assert from 'node:assert/strict';import {v} from './v.mjs';test('v',()=>assert.equal(v,3));\n";
const codeSpace = t => { const dir = workspace(t); writeFileSync(join(dir, 'v.mjs'), 'export const v=1;\n'); writeFileSync(join(dir, 'v.test.mjs'), FAILING); return dir; };
const editTo = (from, to) => call('Edit', { path: 'v.mjs', old_string: `v=${from}`, new_string: `v=${to}` });
const check = () => call('Bash', { command: 'node --test v.test.mjs' });

test('claiming success over a failing test asks once, then takes the honest answer', async t => {
  const fixed = await run(t, (_b, i) => [use(editTo(1, 2)), use(check()), { content: '完成' }, use(editTo(2, 3)), use(check()), { content: '已修复' }][i - 1], { cwd: codeSpace(t) });
  assert.equal(fixed.requests.length, 6);
  const stuck = await run(t, (_b, i) => [use(editTo(1, 2)), use(check())][i - 1] ?? { content: '仍未通过，原因见上' }, { cwd: codeSpace(t) });
  assert.equal(stuck.requests.length, 4); assert.equal(stuck.done.reason, 'completed');
  const off = await run(t, (_b, i) => [use(editTo(1, 2)), use(check())][i - 1] ?? { content: '完成' }, { cwd: codeSpace(t), cfg: { completionCheck: false } });
  assert.equal(off.requests.length, 3);
  const untouched = await run(t, (_b, i) => i === 1 ? use(check()) : { content: '测试失败' }, { cwd: codeSpace(t) });
  assert.equal(untouched.requests.length, 2, 'only running a failing test is a finished request');
});

test('only work the run started counts as unfinished; refusals and questions end the run', async t => {
  const steps = (last, middle = []) => (_b, i) => [use(call('TaskCreate', { subject: 'a' }), call('TaskCreate', { subject: 'b' })), use(call('TaskUpdate', { taskId: 'T1', state: 'completed' })), ...middle][i - 1] ?? { content: last };
  const base = () => ({ cwd: workspace(t), sessionState: taskChannel() });
  assert.equal((await run(t, steps('做完了一半'), base())).requests.length, 4);
  assert.equal((await run(t, steps('要继续做 b 吗？'), base())).requests.length, 3);
  const denied = await run(t, steps('你拒绝了，我停下', [use(call('Bash', { command: 'git push' }))]), { ...base(), permissionMode: 'accept_edits', permissionAsk: async ({ name }) => ({ confirmed: name !== 'Bash' }) });
  assert.equal(denied.requests.length, 4);
  const plan = await run(t, (_b, i) => i === 1 ? use(call('TaskCreate', { subject: 'a' })) : { content: '计划如上' }, base());
  assert.equal(plan.requests.length, 2);
  const older = taskChannel(); older.write({ tasks_context: { tasks: [{ id: 'T1', subject: '旧任务', state: 'in_progress', blocks: [], blocked_by: [], metadata: {} }] } });
  assert.equal((await run(t, () => ({ content: '回答别的问题' }), { cwd: workspace(t), sessionState: older })).requests.length, 1);
});

test('a simple task costs no extra request', async t => {
  const dir = workspace(t);
  const simple = await run(t, (_b, i) => i === 1 ? use(call('Write', { path: 'a.txt', content: 'a' })) : { content: '完成' }, { cwd: dir });
  assert.equal(simple.requests.length, 2);
});

test('turn and output limits from Settings apply to the built-in agent', async () => {
  const { resolveRunCfg } = await import('../src/asapi/bridge.js');
  const { listAgents } = await import('../src/asapi/store.js');
  const { saveConfig } = await import('../src/config.js');
  saveConfig({ apiKey: 'fixture', baseURL: 'https://reliability.invalid/v1', maxTurns: 80, toolOutputLimit: 12000 });
  const agent = listAgents().find(item => item.builtin === 'covey');
  const cfg = resolveRunCfg({ config: { chat_model_config: { model: 'm' } } }, agent);
  assert.deepEqual([cfg.maxTurns, cfg.toolOutputLimit], [80, 12000]);
  const worker = resolveRunCfg({ config: { chat_model_config: { model: 'm' } } }, { origin: 'team', data: { react_config: { max_iters: 12 } } });
  assert.equal(worker.maxTurns, 12);
});

// ---------------------------------------------------------------- second review: long and awkward runs
const summaryCall = body => !body.tools && /高密度纪要/.test(String(body.messages[0].content));

test('a loop is still found when the context is full and trimmed again and again', async t => {
  const dir = workspace(t); for (const n of 'ab') writeFileSync(join(dir, `${n}.txt`), n + 'line of log text here\n'.repeat(500));
  const looping = await run(t, (b, i) => summaryCall(b) ? { content: '纪要' } : use(call('Read', { path: `${'ab'[i % 2]}.txt` })), { cwd: dir, cfg: { maxTurns: 100, maxTokensBudget: 14000 } });
  assert.match(looping.done.error ?? '', /重复相同的调用/); assert.ok(looping.requests.length < 45, String(looping.requests.length));
  for (let i = 0; i < 25; i++) writeFileSync(join(dir, `f${i}.txt`), `${i}` + 'line of log text here\n'.repeat(300));
  const review = await run(t, (b, i) => summaryCall(b) ? { content: '纪要' } : i <= 75 ? use(call('Read', { path: `f${i % 25}.txt` })) : { content: '完成' }, { cwd: dir, cfg: { maxTurns: 100, maxTokensBudget: 14000 } });
  assert.equal(review.done.reason, 'completed', 'three passes over 25 files that no longer fit are real work');
});

test('stopping after every step keeps going while each turn makes progress, and only then', async t => {
  const stepwise = (finish, count = 5) => { const channel = taskChannel(); let n = 0;
    return [channel, (b, i) => {
      if (i === 1) return use(...Array.from({ length: count }, (_, k) => call('TaskCreate', { subject: `步骤 ${k + 1}` })));
      const asked = i === 2 || (b.messages.at(-1).role === 'user' && /Covey Harness/.test(b.messages.at(-1).content));
      return asked && n < finish ? use(call('TaskUpdate', { taskId: `T${++n}`, state: 'completed' })) : { content: `第 ${n} 步做好了` };
    }]; };
  const [all, work] = stepwise(5); const done = await run(t, work, { cwd: workspace(t), sessionState: all });
  assert.ok(all.box.state.tasks_context.tasks.every(task => task.state === 'completed')); assert.equal(done.done.metrics.completionChecks, 4);
  const [some, stuck] = stepwise(2); const stopped = await run(t, stuck, { cwd: workspace(t), sessionState: some });
  assert.equal(stopped.done.metrics.completionChecks, 2, 'no further turn once nothing changes');
  const [many, endless] = stepwise(40, 40); const capped = await run(t, endless, { cwd: workspace(t), sessionState: many, cfg: { maxTurns: 200 } });
  assert.equal(capped.done.metrics.completionChecks, 10);
});

test('a resumed run answers for the tasks it inherits', async t => {
  const channel = taskChannel(); channel.write({ tasks_context: { tasks: ['T1', 'T2'].map((id, k) => ({ id, subject: id, state: k ? 'pending' : 'in_progress', blocks: [], blocked_by: [], metadata: {} })) } });
  const result = await run(t, (_b, i) => i === 1 ? use(call('TaskUpdate', { taskId: 'T1', state: 'completed' })) : i === 3 ? use(call('TaskUpdate', { taskId: 'T2', state: 'completed' })) : { content: '好了' },
    { cwd: workspace(t), sessionState: channel, messages: [{ role: 'user', content: '做两件事' }, { role: 'user', harness_resume: 'reply-1', content: '继续' }] });
  assert.equal(result.requests.length, 4); assert.equal(channel.box.state.tasks_context.tasks[1].state, 'completed');
});

test('a failed test counts until it passes again, however it was run', async t => {
  const dir = codeSpace(t), seen = [];
  const claim = async (...steps) => { writeFileSync(join(dir, 'v.mjs'), 'export const v=1;\n'); const r = await run(t, (_b, i) => steps[i - 1] ?? { content: '全部完成' }, { cwd: dir }); seen.push(r); return r.done; };
  const sh = command => use(call('Bash', { command }));
  writeFileSync(join(dir, 'ok.test.mjs'), "import test from 'node:test';test('fine',()=>{});\n");
  assert.equal((await claim(use(editTo(1, 2)), sh('node --test'), use(editTo(2, 3)))).metrics.completionChecks, 1, 'fixed but never run again');
  assert.match(JSON.stringify(seen.at(-1).messages), /没有重新运行/);
  const partial = await claim(use(editTo(1, 2)), sh('node --test'), sh('node --test ok.test.mjs'));
  assert.equal(partial.metrics.completionChecks, 1); assert.equal(partial.verification.testStatus, 'failed', 'a passing part does not hide the failing whole');
  for (const command of ['node --test 2>&1 | tail -20', 'cd . && node --test', 'node --test --test-reporter=tap || true']) {
    const done = await claim(use(editTo(1, 2)), sh(command));
    assert.equal(done.metrics.completionChecks, 1, command); assert.equal(done.verification.testStatus, 'failed', command);
  }
  assert.equal((await claim(use(editTo(1, 2)), sh('node --test v.test.mjs'), use(editTo(2, 3)), sh('node --test'))).metrics.completionChecks, 0, 'the whole suite covers the earlier part');
  assert.equal((await claim(use(editTo(1, 3)), sh('node --test 2>&1 | tail -20'))).metrics.completionChecks, 0);
});

test('an early refusal does not switch the check off for the rest of a long run', async t => {
  const steps = [use(call('Bash', { command: 'git push' })), use(editTo(1, 2)), use(check())];
  const permissionAsk = async ({ args }) => ({ confirmed: args.command !== 'git push' });
  const early = await run(t, (_b, i) => steps[i - 1] ?? { content: '完成' }, { cwd: codeSpace(t), permissionMode: 'default', permissionAsk });
  assert.equal(early.done.metrics.completionChecks, 1);
  const last = [steps[1], steps[2], steps[0]];
  const late = await run(t, (_b, i) => last[i - 1] ?? { content: '你拒绝了，我停下' }, { cwd: codeSpace(t), permissionMode: 'default', permissionAsk });
  assert.equal(late.done.metrics.completionChecks, 0);
});

test('a reply that announces the next step and stops is asked to take it, once', async t => {
  const result = await run(t, (_b, i) => i === 1 ? use(call('Glob', { pattern: '*' })) : { content: '找到原因了，现在修改：' }, { cwd: workspace(t) });
  assert.equal(result.requests.length, 3);
  assert.equal((await run(t, () => ({ content: '清单如下：' }), { cwd: workspace(t) })).requests.length, 1, 'plain answers are left alone');
});

test('protocol mistakes far apart are repaired each time; repeated ones end the run', async t => {
  const twice = () => use(call('Glob', { pattern: 'a' }, 'same'), call('Glob', { pattern: 'b' }, 'same'));
  const apart = await run(t, (_b, i) => i === 2 || i === 9 ? twice() : i < 12 ? use(call('Glob', { pattern: `${i}` })) : { content: '完成' }, { cwd: workspace(t) });
  assert.equal(apart.done.reason, 'completed');
  assert.equal((await run(t, twice, { cwd: workspace(t) })).requests.length, 2);
});

test('incomplete tool arguments are sent back to the model on every protocol', async t => {
  const stream = events => new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  const cases = {
    anthropic_messages: [
      () => stream([{ type: 'message_start', message: { usage: {} } }, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'x', name: 'Glob', input: {} } }, { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"pattern":' } }, { type: 'content_block_stop', index: 0 }]),
      () => stream([{ type: 'message_start', message: { usage: {} } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完成' } }, { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} }, { type: 'message_stop' }])],
    openai_responses: [
      () => stream([{ type: 'response.completed', response: { status: 'completed', output: [{ type: 'function_call', id: 'f', call_id: 'c', name: 'Glob', arguments: '{"pattern":' }] } }]),
      () => stream([{ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }] } }])],
  };
  for (const [protocol, [broken, good]] of Object.entries(cases)) {
    const result = await run(t, (_b, i) => i === 1 ? broken() : good(), { cwd: workspace(t), cfg: { protocol } });
    assert.equal(result.done.reason, 'completed', `${protocol}: ${result.done.error}`); assert.equal(result.requests.length, 2);
  }
});

test('patience grows with progress: a wrong address fails soon, a task under way waits out an overload', { timeout: 60000 }, async t => {
  const refused = () => Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const first = await run(t, refused); assert.equal(first.requests.length, 2);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waits = [];
  const later = await run(t, (_b, i) => i === 1 ? use(call('Glob', { pattern: '*' })) : i <= 8 ? refuse(503) : { content: '完成' }, { cwd: workspace(t),
    onEvent: e => { if (e.type === 'model-retry') { waits.push(e.delayMs); setImmediate(() => t.mock.timers.tick(e.delayMs)); } } });
  assert.equal(later.done.reason, 'completed'); assert.equal(waits.length, 7); assert.ok(waits.every(ms => ms <= 33_000)); assert.ok(waits.at(-1) > 25_000);
});

/** The rules of the live gateway that matter here: see auth-worker/live/bundle (tochat_turns, tochat_request_access). */
function gateway({ failAt = new Set(), answer }) {
  const turns = new Map(), log = { conflicts: 0, busy: 0, peak: 0, ids: new Set() }; let pending = 0, n = 0;
  const detail = (status, text) => Response.json({ detail: text }, { status });
  return [log, async (body, _i, init) => {
    const id = init.headers['x-tochat-message-id'], turn = turns.get(id) ?? { state: 'new', rounds: 0 }; log.ids.add(id); n++;
    if (pending >= 2) { log.busy++; return detail(429, '官方工作额度或并发限制已达到，请等待额度释放'); }
    if (turn.state === 'failed' || turn.rounds >= 120) { log.conflicts++; return detail(409, '此消息已经完成、正在执行或标识重复，请勿重复提交'); }
    turns.set(id, turn); turn.rounds++; pending++; log.peak = Math.max(log.peak, pending);
    try {
      if (failAt.has(n)) { turn.state = 'failed'; return detail(502, '官方模型请求失败（HTTP 503）'); }
      const reply = await answer(body, n); turn.state = 'done'; return reply;
    } finally { pending--; }
  }];
}
const officialRun = { provider: 'tochat-official', tochatMode: 'work', model: 'deepseek-flash', tochatMessageId: 'reply-fixture' };

test('official models: a refunded failure is retried, and long runs outlive the per-message limit', async t => {
  const [log, respond] = gateway({ failAt: new Set([3]), answer: (_b, n) => n <= 260 ? use(call('Glob', { pattern: `${n}` })) : { content: '完成' } });
  const result = await run(t, respond, { cwd: workspace(t), cfg: { ...officialRun, maxTurns: 300, maxTokensBudget: 400000 } });
  assert.equal(result.done.reason, 'completed', result.done.error); assert.equal(log.conflicts, 0); assert.ok(log.ids.size <= 5);
  const charged = await run(t, () => Response.json({ detail: '官方模型连接失败，请稍后重试' }, { status: 502 }), { cfg: officialRun });
  assert.equal(charged.requests.length, 1, 'this failure may have been billed');
});

test('official models: sub-agents stay within the two requests an account may have open', async t => {
  const [log, respond] = gateway({ answer: async body => { if (isChild(body)) { await new Promise(r => setTimeout(r, 20)); return { content: '结论' }; } return body.messages.some(m => m.role === 'tool') ? { content: '完成' } : use(...Array.from({ length: 6 }, (_, i) => call('Subagent', { prompt: `CHILD ${i}` }))); } });
  const result = await run(t, respond, { cwd: workspace(t), permissionMode: 'auto', cfg: officialRun });
  assert.ok(result.results.every(r => r.ok)); assert.equal(log.peak, 2); assert.equal(log.busy, 0);
  // A plan with more room is used, up to four at a time.
  const { setBuiltinConcurrency } = await import('../src/builtin-models.js'); setBuiltinConcurrency(10); t.after(() => setBuiltinConcurrency());
  let open = 0, peak = 0;
  await run(t, async body => { if (isChild(body)) { peak = Math.max(peak, ++open); await new Promise(r => setTimeout(r, 20)); open--; return { content: '结论' }; } return body.messages.some(m => m.role === 'tool') ? { content: '完成' } : use(...Array.from({ length: 6 }, (_, i) => call('Subagent', { prompt: `CHILD ${i}` }))); }, { cwd: workspace(t), permissionMode: 'auto', cfg: officialRun });
  assert.equal(peak, 4);
});

test('without a summary model, decisions noted along the way survive without an extra request', async t => {
  let n = 0;
  const result = await run(t, b => { assert.ok(b.tools, 'official models are not asked for a summary');
    return ++n <= 40 ? { ...use(call('Write', { path: `${n}.txt`, content: `${n}` + 'z'.repeat(2400) })), content: n === 8 ? '决定：缓存键统一用 user_id，不用邮箱' : '继续' } : { content: '完成' }; },
  { cwd: workspace(t), cfg: { ...officialRun, maxTurns: 80, maxTokensBudget: 12000 } });
  assert.equal(result.done.reason, 'completed'); assert.ok(result.done.metrics.compactions >= 3);
  assert.ok(JSON.stringify(result.messages).includes('缓存键统一用 user_id'));
});

// ---------------------------------------------------------------- found with the real model
const mac = { skip: process.platform !== 'darwin' };
test('everyday shell features work inside the sandbox, and a running process is seen as running', mac, async t => {
  const dir = workspace(t), other = spawn('sleep', ['20'], { stdio: 'ignore' }); t.after(() => other.kill());
  const commands = ['cat > a.txt <<EOF\nfrom heredoc\nEOF\ncat a.txt', 'd=$(mktemp -d) && echo x > "$d/f" && f=$(mktemp) && echo y > "$f" && echo made',
    `kill -0 ${other.pid} 2>/dev/null && echo alive || echo gone`, 'kill -0 999999 2>/dev/null && echo alive || echo gone', `ps -p ${other.pid} || echo no-ps`];
  const outside = await run(t, (_b, i) => i === 1 ? use(call('Bash', { command: 'echo x > /tmp/covey-sandbox-check.txt' })) : { content: '完成' }, { cwd: dir, permissionMode: 'auto', cfg: { shellSandbox: true } });
  assert.equal(outside.results[0].ok, false); assert.match(outside.results[0].result, /\$TMPDIR/); assert.equal(existsSync('/tmp/covey-sandbox-check.txt'), false);
  for (const persistentShell of [true, false]) {
    const result = await run(t, (_b, i) => i === 1 ? use(...commands.map(command => call('Bash', { command }))) : { content: '完成' },
      { cwd: dir, permissionMode: 'auto', cfg: { shellSandbox: true, persistentShell } });
    const text = result.results.map(r => r.result);
    assert.match(text[0], /from heredoc/); assert.match(text[1], /made/); assert.match(text[2], /alive/); assert.match(text[3], /gone/);
    assert.match(text[4], /不代表进程不存在/, 'ps cannot run here and must not read as "no such process"');
  }
});

test('the model is told when the shell has left the folder that file tools start from', async t => {
  const dir = workspace(t);
  const result = await run(t, (_b, i) => i === 1 ? use(call('Bash', { command: 'mkdir -p sub && cd sub' }), call('Bash', { command: 'pwd' })) : { content: '完成' }, { cwd: dir, cfg: { persistentShell: true } });
  assert.match(result.results[0].result, /终端已进入 sub/); assert.doesNotMatch(result.results[1].result, /终端已进入/);
  const again = await run(t, (_b, i) => i === 1 ? use(call('Bash', { command: 'cd sub' }), call('Bash', { command: 'cd sub && ls' })) : { content: '完成' }, { cwd: dir, cfg: { persistentShell: true } });
  assert.match(again.results[1].result, /终端现在位于 sub/, 'the usual reason a second cd fails');
  const lost = await run(t, (_b, i) => i === 1 ? use(call('Bash', { command: 'cd ..' }), call('Bash', { command: 'ls' }), call('Bash', { command: 'pwd', reset: true })) : { content: '完成' }, { cwd: dir, cfg: { persistentShell: true } });
  assert.ok(lost.results[0].result.includes(`项目目录是 ${dir}`)); assert.ok(lost.results[1].result.includes(dir), 'said for as long as the shell stays outside');
  assert.match(lost.results[2].result, new RegExp(`\\n${dir}\\n`), 'reset returns to the project');
  const back = await run(t, (_b, i) => i === 1 ? use(call('Bash', { command: 'cd sub' }), call('Bash', { command: 'cd ..' })) : { content: '完成' }, { cwd: dir, cfg: { persistentShell: true } });
  assert.doesNotMatch(back.results[1].result, /终端已进入/, 'back at the root there is nothing to warn about');
});

test('official models may write up to their own limit instead of the gateway default', async () => {
  const { resolveRunCfg } = await import('../src/asapi/bridge.js');
  const { setBuiltinAuth } = await import('../src/builtin-models.js');
  const { createClient, chatCompletion } = await import('../src/model.js');
  setBuiltinAuth({ baseURL: 'https://api.cogniticteam.com', authToken: 'fixture' });
  try {
    const cfg = resolveRunCfg({ config: { model_source: 'official', application_mode: 'tocode', chat_model_config: { type: 'tora_official', credential_id: 'tora-official', model: 'deepseek-flash' } } }, null);
    let body; setModelFetcher(async (_url, init) => { body = JSON.parse(init.body); return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }); });
    await chatCompletion(createClient(cfg), { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(body.max_tokens, 16384);
    // The gateway's catalog decides. A long reply takes room from the history, but never more than 65,536.
    const { setBuiltinCatalog } = await import('../src/builtin-models.js');
    const session = { config: { model_source: 'official', application_mode: 'tocode', chat_model_config: { type: 'tora_official', credential_id: 'tora-official', model: 'deepseek-flash', parameters: { contextSize: 1048576 } } } };
    for (const maxOutput of [16384, 65536, 393216]) {
      setBuiltinCatalog([{ id: 'deepseek-flash', name: 'DeepSeek', provider: 'deepseek', context: 1048576, maxOutput, efforts: ['low', 'high'], modes: ['chat', 'work', 'tocode'], input_modalities: ['text'], enabled: true }]);
      const sized = resolveRunCfg(session, null);
      assert.equal(sized.maxTokens, maxOutput); assert.equal(sized.maxTokensBudget, 1048576 - Math.min(maxOutput, 65536) - 8192);
    }
  } finally { setModelFetcher(null); setBuiltinAuth({ baseURL: '', authToken: '' }); }
});

test('a response spent entirely on thinking is retried with less thinking, then none, then as before', async t => {
  const spent = () => ({ content: '', reasoning_content: '想'.repeat(50), finish_reason: 'length' });
  const result = await run(t, (_b, i) => i <= 2 ? spent() : i === 3 ? use(call('Glob', { pattern: '*' })) : { content: '完成' },
    { cwd: workspace(t), cfg: { ...officialRun, thinking: true, thinkingEffort: 'high' } });
  assert.equal(result.done.reason, 'completed');
  assert.deepEqual(result.requests.map(r => [r.thinking.type, r.reasoning_effort]), [['enabled', 'high'], ['enabled', 'low'], ['disabled', undefined], ['enabled', 'high']]);
  assert.match(result.requests[1].messages.at(-1).content, /思考阶段/);
});

test('a batch of reads larger than the context is cut short instead of being dropped unseen', async t => {
  const dir = workspace(t); for (let i = 1; i <= 26; i++) writeFileSync(join(dir, `${i}.md`), `第 ${i} 份：` + '会议内容。'.repeat(250));
  const seen = new Set(); let requests = 0;
  // Reads whatever it has not been shown yet, noting what it has, like a careful model would.
  const result = await run(t, b => { requests++;
    if (summaryCall(b)) return { content: String(b.messages[0].content).match(/已读：[\d,]+/g)?.join('\n') ?? '无' };
    for (const m of b.messages) if (m.role === 'tool') for (const hit of String(m.content).matchAll(/第 (\d+) 份：(?:会议内容。){20}/g)) seen.add(Number(hit[1]));
    const left = Array.from({ length: 26 }, (_, i) => i + 1).filter(i => !seen.has(i));
    return left.length ? { ...use(...left.map(i => call('Read', { path: `${i}.md` }))), content: `已读：${[...seen]}` } : { content: '全部读完' };
  }, { cwd: dir, cfg: { maxTokensBudget: 16000 } });
  assert.equal(result.done.reason, 'completed'); assert.ok(requests <= 16, `took ${requests} requests`);
  const reads = result.results.filter(r => r.ok).length; assert.equal(reads, 26, `each file is read once, not ${reads} times`);
  assert.match(result.results.find(r => !r.ok).result, /每批不超过 \d+ 项/);
  const roomy = await run(t, (_b, i) => i === 1 ? use(...Array.from({ length: 26 }, (_, k) => call('Read', { path: `${k + 1}.md` }))) : { content: '完成' }, { cwd: dir, cfg: { maxTokensBudget: 1000000 } });
  assert.ok(roomy.results.every(r => r.ok));
});

test('before earlier reads are pushed out, the model is asked for notes, and they outlive the reads', async t => {
  const dir = workspace(t); for (let i = 1; i <= 24; i++) writeFileSync(join(dir, `${i}.md`), `第 ${i} 份：结论 K${i * 37}。` + '会议内容。'.repeat(250));
  // Reads in order, writes down what it was shown only when asked, and starts over when it can no longer tell.
  let next = 1, requests = 0, asked = 0, lost = [];
  const result = await run(t, b => {
    requests++; if (summaryCall(b)) return { content: '无' };
    const all = b.messages.map(m => String(m.content)).join('\n');
    if (next > 24) { lost = Array.from({ length: 24 }, (_, i) => i + 1).filter(i => !all.includes(`K${i * 37}`)); return { content: '汇总完成' }; }
    const fresh = b.messages.slice(b.messages.findLastIndex(m => m.role === 'assistant') + 1).map(m => String(m.content)).join('\n');
    const notes = /先写下/.test(fresh); if (notes) asked++;
    const known = [...new Set(all.match(/K\d+/g) ?? [])].join('、');
    const calls = Array.from({ length: Math.min(4, 25 - next) }, () => call('Read', { path: `${next++}.md` }));
    return { ...use(...calls), content: notes ? `笔记：${known}` : '' };
  }, { cwd: dir, cfg: { maxTokensBudget: 16000 } });
  assert.equal(result.done.reason, 'completed'); assert.ok(asked >= 2, `asked ${asked} times`);
  assert.deepEqual(lost.filter(i => i <= 20), [], 'findings written down are still there at the end');
  assert.ok(requests <= 12, `took ${requests} requests`);
  const roomy = await run(t, (_b, i) => i === 1 ? use(call('Read', { path: '1.md' }), call('Read', { path: '2.md' })) : { content: '完成' }, { cwd: dir, cfg: { maxTokensBudget: 1000000 } });
  assert.ok(roomy.results.every(r => !/先写下/.test(r.result)), 'nothing is said while there is room');
});

test('official models: a reply stopped because the allowance ran out is final, keeps its text and runs nothing', async t => {
  let requests = 0;
  const frames = [{ choices: [{ index: 0, delta: { content: '写到一半' } }] }, { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'Write', arguments: '{"path":"a.txt","content":"x"}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'length' }], covey_stop: { code: 'model_pool_exhausted', detail: '5 小时额度不足，将从 12月24日 14:00（北京时间）起逐步恢复，也可以升级套餐' } }];
  const { chatCompletion, createClient } = await import('../src/model.js');
  setModelFetcher(async () => { requests++; return new Response(frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }); });
  t.after(() => setModelFetcher(null));
  let text = '';
  await assert.rejects(chatCompletion(createClient({ baseURL: 'https://x.test/v1', apiKey: 'k', model: 'm' }), { messages: [{ role: 'user', content: 'x' }], onDelta: d => { text += d; } }),
    error => error.code === 'model_pool_exhausted' && /将从 12月24日 14:00/.test(error.message) && !error.refused);
  assert.equal(text, '写到一半'); assert.equal(requests, 1);
});
