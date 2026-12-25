// Smart input (ghost text): prompt rules, output cleanup, and the local /chat/suggest route.
import { after, beforeEach, test } from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'tora-input-suggest-'));
process.env.TORA_HOME = home;
const rules = await import('../src/input-suggest-rules.js');
const { saveConfig } = await import('../src/config.js');
const { setBuiltinAuth } = await import('../src/builtin-models.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const { resetSuggestPause } = await import('../src/asapi/routes/suggest.js');
const server = await startASAPIServer({ port: 0 });
const base = 'http://127.0.0.1:' + server.address().port;

/** A fake upstream that records every request and answers with `reply(body, req)`. */
async function upstream(reply) {
  const seen = [];
  const srv = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ url: req.url, headers: req.headers, body });
    await reply(body, req, res);
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  return { origin: 'http://127.0.0.1:' + srv.address().port, seen, close: () => { srv.closeAllConnections?.(); return new Promise(resolve => srv.close(resolve)); } };
}
const sse = (res, text) => {
  res.setHeader('content-type', 'text/event-stream');
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  res.end('data: [DONE]\n\n');
};
const suggest = body => fetch(base + '/chat/suggest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());

after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => { resetSuggestPause(); setBuiltinAuth({ baseURL: '', authToken: '' }); saveConfig({ modelList: [] }); });

test('the server keeps a byte-for-byte copy of the rules', { skip: existsSync(new URL('../../auth-worker/live/', import.meta.url)) ? false : 'the hosted service is not in this repository' }, () => {
  const core = readFileSync(new URL('../src/input-suggest-rules.js', import.meta.url), 'utf8');
  const server = readFileSync(new URL('../../auth-worker/live/bundle/tora-input-suggest-rules.mjs', import.meta.url), 'utf8');
  assert.equal(server, core);
});

test('input is bounded and an empty box needs a finished reply to predict from', () => {
  assert.equal(rules.normalizeSuggestInput({ draft: '' }), null);
  assert.equal(rules.normalizeSuggestInput({ draft: '', turns: [{ role: 'user', text: '你好' }] }), null);
  const long = rules.normalizeSuggestInput({ draft: 'x'.repeat(5000), turns: Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'y'.repeat(3000), tools: ['Edit', 'Bash'] })), mode: 'nope', project: 'p'.repeat(500) });
  assert.equal(long.draft.length, rules.SUGGEST_LIMITS.draftChars);
  assert.equal(long.turns.length, rules.SUGGEST_LIMITS.turns);
  assert.ok(long.turns.every(turn => turn.text.length <= rules.SUGGEST_LIMITS.assistantChars + 1));
  assert.equal(long.mode, 'chat');
  assert.equal(long.project.length, rules.SUGGEST_LIMITS.projectChars);
  const messages = rules.suggestMessages(rules.normalizeSuggestInput({ draft: '检查一下', turns: [{ role: 'user', text: '修复登录' }, { role: 'assistant', text: '已修改 login.ts', tools: ['Edit'] }], mode: 'code', project: 'Covey' }));
  assert.equal(messages[0].content, rules.SUGGEST_SYSTEM_PROMPT);
  assert.match(messages[1].content, /<draft>检查一下<\/draft>/);
  assert.match(messages[1].content, /用过的工具：Edit/);
  assert.match(messages[1].content, /编程/);
});

test('cleanup keeps only the continuation, with natural spacing', () => {
  const input = draft => rules.normalizeSuggestInput({ draft, turns: [{ role: 'user', text: '改一下首页' }, { role: 'assistant', text: '好了' }] });
  assert.equal(rules.cleanSuggestion('当前页面的布局和交互体验，保持现有功能不变。', input('帮我优化一下')), '当前页面的布局和交互体验，保持现有功能不变。');
  assert.equal(rules.cleanSuggestion('帮我优化一下当前页面的布局', input('帮我优化一下')), '当前页面的布局');
  assert.equal(rules.cleanSuggestion('“刚才修改的代码是否存在错误”', input('检查一下')), '刚才修改的代码是否存在错误');
  assert.equal(rules.cleanSuggestion('补全：并运行相关测试', input('检查一下')), '并运行相关测试');
  // Seen with real DeepSeek output: the draft's last two characters repeated.
  assert.equal(rules.cleanSuggestion('一下改动有没有影响其他页面', input('检查一下')), '改动有没有影响其他页面');
  assert.equal(rules.cleanSuggestion('下午三点', input('明天下午')), '下午三点'.slice(2));
  assert.equal(rules.cleanSuggestion('the layout and tests', input('Please check')), ' the layout and tests');
  assert.equal(rules.cleanSuggestion(' the layout', input('Please check ')), 'the layout');
  assert.equal(rules.cleanSuggestion('   ', input('检查')), '');
  assert.equal(rules.cleanSuggestion('空字符串', input('检查一下')), '');
  assert.equal(rules.cleanSuggestion('```js\nconsole.log(1)\n```', input('检查一下')), '');
  assert.equal(rules.cleanSuggestion('第一句。\n\n第二段解释', input('检查一下')), '第一句。');
  assert.ok(rules.cleanSuggestion('很'.repeat(400), input('检查一下')).length <= rules.SUGGEST_LIMITS.outputChars);
});

test('a suggestion never adds a risky step the user did not ask for', () => {
  const plain = rules.normalizeSuggestInput({ draft: '修好了就', turns: [{ role: 'user', text: '修复登录' }, { role: 'assistant', text: '已修复' }] });
  assert.equal(rules.cleanSuggestion('直接部署到生产环境', plain), '');
  assert.equal(rules.cleanSuggestion('git push 到远程', plain), '');
  assert.equal(rules.cleanSuggestion('运行测试确认一下', plain), '运行测试确认一下');
  const asked = rules.normalizeSuggestInput({ draft: '测试通过后部署', turns: [{ role: 'user', text: '准备部署' }, { role: 'assistant', text: '好的' }] });
  assert.equal(rules.cleanSuggestion('到测试服务器', asked), '到测试服务器');
  assert.equal(rules.cleanSuggestion('并部署到 staging', asked), '并部署到 staging');
});

