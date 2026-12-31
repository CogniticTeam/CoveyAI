// Context size from reported usage, project conventions, silent models and the cache key.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-upkeep-'));
process.env.TORA_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { runAgent } = await import('../src/agent.js');
const { createContextSize, forgetContextSizes } = await import('../src/harness/context-size.js');
const { loadProjectInstructions } = await import('../src/prompt.js');
const { estimateTokens } = await import('../src/context.js');
const { promptCacheKeyFor } = await import('../src/model.js');
const { replyTaskFetch, forgetReplyTaskState } = await import('../src/reply-task-fetch.js');
const { setModelFetcher } = await import('../src/model-transport.js');

const cfg = { baseURL: 'https://upkeep.invalid/v1', apiKey: 'fixture', model: 'fixture', hooksEnabled: false, checkpointEnabled: false, injectProjectContext: false,
  shellSandbox: false, persistentShell: false, permissionRules: [], mcpServers: {}, maxTokensBudget: 24000, modelRetries: 0, completionCheck: false };
const encode = text => new TextEncoder().encode(text);
const chunk = value => encode(`data: ${JSON.stringify(value)}\n\n`);
const answer = (delta, usage) => new Response(new ReadableStream({ start(c) {
  c.enqueue(chunk({ choices: [{ delta, finish_reason: 'stop' }], ...(usage ? { usage } : {}) })); c.enqueue(encode('data: [DONE]\n\n')); c.close();
} }), { headers: { 'content-type': 'text/event-stream' } });
async function run(fetcher, opts = {}) {
  setModelFetcher(fetcher);
  const events = [], messages = opts.messages ?? [{ role: 'user', content: '开始' }];
  try { for await (const event of runAgent({ cwd: null, desktopHarness: true, permissionMode: 'bypass', ...opts, cfg: { ...cfg, ...opts.cfg }, messages })) events.push(event); }
  finally { setModelFetcher(null); }
  return { events, messages, done: events.find(e => e.type === 'done') };
}

test('the reported size is the base, only what was added since is estimated', () => {
  forgetContextSizes();
  const size = createContextSize({ sessionId: 's', model: 'm' });
  assert.equal(size.size(1000), 1000);
  size.observe(1000, { prompt_tokens: 700 });
  assert.equal(size.size(1200), 900);
  assert.equal(size.size(500), 350);
  for (const value of [1200, 1000, 500]) assert.equal(size.estimateFor(size.size(value)), value);
  assert.equal(createContextSize({ sessionId: 's', model: 'm' }).size(1000), 700, 'kept for the next question');
  assert.equal(createContextSize({ sessionId: 's', model: 'other' }).size(1000), 1000);
  for (const usage of [null, {}, { prompt_tokens: 0 }, { prompt_tokens: 90000 }, { prompt_tokens: 20 }, { prompt_tokens: 600, cached_tokens: 900 }]) size.observe(1000, usage);
  assert.equal(size.size(1000), 700, 'reports that make no sense are left out');
  size.distrust(); size.observe(1000, { prompt_tokens: 700 });
  assert.equal(size.size(1000), 1000);
  const official = createContextSize({ model: 'm', neverSmaller: true });
  official.observe(1000, { prompt_tokens: 700 }); assert.equal(official.size(1000), 1000);
  official.observe(1000, { prompt_tokens: 1300 }); assert.equal(official.size(1000), 1300);
});

