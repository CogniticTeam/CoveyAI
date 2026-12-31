// Long conversations and long tasks: the limits of Covey's own service, replies that break off, and what is left at the last step.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-long-'));
process.env.TORA_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { countedBytes, limitPictures } = await import('../src/harness/official-limits.js');
const { setBuiltinContextLimit, builtinContextLimit } = await import('../src/builtin-models.js');
const { taskCreate, taskUpdate } = await import('../src/tools/tasks.js');
const { forgetReplyTaskState } = await import('../src/reply-task-fetch.js');

const cwd = realpathSync(mkdtempSync(join(home, 'work-')));
writeFileSync(join(cwd, 'a.txt'), 'a\n');
const call = (name, args = {}, id = `c${Math.random()}`) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const use = (...tool_calls) => ({ content: '', tool_calls });
const official = { provider: 'tochat-official', tochatMode: 'work', model: 'deepseek-flash', tochatMessageId: 'reply-fixture', backgroundReplies: false, maxTokensBudget: 900000 };
async function run(respond, { messages = [{ role: 'user', content: '完成任务' }], cfg = {}, ...opts } = {}) {
  const requests = [], events = [];
  setModelFetcher(async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null; if (body) requests.push(body);
    const answer = await respond(body, requests.length, url, init);
    return answer instanceof Response ? answer : Response.json({ choices: [{ message: { role: 'assistant', content: '', ...answer } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  });
  try {
    for await (const e of runAgent({ desktopHarness: true, permissionMode: 'bypass', cwd, ...opts, messages,
      cfg: { baseURL: 'https://long.invalid/v1', apiKey: 'fixture', model: 'fixture', thinking: false, hooksEnabled: false, injectProjectContext: false, checkpointEnabled: false, shellSandbox: false, persistentShell: false, mcpServers: {}, completionCheck: false, ...cfg } })) events.push(e);
  } finally { setModelFetcher(null); }
  return { requests, events, messages, done: events.find(e => e.type === 'done') };
}
/** The checks of the live gateway (validateToChatBody and the plan limit), as far as they matter here. */
const gateway = (limit, answer) => (body, n) => {
  if (body.messages.length > 1000) return Response.json({ detail: '模型或消息格式无效' }, { status: 400 });
  let pictures = 0;
  const json = JSON.stringify({ messages: body.messages, tools: body.tools }, (k, v) => k === 'image_url' ? (pictures++, { url: '[image]' }) : v);
  if (pictures > 20) return Response.json({ detail: '单次最多20张图片' }, { status: 400 });
  if (Buffer.byteLength(json) + 32768 * pictures + 128 * body.messages.length + 512 > limit * 4) return Response.json({ code: 'context_limit', detail: '对话内容超出当前套餐的上下文长度，请新建对话或升级套餐', limit }, { status: 413 });
  return answer(body, n);
};
const chat = (turns, size) => Array.from({ length: turns }, (_, i) => [{ role: 'user', content: `问题 ${i}` }, { role: 'assistant', content: `const value_${i} = "x";\n`.repeat(size) }]).flat();

test('a conversation that outgrew the plan makes room, whether the limit was known before or is learned from the refusal', async () => {
  for (const known of [131072, 0]) {
    setBuiltinContextLimit(known);
    const messages = [...chat(60, 500), { role: 'user', content: '最后的要求：只改 a.txt' }];
    const { done, requests } = await run(gateway(131072, () => ({ content: '好了' })), { messages, cfg: official });
    assert.equal(done.reason, 'completed', done.error);
    assert.equal(requests.length, known ? 1 : 2);
    assert.equal(builtinContextLimit(), 131072);
    assert.match(JSON.stringify(requests.at(-1).messages), /最后的要求：只改 a\.txt/);
  }
  setBuiltinContextLimit(0);
});

test('on a small plan a big batch of reading is taken in parts, and the model is told to write down what it needs', async () => {
  setBuiltinContextLimit(32768);
  for (let i = 1; i <= 24; i++) writeFileSync(join(cwd, `big-${i}.txt`), `第 ${i} 份\n` + `${'内容'.repeat(60)}\n`.repeat(24));
  const { done, events } = await run(gateway(32768, (_b, n) => n === 1 ? use(...Array.from({ length: 24 }, (_, i) => call('Read', { path: `big-${i + 1}.txt` }))) : { content: '完成' }), { cfg: official });
  assert.equal(done.reason, 'completed', done.error); assert.equal(done.metrics.contextRetries, 0);
  assert.ok(events.some(e => e.type === 'tool-result' && e.meta?.failure?.kind === 'batch-limit'));
  setBuiltinContextLimit(0);
});

test('what cannot be made smaller is refused in the words of the service', async () => {
  const { done } = await run(gateway(2048, () => ({ content: 'x' })), { cfg: official });
  assert.equal(done.reason, 'error'); assert.match(done.error, /升级套餐/);
  setBuiltinContextLimit(0);
});

test('a thousand short messages are folded once and the newest stay word for word', async () => {
  const messages = [...chat(520, 1), { role: 'user', content: '继续' }];
  const first = await run(gateway(1048576, () => ({ content: '好的' })), { messages, cfg: official });
  assert.equal(first.done.reason, 'completed', first.done.error);
  assert.ok(first.requests[0].messages.length < 450);
  assert.match(JSON.stringify(first.requests[0].messages), /问题 519/); assert.match(JSON.stringify(first.requests[0].messages), /问题 0/);
  const own = await run(() => ({ content: '好的' }), { messages: [...chat(520, 1), { role: 'user', content: '继续' }], cfg: { maxTokensBudget: 900000 } });
  assert.ok(own.requests[0].messages.length > 1000, 'other services have no such limit');
});

test('old pictures make way in groups, new ones stay', () => {
  const picture = n => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${n}` } });
  const history = n => Array.from({ length: n }, (_, i) => ({ role: 'user', content: [{ type: 'text', text: `${i}` }, picture(i)] }));
  const kept = n => limitPictures(history(n)).flatMap(m => m.content.filter(p => p.type === 'image_url').map(p => Number(p.image_url.url.split(',')[1])));
  assert.equal(kept(20).length, 20); assert.equal(kept(21)[0], 4); assert.equal(kept(24)[0], 4); assert.equal(kept(25)[0], 8); assert.equal(kept(24).at(-1), 23);
  assert.equal(countedBytes(history(2)) - countedBytes(history(1)) > 32768, true);
});

const stream = text => new Response(text, { headers: { 'content-type': 'text/event-stream' } });
test('an official reply that broke off at the service is taken up again; one stopped elsewhere, or of another service, is not', async () => {
  const background = { ...official, backgroundReplies: true, baseURL: 'https://covey.test/tochat/v1' };
  const broken = state => (body, n, url) => {
    if (!body) return new Response('{}');
    assert.ok(url.endsWith('/tasks'));
    return n === 1 ? stream(`id: 1\ndata: ${JSON.stringify({ choices: [{ delta: { content: '第一段。' } }] })}\n\nevent: done\ndata: ${JSON.stringify({ state })}\n\n`)
      : stream(`id: 1\ndata: ${JSON.stringify({ choices: [{ delta: { content: '第二段。' }, finish_reason: 'stop' }] })}\n\nid: 2\ndata: [DONE]\n\nevent: done\ndata: {"state":"completed"}\n\n`);
  };
  forgetReplyTaskState();
  const again = await run(broken('failed'), { cfg: background });
  assert.equal(again.done.reason, 'completed', again.done.error); assert.equal(again.requests.length, 2);
  assert.equal(again.requests[1].messages.at(-2).content, '第一段。'); assert.match(again.requests[1].messages.at(-1).content, /从断开处接着写/);
  assert.equal(again.events.filter(e => e.type === 'text-delta').map(e => e.text).join(''), '第一段。第二段。');
  const stopped = await run(broken('stopped'), { cfg: background });
  assert.equal(stopped.done.reason, 'error'); assert.equal(stopped.requests.length, 1);
  let sent = 0;
  const always = await run((body, _n, url) => { if (!body) return new Response('{}'); sent++; return stream('event: done\ndata: {"state":"failed"}\n\n'); }, { cfg: background });
  assert.equal(always.done.reason, 'error'); assert.equal(sent, 3, 'not for ever');
});

test('a sub-agent and an unattended run use their last step to say what they found; a watched one goes on as before', async () => {
  const endless = body => /这是最后一步/.test(JSON.stringify(body.messages.at(-1))) ? { content: '找到两处，第三处没有核实。', tool_calls: [call('Read', { path: 'a.txt' })] } : use(call('Glob', { pattern: `*${Math.random()}` }));
  const night = await run(endless, { cfg: { maxTurns: 5, unattended: true } });
  assert.equal(night.done.reason, 'max-turns'); assert.equal(night.requests.length, 5);
  assert.deepEqual([night.messages.at(-1).content, night.messages.at(-1).tool_calls], ['找到两处，第三处没有核实。', undefined]);
  assert.equal((await run(endless, { cfg: { maxTurns: 5 } })).messages.at(-1).role, 'tool');
  const parent = await run(body => JSON.stringify(body.messages[1]).includes('CHILD') ? endless(body) : body.messages.some(m => m.role === 'tool') ? { content: '完成' } : use(call('Subagent', { prompt: 'CHILD', role: 'explorer' })), { cfg: { maxTurns: 6 } });
  assert.match(parent.events.find(e => e.type === 'tool-result' && e.name === 'Subagent').result, /达到轮次上限[\s\S]*找到两处，第三处没有核实/);
});

test('a plan is made and moved on in one call each', async () => {
  const state = {}, ctx = { sessionState: { read: () => state, write: patch => Object.assign(state, patch) } };
  const made = await taskCreate.execute({ tasks: [{ subject: '一' }, { subject: '二', description: 'd' }, { subject: '三' }] }, ctx);
  assert.equal(made.split('\n').length, 3); assert.match(made, /^已创建 #T1：一（共 3 条任务）。$/m);
  assert.match(await taskCreate.execute({ subject: '四' }, ctx), /^已创建 #T4：四（共 4 条任务）。$/);
  assert.equal((await taskCreate.execute({ tasks: [{ subject: '五' }, { subject: ' ' }] }, ctx)).ok, false); assert.equal(state.tasks_context.tasks.length, 4);
  await taskUpdate.execute({ updates: [{ taskId: 'T1', state: 'completed' }, { taskId: 'T2', state: 'in_progress' }] }, ctx);
  assert.deepEqual(state.tasks_context.tasks.map(t => t.state), ['completed', 'in_progress', 'pending', 'pending']);
  const partly = await taskUpdate.execute({ updates: [{ taskId: 'T2', state: 'completed' }, { taskId: 'T9', state: 'completed' }, { taskId: 'T3', state: 'completed' }] }, ctx);
  assert.equal(partly.ok, false); assert.match(partly.text, /已更新 #T2[\s\S]*没有任务 T9[\s\S]*后面 1 条没有处理/);
});

test('found in real runs: a check that only started has not passed, and running the project counts as looking', async () => {
  writeFileSync(join(cwd, 'package.json'), '{"type":"module","scripts":{"test":"node --test","smoke":"node -e 1"}}');
  const quiet = { cfg: { completionCheck: true, cfg: {} }, sessionId: 'long-checks' };
  const started = await run((_b, n) => n === 1 ? use(call('Bash', { command: 'npm test', background: true })) : { content: '好' }, quiet);
  assert.doesNotMatch(started.events.find(e => e.type === 'tool-result').result, /已通过/);
  const edit = command => run((_b, n) => n === 1 ? use(call('Write', { path: 'main.mjs', content: `export const a = ${Math.random()};\n` })) : n === 2 && command ? use(call('Bash', { command })) : { content: '改好了。' }, quiet);
  assert.equal((await edit('npm run smoke')).done.metrics.completionChecks, 0);
  assert.equal((await edit('')).done.metrics.completionChecks, 1);
  const moved = await run((_b, n) => n === 1 ? use(call('Bash', { command: 'mkdir -p deep && cd deep' })) : { content: '好' }, { cfg: { persistentShell: true } });
  assert.ok(moved.events.find(e => e.type === 'tool-result').result.includes(`cd '${cwd}'`));
});

test('found in real runs: a comment in a command is a comment in the lasting shell too', async () => {
  const { events } = await run((_b, n) => n === 1 ? use(call('Bash', { command: "set -e\n# don't stop here: T01, T06\necho one # two\nset +e" }), call('Bash', { command: 'echo "a # b"' })) : { content: '好' }, { cfg: { persistentShell: true } });
  const [first, second] = events.filter(e => e.type === 'tool-result').map(e => e.result);
  // An interactive bash, the default on Linux, also repeats the lines it reads; zsh does not.
  assert.match(first, /^exit_code: 0\n(?:[^]*\n)?one\s*$/); assert.doesNotMatch(first, /not found|unmatched|unexpected/i); assert.match(second, /a # b/);
});

test('a plan is kept without asking; the person\'s own rules and read-only modes still hold', async () => {
  const { decidePermission } = await import('../src/harness/permission-policy.js');
  const decide = (mode, tool = 'TaskUpdate', rules = []) => decidePermission(mode, tool, { taskId: 'T1' }, rules, { desktopApprovals: true }).behavior;
  assert.deepEqual([decide('default'), decide('default', 'TaskCreate'), decide('explore'), decide('dont_ask')], ['allow', 'allow', 'deny', 'deny']);
  for (const behavior of ['ask', 'deny']) assert.equal(decide('default', 'TaskCreate', [{ tool_name: 'TaskCreate', rule_content: '', behavior }]), behavior);
  assert.equal(decidePermission('default', 'Write', { path: 'a.txt' }, [], { desktopApprovals: true }).behavior, 'ask');
});

test('past the step limit a run goes on only while its plan moves, three shares at most', async () => {
  const channel = () => { const state = {}; return { read: () => state, write: patch => Object.assign(state, patch) }; };
  /** 5 steps a share; `every` says how many steps one task of the plan takes. */
  const work = (count, every, extra = {}) => { let done = 0; return run((body, n) => {
    if (/这是最后一步/.test(JSON.stringify(body.messages.at(-1)))) return { content: '先到这里。' };
    if (n === 1) return count ? use(call('TaskCreate', { tasks: Array.from({ length: count }, (_, i) => ({ subject: `第 ${i}` })) })) : use(call('Glob', { pattern: 'x' }));
    if (done >= count && count) return { content: '全部完成。' };
    return n % every === 0 ? use(call('TaskUpdate', { updates: [{ taskId: `T${++done}`, state: 'completed' }] })) : use(call('Glob', { pattern: `*${n}` }));
  }, { sessionState: channel(), cfg: { maxTurns: 5, completionCheck: true, ...extra } }); };
  const steps = async (...args) => { const { done } = await work(...args); return [done.reason, done.metrics.actionTurns]; };
  assert.deepEqual(await steps(4, 3), ['completed', 13]);
  assert.deepEqual(await steps(30, 2), ['max-turns', 15]);
  assert.deepEqual(await steps(30, 100), ['max-turns', 5], 'a plan that stands still');
  assert.deepEqual(await steps(0, 100), ['max-turns', 5], 'no plan');
  assert.deepEqual(await steps(30, 2, { unattended: true }), ['max-turns', 15]);
});

test('a reply of a connected model that breaks off is taken up from its text, a few times, and never after a stop or a real error', async () => {
  const piece = value => new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
  const cut = (events, how = 'lost') => new Response(new ReadableStream({ async start(c) {
    for (const event of events) c.enqueue(piece(event));
    await new Promise(done => setTimeout(done, 5));
    if (how === 'lost') c.error(Object.assign(new TypeError('terminated'), { cause: { code: 'ECONNRESET' } })); else c.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
  const text = content => ({ choices: [{ delta: { content } }] });
  const half = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'Write', arguments: '{"path":"never.txt","con' } }] } }] };
  const quick = { resumeWaitMs: 1 };
  const once = await run((_b, n) => n === 1 ? use(call('Bash', { command: 'echo x >> once.txt' })) : n === 2 ? cut([text('前半。'), half]) : { content: '后半。' }, { cfg: quick });
  assert.equal(once.done.reason, 'completed', once.done.error); assert.equal(once.requests.length, 3);
  assert.equal(once.requests[2].messages.at(-2).content, '前半。'); assert.match(once.requests[2].messages.at(-1).content, /从断开处接着写/);
  assert.equal(once.events.filter(e => e.type === 'tool-start').length, 1, 'neither the finished call nor the broken one runs again');
  assert.equal(once.events.filter(e => e.type === 'model-retry' && e.broken).length, 1);
  const always = await run(() => cut([text('又断。')]), { cfg: quick });
  assert.equal(always.done.reason, 'error'); assert.equal(always.requests.length, 4); assert.equal(always.messages.at(-1).harness_cut_off, true);
  assert.equal((await run(() => cut([text('断。')]), { cfg: { ...quick, modelRetries: 0 } })).requests.length, 1, 'can be switched off');
  for (const error of [{ code: 'insufficient_quota', message: 'You exceeded your current quota' }, { type: 'authentication_error', message: 'invalid x-api-key' }, { code: 'content_filter', message: 'blocked by safety policy' }, { message: '余额不足，请充值' }]) {
    assert.equal((await run(() => cut([text('说到一半'), { error }], 'end'), { cfg: quick })).requests.length, 1, error.message);
  }
  assert.equal((await run((_b, n) => n === 1 ? cut([text('一'), { error: { type: 'overloaded_error', message: 'Overloaded' } }], 'end') : { content: '二' }, { cfg: quick })).done.reason, 'completed');
  const stop = new AbortController();
  const stopped = await run(() => { setTimeout(() => stop.abort(), 30); return cut([text('停')]); }, { cfg: { resumeWaitMs: 5000 }, signal: stop.signal });
  assert.equal(stopped.done.reason, 'aborted'); assert.equal(stopped.requests.length, 1);
  // Closing without an end mark is a break only where the end has been marked before.
  const model = { ...quick, model: 'marks-its-end' }, end = { choices: [{ delta: {}, finish_reason: 'stop' }] };
  assert.equal((await run(() => cut([text('没有结束标记')], 'end'), { cfg: model })).done.reason, 'completed');
  await run(() => cut([text('完整'), end], 'end'), { cfg: model });
  const silent = await run((_b, n) => n === 1 ? cut([text('甲')], 'end') : cut([text('乙'), end], 'end'), { cfg: model });
  assert.equal(silent.requests.length, 2); assert.equal(silent.events.filter(e => e.type === 'text-delta').map(e => e.text).join(''), '甲乙');
});

test('the other protocols report a broken stream the same way', async () => {
  const stream = events => new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  const cases = {
    anthropic_messages: [[{ type: 'message_start', message: { usage: {} } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '前半。' } }],
      [{ type: 'message_start', message: { usage: {} } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '后半。' } }, { type: 'message_stop' }]],
    openai_responses: [[{ type: 'response.output_text.delta', delta: '前半。' }], [{ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '后半。' }] }] } }]],
    gemini_generate: [[{ candidates: [{ content: { parts: [{ text: '前半。' }] } }] }], [{ candidates: [{ content: { parts: [{ text: '后半。' }] }, finishReason: 'STOP' }] }]],
  };
  for (const [protocol, [broken, good]] of Object.entries(cases)) {
    const { done, requests, events } = await run((_b, n) => stream(n === 1 ? broken : good), { cfg: { protocol, resumeWaitMs: 1 } });
    assert.equal(done.reason, 'completed', `${protocol}: ${done.error}`); assert.equal(requests.length, 2, protocol);
    assert.equal(events.filter(e => e.type === 'text-delta').map(e => e.text).join(''), '前半。后半。', protocol);
  }
});
