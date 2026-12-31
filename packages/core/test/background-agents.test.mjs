// Sub-agents that work while the main agent goes on: results, words to a running one, stopping, and what ends with the reply.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-agents-')));
process.env.TORA_HOME = join(home, 'data');
after(() => rmSync(home, { recursive: true, force: true }));
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { stopByPerson, workingIn, onAgentsChange } = await import('../src/harness/agents.js');
const { setBuiltinConcurrency } = await import('../src/builtin-models.js');

let serial = 0;
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `c${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const say = content => ({ content });
const textOf = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
const sleep = ms => new Promise(done => setTimeout(done, ms));
const idIn = body => /编号 (agent_\w+)/.exec(body.messages.map(textOf).join('\n'))?.[1];
const bg = (prompt, extra = {}) => ['Subagent', { name: prompt.slice(6), prompt, background: true, ...extra }];

async function run({ parent, child, cfg = {}, signal, onEvent, controls, files = {}, mode = 'auto' }) {
  const cwd = realpathSync(mkdtempSync(join(home, 'p-')));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(cwd, path), text);
  const requests = { parent: [], child: [] }, events = [];
  setModelFetcher(async (_url, init) => {
    const body = JSON.parse(init.body), who = textOf(body.messages.find(m => m.role === 'user')).startsWith('CHILD') ? 'child' : 'parent';
    requests[who].push(body);
    const message = await (who === 'child' ? child : parent)(body, requests[who].length, init);
    if (init.signal?.aborted) throw new Error('gone');
    return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }], usage: { prompt_tokens: 100, completion_tokens: 1 } });
  });
  const messages = [{ role: 'user', content: '做事' }];
  for await (const event of runAgent({ cfg: { baseURL: 'https://agents.invalid/v1', apiKey: 'fixture', model: 'fixture', thinking: false, hooksEnabled: false, checkpointEnabled: false, injectProjectContext: false, persistentShell: false, mcpServers: {}, maxTokensBudget: 60000, ...cfg },
    cwd, messages, permissionMode: mode, desktopHarness: true, sessionId: 'agents', signal, controls })) { events.push(event); onEvent?.(event); }
  setModelFetcher(null);
  return { cwd, requests, events, messages, done: events.find(e => e.type === 'done'), results: events.filter(e => e.type === 'tool-result').map(e => e.result) };
}

test('the main agent goes on while sub-agents work, hears of each result and collects them one by one', async () => {
  const order = [];
  const r = await run({
    parent: async (body, n) => {
      order.push(`main ${n}`);
      if (n === 1) return use(bg('CHILD fast'), bg('CHILD slow'));
      if (n === 2) return use(['Glob', { pattern: '*' }]); // its own work
      if (n === 3) return use(['SubagentControl', { action: 'wait' }]);
      if (n === 4) return use(['SubagentControl', { action: 'wait' }]);
      return say('两边都看过了');
    },
    child: async body => { const slow = textOf(body.messages.find(m => m.role === 'user')).includes('slow'); await sleep(slow ? 400 : 120); order.push(slow ? 'slow' : 'fast'); return say(slow ? '慢的结论' : '快的结论'); },
  });
  assert.equal(r.done.reason, 'completed', r.done.error);
  assert.ok(order.indexOf('main 3') < order.indexOf('fast'), order.join(', '));
  assert.match(r.results[0], /已在后台开始/);
  assert.match(r.results[3], /快的结论[\s\S]*其余：\n- agent_\w+「slow」（进行中/); assert.doesNotMatch(r.results[3], /慢的结论/);
  assert.match(r.results[4], /慢的结论/);
  assert.equal(r.done.totalUsage.prompt_tokens, 700, 'what they used counts');
  assert.ok(r.requests.parent[1].tools.some(t => t.function.name === 'SubagentControl')); assert.ok(!r.requests.parent[0].tools.some(t => t.function.name === 'SubagentControl'));
  assert.equal(workingIn('agents').length, 0);
});

test('a finished one is mentioned with the next tool result', async () => {
  const r = await run({ parent: async (_b, n) => n === 1 ? use(bg('CHILD a')) : n === 2 ? (await sleep(150), use(['Glob', { pattern: '*' }])) : n === 3 ? use(['SubagentControl', {}]) : say('好'), child: async () => say('结论甲') });
  assert.match(r.results[1], /子代理已有结果：agent_\w+「a」/); assert.match(r.results[2], /结论甲/);
});

test('the reply does not end while results are outstanding: it waits, hands them over and lets the model correct itself', async () => {
  const r = await run({ parent: (_b, n) => n === 1 ? use(bg('CHILD a'), bg('CHILD b')) : n === 2 ? say('都做完了') : say('更正：有一处问题'), child: async body => { await sleep(150); return say(`发现 ${textOf(body.messages.find(m => m.role === 'user')).slice(-1)}`); } });
  assert.equal(r.done.reason, 'completed'); assert.equal(r.requests.parent.length, 3);
  assert.match(textOf(r.requests.parent[2].messages.at(-1)), /还没有交回结果[\s\S]*发现 a[\s\S]*发现 b/);
});

test('a running sub-agent takes further instructions with its next step', async () => {
  let told = false;
  const r = await run({
    parent: async (body, n) => { if (n === 1) return use(bg('CHILD a')); if (n === 2) { await sleep(60); return use(['SubagentControl', { action: 'message', id: idIn(body), message: '也看一下日志' }]); } return n === 3 ? use(['SubagentControl', { id: idIn(body) }]) : say('好'); },
    child: async body => { told ||= textOf(body.messages.at(-1)).includes('也看一下日志'); if (told) return say('日志也看了'); await sleep(40); return use(['Glob', { pattern: `${Math.random()}` }]); },
  });
  assert.match(r.results[1], /已转告「a」/); assert.match(r.results[2], /日志也看了/);
});

test('one can be stopped by the main agent or by the person; the rest goes on', async () => {
  let stoppedAt = 0, changes = 0; const off = onAgentsChange(() => changes++);
  const r = await run({
    parent: async (body, n) => n === 1 ? use(bg('CHILD endless')) : n === 2 ? use(['SubagentControl', { action: 'stop', id: idIn(body) }], ['SubagentControl', { action: 'message', id: idIn(body), message: 'x' }]) : say('好'),
    child: (_b, _n, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => { stoppedAt++; reject(new Error('gone')); })),
  });
  assert.equal(r.done.reason, 'completed'); assert.equal(stoppedAt, 1);
  assert.match(r.results[1], /已停止「endless」/); assert.match(r.results[2], /已经结束，收不到/); assert.ok(changes >= 2); off();
  const byPerson = await run({
    parent: async (_b, n) => { if (n === 1) return use(bg('CHILD endless')); if (n === 2) { await sleep(50); await stopByPerson(workingIn('agents')[0]); return use(['SubagentControl', {}]); } return say('好'); },
    child: (_b, _n, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('gone')))),
  });
  assert.match(byPerson.results[1], /用户停止了子代理「endless」/); assert.equal(byPerson.done.reason, 'completed');
});

test('stopping the reply, or its end by an error, stops them all', async () => {
  let ended = 0; const stop = new AbortController();
  const endless = (_b, _n, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => { ended++; reject(new Error('gone')); }));
  const stopped = await run({ parent: async (_b, n) => { if (n === 1) return use(bg('CHILD a'), bg('CHILD b')); setTimeout(() => stop.abort(), 30); return use(['SubagentControl', { action: 'wait' }]); }, child: endless, signal: stop.signal });
  assert.equal(stopped.done.reason, 'aborted'); assert.equal(ended, 2); assert.equal(workingIn('agents').length, 0);
  const failed = await run({ parent: async (_b, n) => { if (n === 1) return use(bg('CHILD a')); await sleep(40); throw Object.assign(new Error('certificate'), { code: 'ERR_CERT_INVALID' }); }, child: endless });
  assert.equal(failed.done.reason, 'error'); assert.equal(ended, 3); assert.equal(workingIn('agents').length, 0);
});

test('official models: one place stays free for the main agent, the others wait their turn', async () => {
  setBuiltinConcurrency(3);
  let open = 0, peak = 0;
  const r = await run({ cfg: { provider: 'tochat-official', tochatMode: 'work', model: 'deepseek-flash', tochatMessageId: 'reply-agents', backgroundReplies: false },
    parent: (_b, n) => n === 1 ? use(...['a', 'b', 'c', 'd'].map(x => bg(`CHILD ${x}`))) : n === 2 ? use(['SubagentControl', { action: 'list' }]) : n === 3 ? use(['SubagentControl', { all: true }]) : say('好'),
    child: async () => { peak = Math.max(peak, ++open); await sleep(60); open--; return say('ok'); } });
  setBuiltinConcurrency();
  assert.equal(peak, 2); assert.equal(r.done.reason, 'completed', r.done.error); assert.match(r.results[4], /排队中/);
  assert.equal((r.results[5].match(/的结果：/g) ?? []).length, 4);
});

test('two that change the same file never overwrite each other, and in the background nobody writes into the project itself', async () => {
  const lines = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
  const ids = body => [...new Set(body.messages.map(textOf).join('\n').match(/chg_\w+/g))];
  const edit = (path, from, to) => use(['Edit', { path, old_string: from, new_string: to }]);
  const change = pairs => ({ files: { 'a.txt': lines },
    parent: (body, n) => n === 1 ? use(bg('CHILD x', { role: 'developer' }), bg('CHILD y', { role: 'developer' })) : n === 2 ? use(['SubagentControl', { all: true }]) : n === 3 ? use(['ApplyChanges', { id: ids(body)[0] }]) : n === 4 ? use(['ApplyChanges', { id: ids(body)[1] }]) : say('好'),
    child: body => { const [from, to] = pairs[textOf(body.messages.find(m => m.role === 'user')).at(-1)]; return body.messages.some(m => m.role === 'tool' && /已修改/.test(textOf(m))) ? say('改好了') : body.messages.some(m => m.role === 'tool') ? edit('a.txt', from, to) : use(['Read', { path: 'a.txt' }]); } });
  const apart = await run(change({ x: ['one', 'ONE'], y: ['seven', 'SEVEN'] }));
  assert.equal(readFileSync(join(apart.cwd, 'a.txt'), 'utf8'), lines.replace('one', 'ONE').replace('seven', 'SEVEN'), apart.results.join('\n'));
  const clash = await run(change({ x: ['four', 'FOUR x'], y: ['four', 'FOUR y'] }));
  assert.match(clash.results.at(-1), /没有写入任何文件/); assert.match(readFileSync(join(clash.cwd, 'a.txt'), 'utf8'), /FOUR [xy]/);
  const direct = await run({ mode: 'bypass', files: { 'a.txt': lines }, parent: (_b, n) => n === 1 ? use(bg('CHILD writes')) : say('好'), child: (_b, n) => n === 1 ? use(['Write', { path: 'a.txt', content: 'overwritten' }]) : say('没有写成') });
  assert.equal(readFileSync(join(direct.cwd, 'a.txt'), 'utf8'), lines); assert.equal(direct.done.reason, 'completed');
});

test('a word from the person while the reply waits for sub-agents is taken up at once', async () => {
  const added = [];
  const r = await run({ controls: { paused: () => null, takeMessages: () => added.splice(0) },
    parent: (body, n) => { if (n === 1) return use(bg('CHILD slow')); if (n === 2) { setTimeout(() => added.push({ message: { role: 'user', harness_steer: true, content: '先告诉我进度' }, block: {} }), 50); return say('等结果'); } return say(textOf(body.messages.at(-1)).includes('先告诉我进度') ? '还在进行' : '完成'); },
    child: async () => { await sleep(900); return say('慢结论'); } });
  assert.equal(r.done.reason, 'completed');
  assert.match(textOf(r.requests.parent[2].messages.at(-1)), /先告诉我进度/); assert.match(textOf(r.requests.parent[3].messages.at(-1)), /慢结论/);
});