test('a conversation the provider counts as small is not compacted early, one it counts as large is compacted in time', async () => {
  const history = () => [{ role: 'user', content: '目标' }, ...Array.from({ length: 20 }, (_, i) => [{ role: 'user', content: `问题 ${i}` }, { role: 'assistant', content: '回答内容'.repeat(200) }]).flat(), { role: 'user', content: '继续' }];
  const cwd = join(home, 'work'); mkdirSync(cwd);
  for (const name of ['1.txt', '2.txt']) writeFileSync(join(cwd, name), ('结果'.repeat(50) + '\n').repeat(40));
  const compactions = async (factor, maxTokensBudget) => {
    forgetContextSizes();
    let n = 0;
    const { events, done } = await run(async (_url, init) => {
      if (/压缩为一份/.test(init.body)) return answer({ content: '纪要' });
      n++;
      const usage = factor ? { prompt_tokens: Math.round(estimateTokens(init.body) * factor), completion_tokens: 5 } : undefined;
      return n < 3 ? answer({ tool_calls: [{ index: 0, id: `c${n}`, function: { name: 'Read', arguments: JSON.stringify({ path: `${n}.txt` }) } }] }, usage) : answer({ content: '完成' }, usage);
    }, { messages: history(), cwd, cfg: { maxTokensBudget, toolOutputLimit: 100000 } });
    assert.equal(done.reason, 'completed', done.error);
    return events.filter(e => e.type === 'compact').length;
  };
  forgetContextSizes(); // the size of the first request decides where the limits of this test lie
  const probe = { size: (await run(async () => answer({ content: 'ok' }), { messages: history(), cwd, cfg: { maxTokensBudget: 1e6 } })).done.metrics.peakRequestTokens };
  const tight = probe.size + 2500;
  assert.ok(await compactions(null, tight) > 0, 'by the estimate alone it is too full');
  assert.equal(await compactions(0.6, tight), 0, 'the provider says there is room');
  const wide = probe.size + 12000;
  assert.equal(await compactions(null, wide), 0);
  assert.ok(await compactions(1.6, wide) > 0, 'the provider says it is nearly full');
});

test('project conventions: 36 KB together, a share of a small context, and a note where something is missing', () => {
  const root = join(home, 'project'), sub = join(root, 'pkg');
  mkdirSync(join(root, '.git'), { recursive: true }); mkdirSync(sub);
  const lines = n => Array.from({ length: n }, (_, i) => `- rule ${i + 1}: keep it short and clear`).join('\n');
  writeFileSync(join(root, 'AGENTS.md'), lines(700)); // about 26 KB, 6,000 characters before
  const whole = loadProjectInstructions(root, { contextTokens: 200000 });
  assert.equal(whole.truncated, false); assert.match(whole.text, /rule 700:/); assert.doesNotMatch(whole.text, /Covey：/);
  const small = loadProjectInstructions(root, { contextTokens: 12000 });
  assert.ok(estimateTokens(small.sources[0].text) <= 3000);
  const from = Number(/从第 (\d+) 行起没有显示/.exec(small.text)[1]);
  assert.match(small.sources[0].text.trimEnd().split('\n').at(-1), new RegExp(`rule ${from - 1}:`));
  writeFileSync(join(sub, 'AGENTS.md'), '约定。'.repeat(20000));
  const both = loadProjectInstructions(sub, { contextTokens: 1e6 });
  assert.ok(both.sources.reduce((sum, s) => sum + Buffer.byteLength(s.text), 0) <= 36 * 1024);
  assert.equal(both.sources.at(-1).file, 'AGENTS.md', 'the nearer file goes first');
  assert.match(both.text, /还有约定文件因篇幅没有显示：.*AGENTS\.md|较长，这里只有开头/);
});

const until = async check => { for (let i = 0; i < 400 && !check(); i++) await new Promise(done => setTimeout(done, 5)); };
const hanging = (first = '', { ping = 0 } = {}) => (_url, init) => new Response(new ReadableStream({ start(c) {
  if (first) c.enqueue(chunk({ choices: [{ delta: { content: first } }] }));
  const timer = ping && setInterval(() => { try { c.enqueue(encode(': alive\n\n')); } catch { clearInterval(timer); } }, ping);
  init.signal.addEventListener('abort', () => { clearInterval(timer); try { c.error(new Error('gone')); } catch { /* over */ } });
} }), { headers: { 'content-type': 'text/event-stream' } });

test('a silent model: the person is told, a dead connection is taken up once more, what was written stays', async () => {
  let sent = 0;
  const { events, messages, done } = await run(async (...a) => { sent++; return hanging('写到一半')(...a); }, { cfg: { modelRetries: 3, resumeWaitMs: 1, quietClock: { tickMs: 10, noticeMs: 40, limitMs: 150 } } });
  assert.equal(done.reason, 'error'); assert.equal(done.code, 'MODEL_SILENT'); assert.equal(sent, 2);
  assert.equal(events.filter(e => e.type === 'model-quiet' && e.quietMs).length, 2);
  assert.deepEqual([messages.at(-1).content, messages.at(-1).harness_cut_off], ['写到一半', true]);
});