test('official model: one tool-free request to /tochat/suggest, cleaned answer', async () => {
  const cloud = await upstream((body, req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ suggestion: '刚才修改的代码是否存在错误，并运行相关测试。' })); });
  try {
    setBuiltinAuth({ baseURL: cloud.origin, authToken: 'session-fixture' });
    const result = await suggest({ draft: '检查一下', turns: [{ role: 'user', text: '修复登录' }, { role: 'assistant', text: '已修改', tools: ['Edit'] }], mode: 'code', project: 'Covey' });
    assert.deepEqual(result, { suggestion: '刚才修改的代码是否存在错误，并运行相关测试。', source: 'official' });
    assert.equal(cloud.seen.length, 1);
    const [call] = cloud.seen;
    assert.equal(call.url, '/tochat/suggest');
    assert.equal(call.headers.authorization, 'Bearer session-fixture');
    assert.equal(call.body.model, 'deepseek-flash');
    assert.equal(call.body.draft, '检查一下');
    assert.equal(call.body.tools, undefined);
    assert.equal(call.body.messages, undefined, 'the server builds the prompt, the client never sends one');
  } finally { await cloud.close(); }
});

test('without sign-in or official route, only a model the user configured is used, without tools', async () => {
  const own = await upstream((body, req, res) => sse(res, '并运行相关测试'));
  try {
    // No custom model in the request: nothing is sent anywhere.
    assert.deepEqual(await suggest({ draft: '检查一下', turns: [] }), { suggestion: '', source: null });
    // A model that is not configured is refused, never sent to a default endpoint.
    assert.deepEqual(await suggest({ draft: '检查一下', model: { model: 'unknown-model' } }), { suggestion: '', source: null });
    assert.equal(own.seen.length, 0);
    saveConfig({ modelList: [{ id: 'own', model: 'own-model', baseURL: own.origin + '/v1', apiKey: 'own-key', provider: 'custom', enabled: true }] });
    const result = await suggest({ draft: '检查一下', model: { model: 'own-model' } });
    assert.deepEqual(result, { suggestion: '并运行相关测试', source: 'custom' });
    assert.equal(own.seen.length, 1);
    const { body, headers } = own.seen[0];
    assert.equal(headers.authorization, 'Bearer own-key');
    assert.equal(body.model, 'own-model');
    assert.equal(body.tools, undefined);
    assert.equal(body.tool_choice, undefined);
    assert.equal(body.max_tokens, rules.SUGGEST_LIMITS.maxTokens);
    assert.equal(body.messages[0].content, rules.SUGGEST_SYSTEM_PROMPT);
  } finally { await own.close(); }
});

test('a missing official route pauses it and falls back; an aborted request stops upstream', async () => {
  const cloud = await upstream((body, req, res) => { res.statusCode = 404; res.end('{}'); });
  let upstreamClosed = false;
  const own = await upstream((body, req, res) => {
    if (body.messages[1].content.includes('慢')) { res.on('close', () => { upstreamClosed = true; }); return; }
    sse(res, '的布局');
  });
  try {
    setBuiltinAuth({ baseURL: cloud.origin, authToken: 'session-fixture' });
    saveConfig({ modelList: [{ id: 'own', model: 'own-model', baseURL: own.origin + '/v1', apiKey: 'own-key', provider: 'custom', enabled: true }] });
    assert.equal((await suggest({ draft: '帮我优化一下首页', model: { model: 'own-model' } })).source, 'custom');
    assert.equal((await suggest({ draft: '帮我优化一下首页', model: { model: 'own-model' } })).source, 'custom');
    assert.equal(cloud.seen.length, 1, 'after a 404 the official route is not asked again on every pause');
    const controller = new AbortController();
    const pending = fetch(base + '/chat/suggest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draft: '慢慢来', model: { model: 'own-model' } }), signal: controller.signal }).catch(error => error.name);
    while (!own.seen.some(call => call.body.messages[1].content.includes('慢'))) await new Promise(resolve => setTimeout(resolve, 10));
    controller.abort();
    assert.equal(await pending, 'AbortError');
    for (let i = 0; i < 100 && !upstreamClosed; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(upstreamClosed, true, 'cancelling in the composer cancels the model call');
  } finally { await cloud.close(); await own.close(); }
});

test('a rejected sign-in never pauses the official model; status reports counts without text', async () => {
  let status = 401;
  const cloud = await upstream((body, req, res) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(status === 200 ? JSON.stringify({ suggestion: '并运行测试' }) : '{}'); });
  try {
    setBuiltinAuth({ baseURL: cloud.origin, authToken: 'session-fixture' });
    assert.equal((await suggest({ draft: '检查一下' })).suggestion, '');
    status = 200;
    assert.deepEqual(await suggest({ draft: '检查一下吧' }), { suggestion: '并运行测试', source: 'official' }, 'the next pause in typing asks again');
    status = 429;
    await suggest({ draft: '检查一下代码' });
    const report = await (await fetch(base + '/chat/suggest/status')).json();
    assert.ok(report.pausedForMs > 0 && report.pausedForMs <= 15_000, 'a rate limit pauses for seconds, not minutes');
    assert.equal(report.lastError, 'official:official-429');
    assert.ok(!JSON.stringify(report).includes('检查'), 'no draft text in diagnostics');
  } finally { await cloud.close(); }
});