test('signs of life keep a long thought going, and new content takes the notice back', async () => {
  let release;
  const { events, done } = await run(async (_u, init) => {
    const slow = new ReadableStream({ start(c) {
      const timer = setInterval(() => c.enqueue(encode(': thinking\n\n')), 10);
      release = setTimeout(() => { clearInterval(timer); c.enqueue(chunk({ choices: [{ delta: { content: '想好了' }, finish_reason: 'stop' }] })); setTimeout(() => { c.enqueue(encode('data: [DONE]\n\n')); c.close(); }, 30); }, 400);
      init.signal.addEventListener('abort', () => { clearInterval(timer); clearTimeout(release); c.error(new Error('gone')); });
    } });
    return new Response(slow, { headers: { 'content-type': 'text/event-stream' } });
  }, { cfg: { quietClock: { tickMs: 10, noticeMs: 60, limitMs: 200 } } });
  assert.equal(done.reason, 'completed', done.error);
  assert.deepEqual(events.filter(e => e.type === 'model-quiet').map(e => e.quietMs !== null), [true, false]);
});

test('stopping by hand still counts as stopped, and before any answer too', async () => {
  const stop = new AbortController(); let asked = false;
  const running = run((_u, init) => { asked = true; return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('gone')))); }, { signal: stop.signal });
  await until(() => asked); stop.abort();
  assert.equal((await running).done.reason, 'aborted');
  const silent = await run((_u, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('gone')))), { cfg: { quietClock: { tickMs: 10, noticeMs: 30, limitMs: 60 } } });
  assert.equal(silent.done.code, 'MODEL_SILENT');
});

test('an official reply whose connection goes dead is read on over a new one, without a second request', async () => {
  forgetReplyTaskState();
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push([options.method ?? 'GET', url.split('/v1')[1]]);
    if (url.endsWith('/tasks')) return new Response(new ReadableStream({ start(c) { c.enqueue(encode('id: 1\ndata: {"n":1}\n\n')); } }), { headers: { 'content-type': 'text/event-stream' } }); // never ends, ignores the signal
    if (url.includes('/events')) return new Response('id: 2\ndata: {"n":2}\n\nid: 3\ndata: [DONE]\n\nevent: done\ndata: {"state":"completed"}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    return new Response('{}');
  };
  const response = await replyTaskFetch(fetcher, 'https://covey.test/tochat/v1', { method: 'POST', headers: { 'x-tochat-request-id': 'task-dead-1' }, body: '{}' }, { quietMs: 40, tickMs: 10, wait: async () => {} });
  assert.equal(await response.text(), 'data: {"n":1}\n\ndata: {"n":2}\n\ndata: [DONE]\n\n');
  assert.deepEqual(calls.slice(0, 2), [['POST', '/tasks'], ['GET', '/tasks/task-dead-1/events?after=1']]);
  assert.equal(calls.some(([, path]) => path.endsWith('/stop')), false);
});

test('the cache key goes to OpenAI and the ChatGPT plan only, is stable and says nothing', async () => {
  const openai = { provider: 'openai_compatible', baseURL: 'https://api.openai.com/v1' };
  const key = promptCacheKeyFor(openai, 'session-1');
  assert.match(key, /^[0-9a-f]{32}$/); assert.equal(key, promptCacheKeyFor(openai, 'session-1'));
  assert.notEqual(key, promptCacheKeyFor(openai, 'session-2')); assert.notEqual(key, promptCacheKeyFor(openai, 'session-1', 'sub-agent'));
  assert.ok(promptCacheKeyFor({ provider: 'codex_subscription', baseURL: 'x' }, 's') || promptCacheKeyFor({ provider: (await import('../src/codex-protocol.js')).CODEX_PROVIDER }, 's'));
  for (const baseURL of ['https://upkeep.invalid/v1', 'https://api.openai.com.evil.test/v1', 'http://localhost:11434/v1']) assert.equal(promptCacheKeyFor({ provider: 'openai_compatible', baseURL }, 's'), null);
  const bodies = [];
  for (const baseURL of [openai.baseURL, cfg.baseURL]) await run(async (_u, init) => { bodies.push(JSON.parse(init.body)); return answer({ content: 'ok' }); }, { sessionId: 'session-1', cfg: { baseURL } });
  assert.equal(bodies[0].prompt_cache_key, key); assert.equal('prompt_cache_key' in bodies[1], false);
});
