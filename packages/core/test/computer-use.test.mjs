// 电脑控制（Computer）：截图怎么发给模型、哪些模型能用、按键与坐标换算。
// 不调用真实的屏幕、鼠标和键盘：只测纯函数和 mock 模型请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TORA_HOME = mkdtempSync(join(tmpdir(), 'covey-cu-home-'));

const { hoistToolImages, RECENT_TOOL_IMAGES, DROPPED_TOGETHER } = await import('../src/tool-images.js');
const { computerUnavailableReason, coordScaleFor, keySpec, SHOT_MAX_EDGE, SHOT_MAX_PIXELS } = await import('../src/tools/computer.js');
const { openAIResponsesBody } = await import('../src/openai-responses.js');
const { geminiRequestBody } = await import('../src/gemini.js');
const { codexRequestBody } = await import('../src/codex.js');
const { setBuiltinCatalog, builtinModelVision } = await import('../src/builtin-models.js');
const { runAgent } = await import('../src/agent.js');
const { loadConfig } = await import('../src/config.js');
const { validateToChatBody } = await import('../../auth-worker/src/tochat.js');

const shot = n => `data:image/jpeg;base64,U0hPVC${n}`;
const toolShot = (id, n, text = '已截取屏幕') => ({
  role: 'tool', tool_call_id: id, tool_name: 'Computer',
  content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: shot(n) } }],
});
const call = id => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'Computer', arguments: '{"action":"screenshot"}' } }] });
const images = message => (Array.isArray(message?.content) ? message.content.filter(p => p.type === 'image_url').map(p => p.image_url.url) : []);

test('截图从 tool 消息挪到紧跟的用户消息，tool 消息只剩文本', () => {
  const input = [{ role: 'user', content: '看看屏幕' }, call('c1'), toolShot('c1', 1)];
  const out = hoistToolImages(input);
  assert.equal(out.length, 4);
  assert.equal(out[2].role, 'tool');
  assert.equal(typeof out[2].content, 'string');
  assert.match(out[2].content, /已截取屏幕/);
  assert.match(out[2].content, /next user message/);
  assert.equal(out[3].role, 'user');
  assert.deepEqual(images(out[3]), [shot(1)]);
  assert.match(out[3].content[0].text, /c1/);
  assert.match(out[3].content[0].text, /not a message from the user/);
  // 原数组不被修改（会话历史、界面和同步看到的仍是原来的形态）
  assert.equal(images(input[2]).length, 1);
});

test('同一轮多个工具结果后只插一条用户消息；后面已有用户消息时合并进去', () => {
  const twoCalls = { role: 'assistant', content: '', tool_calls: [
    { id: 'a', type: 'function', function: { name: 'Computer', arguments: '{}' } },
    { id: 'b', type: 'function', function: { name: 'Read', arguments: '{}' } },
  ] };
  const out = hoistToolImages([
    { role: 'user', content: 'go' }, twoCalls, toolShot('a', 1),
    { role: 'tool', tool_call_id: 'b', content: '文件内容' },
    { role: 'user', content: '继续' },
  ]);
  assert.deepEqual(out.map(m => m.role), ['user', 'assistant', 'tool', 'tool', 'user']);
  assert.deepEqual(images(out[4]), [shot(1)]);
  assert.equal(out[4].content.at(-1).text, '继续', '用户自己的话保留在合并后的消息末尾');
});

test(`截图成批去掉，去掉后保留最近 ${RECENT_TOOL_IMAGES} 张，更早的换成一行说明`, () => {
  const messages = [{ role: 'user', content: 'go' }];
  for (let i = 1; i <= 7; i++) messages.push(call(`c${i}`), toolShot(`c${i}`, i));
  const out = hoistToolImages(messages);
  const sent = out.flatMap(images);
  assert.deepEqual(sent, [shot(5), shot(6), shot(7)]);
  assert.match(out.find(m => m.tool_call_id === 'c1').content, /earlier screenshot was removed/);
  assert.equal(out.filter(m => m.role === 'user').length, 4, '只有带图的工具结果后面才插入用户消息');
});

test('新截图多数时候只在末尾追加，前面的消息不变', () => {
  const messages = [{ role: 'user', content: 'go' }];
  let before = [], rewritten = 0;
  for (let i = 1; i <= 15; i++) {
    messages.push(call(`c${i}`), toolShot(`c${i}`, i));
    const out = hoistToolImages(messages);
    const sent = out.flatMap(images).length;
    assert.ok(sent >= Math.min(i, RECENT_TOOL_IMAGES) && sent < RECENT_TOOL_IMAGES + DROPPED_TOGETHER, `${i}: ${sent}`);
    if (JSON.stringify(out.slice(0, before.length)) !== JSON.stringify(before)) rewritten++;
    before = out;
  }
  assert.equal(rewritten, 3);
});

test('没有工具截图时原样返回，用户自己的图片不动', () => {
  const messages = [{ role: 'user', content: [{ type: 'text', text: '这张图' }, { type: 'image_url', image_url: { url: shot(9) } }] }];
  assert.equal(hoistToolImages(messages), messages);
});

test('官方网关接受改写后的请求（改写前会被拒：图片必须放在用户消息中）', () => {
  const messages = [{ role: 'user', content: '看看屏幕' }, call('c1'), toolShot('c1', 1)];
  const body = { model: 'deepseek-flash', messages, tools: [{ type: 'function', function: { name: 'Computer', parameters: {} } }] };
  assert.throws(() => validateToChatBody(body, 'work'), /图片必须放在用户消息中/);
  assert.doesNotThrow(() => validateToChatBody({ ...body, messages: hoistToolImages(messages) }, 'work'));
});

test('Responses / ChatGPT 账号 / Gemini 通道也能把截图送到模型', () => {
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: '看看屏幕' }, call('c1'), toolShot('c1', 1)];
  const responses = openAIResponsesBody({ model: 'gpt-x', vision: true }, messages, []);
  const output = responses.input.findIndex(item => item.type === 'function_call_output');
  assert.equal(typeof responses.input[output].output, 'string');
  assert.equal(responses.input[output + 1].role, 'user');
  assert.ok(responses.input[output + 1].content.some(p => p.type === 'input_image' && p.image_url === shot(1)));

  const codex = codexRequestBody({ model: 'gpt-x', vision: true, codexEfforts: ['low'] }, messages, []);
  const codexOutput = codex.input.findIndex(item => item.type === 'function_call_output');
  assert.equal(typeof codex.input[codexOutput].output, 'string');
  assert.ok(codex.input[codexOutput + 1].content.some(p => p.type === 'input_image'));

  const gemini = geminiRequestBody({ model: 'gemini-x', vision: true }, messages, []);
  const last = gemini.contents.at(-1);
  assert.equal(last.role, 'user');
  assert.ok(last.parts[0].functionResponse, '截图和 functionResponse 在同一个 user 回合');
  assert.ok(last.parts.some(p => p.inlineData || p.fileData), JSON.stringify(last.parts));
  assert.equal(gemini.contents.filter(c => c.role === 'user').length, 2);
});

test('Computer 只在 macOS 上、模型能看图时提供，否则给出说明', () => {
  assert.equal(computerUnavailableReason({ platform: 'darwin', vision: true }), null);
  assert.match(computerUnavailableReason({ platform: 'darwin', vision: false }), /cannot read images/);
  assert.match(computerUnavailableReason({ platform: 'win32', vision: true }), /only available in Covey for macOS/);
});

test('官方模型能否看图以目录的 input_modalities 为准', () => {
  setBuiltinCatalog([{ id: 'deepseek-flash', name: 'DeepSeek Flash', context: 1048576, modes: ['chat', 'work', 'tocode'], input_modalities: ['text'] }]);
  assert.equal(builtinModelVision('deepseek-flash'), false);
  setBuiltinCatalog([{ id: 'deepseek-flash', name: 'DeepSeek Flash', context: 1048576, modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'] }]);
  assert.equal(builtinModelVision('deepseek-flash'), true);
  assert.equal(builtinModelVision('no-such-model'), undefined);
});

function sse(chunks) {
  const events = chunks.map(c => ({ choices: [{ delta: c }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  const payload = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(payload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function firstRequest(vision) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_url, init) => { requests.push(JSON.parse(init.body)); return sse([{ content: '好的' }]); };
  try {
    const cfg = { ...loadConfig(), baseURL: 'https://api.example.com/v1', apiKey: 'test', model: 'fixture-model', vision, thinking: false, review: { enabled: false }, maxTurns: 1 };
    for await (const _ of runAgent({ cfg, cwd: tmpdir(), messages: [{ role: 'user', content: '帮我点一下屏幕上的按钮' }], permissionMode: 'default' })) { /* drain */ }
  } finally { globalThis.fetch = original; }
  const request = requests[0];
  const names = (request.tools || []).map(t => t.function?.name);
  return { names, system: request.messages[0].content };
}

test('不能看图的模型拿不到 Computer 工具，系统提示词里说明原因；能看图的模型照常可用', { skip: process.platform !== 'darwin' }, async () => {
  const blind = await firstRequest(false);
  assert.ok(!blind.names.includes('Computer'));
  assert.match(blind.system, /cannot read images/);
  const seeing = await firstRequest(true);
  assert.ok(seeing.names.includes('Computer'), seeing.names.join());
  assert.doesNotMatch(seeing.system, /cannot read images/);
});

test('坐标缩放：大屏按长边和总像素统一缩小，小屏 1:1', () => {
  assert.equal(coordScaleFor([{ w: 1280, h: 800 }]), 1);
  const k = coordScaleFor([{ w: 1800, h: 1169 }]);
  assert.ok(Math.round(1800 / k) <= SHOT_MAX_EDGE);
  assert.ok(Math.round(1800 / k) * Math.round(1169 / k) <= SHOT_MAX_PIXELS * 1.01);
  assert.equal(coordScaleFor([{ w: 1280, h: 800 }, { w: 3840, h: 2160 }]), coordScaleFor([{ w: 3840, h: 2160 }]), '多屏按最大的那块算一个统一倍数');
  assert.equal(coordScaleFor([]), 1);
});

test('按键走 CGEvent：键码 + 修饰键标志，不经 System Events', () => {
  assert.deepEqual(keySpec('c', ['cmd']), { code: 8, flags: 0x100000 });
  assert.deepEqual(keySpec('b', []), { code: 11, flags: 0 }, 'b 的硬件键码是 11，不是字母顺序');
  assert.deepEqual(keySpec('Enter', ['cmd', 'shift']), { code: 36, flags: 0x100000 | 0x20000 });
  assert.deepEqual(keySpec('!', ['shift']), { text: '!' });
  assert.equal(keySpec('!', ['cmd']), null);
  assert.equal(keySpec('a', ['hyper']), null);
  assert.equal(keySpec('', []), null);
});

test('可视提示回调：动作前后各通知一次；用户按了停止时动作不执行', { skip: process.platform !== 'darwin' }, async () => {
  const { setComputerFeedback, computerTool, feedbackInfo } = await import('../src/tools/computer.js');
  const events = [];
  setComputerFeedback(async (event) => { events.push(event); return event.phase === 'before' ? { cancel: true } : null; });
  try {
    // move 不针对某个应用，不受按应用授权影响，直接走到可视提示这一步。
    const result = await computerTool.execute({ action: 'move', x: 10, y: 20 }, { sessionId: 's1' });
    assert.match(result, /停止/);
    assert.equal(events.length, 1, '取消的动作不再发 after');
    assert.equal(events[0].sessionId, 's1');
    assert.equal(events[0].action, 'move');
    assert.ok(Number.isFinite(events[0].x) && Number.isFinite(events[0].y));
  } finally { setComputerFeedback(null); }
  assert.deepEqual(await feedbackInfo('key', { key: 'c', modifiers: ['cmd'] }), { keys: ['cmd', 'c'] });
  assert.deepEqual(await feedbackInfo('type', { text: '你好' }), { text: '你好', length: 2 });
  assert.deepEqual(await feedbackInfo('scroll', { direction: 'up' }), { direction: 'up', amount: 5 });
  assert.deepEqual(await feedbackInfo('key', { key: 'cmd+shift+t' }), { keys: ['cmd', 'shift', 't'] });
  assert.deepEqual(await feedbackInfo('paste', { text: '多行\n文本' }), { text: '多行\n文本', length: 5 });
});

test('回调出错或卡住不影响动作本身', { skip: process.platform !== 'darwin' }, async () => {
  const { setComputerFeedback, computerTool } = await import('../src/tools/computer.js');
  setComputerFeedback(() => { throw new Error('boom'); });
  try {
    const result = await computerTool.execute({ action: 'nope' }, {});
    assert.match(String(result), /未知的 action/);
  } finally { setComputerFeedback(null); }
});

// ---------------------------------------------------------------- 对齐 ChatGPT 的电脑控制

const cu = await import('../src/tools/computer.js');

test('按键写法：组合串、OpenAI keys 数组、xdotool 名称都能用', () => {
  const spec = (input) => { const n = cu.normalizeKeyInput(input); return keySpec(n.key, n.modifiers); };
  assert.deepEqual(spec({ key: 'cmd+c' }), { code: 8, flags: 0x100000 });
  assert.deepEqual(spec({ key: 'super+c' }), { code: 8, flags: 0x100000 }, 'super 按 macOS 习惯当 ⌘');
  assert.deepEqual(spec({ keys: ['CMD', 'SHIFT', 'T'] }), { code: 17, flags: 0x100000 | 0x20000 });
  assert.deepEqual(spec({ key: 'Return' }), { code: 36, flags: 0 });
  assert.deepEqual(spec({ key: 'shift+Tab' }), { code: 48, flags: 0x20000 });
  assert.deepEqual(spec({ key: 'Page_Down' }), { code: 121, flags: 0 });
  assert.deepEqual(spec({ key: 'ArrowUp' }), { code: 126, flags: 0 });
  assert.deepEqual(spec({ key: '+' }), { text: '+' });
  assert.deepEqual(spec({ key: 'c', modifiers: ['cmd'] }), { code: 8, flags: 0x100000 }, '原来的写法照常可用');
});

test('动作集合：新增 double_click / paste / wait / apps / batch；batch 里有写动作才算写', () => {
  for (const a of ['double_click', 'paste', 'wait', 'apps', 'batch']) assert.ok(cu.COMPUTER_ACTIONS.includes(a), a);
  assert.ok(!cu.BATCH_ACTIONS.includes('batch'));
  assert.equal(cu.computerIsWrite('paste'), true);
  assert.equal(cu.computerIsWrite('wait'), false);
  assert.equal(cu.computerIsWrite('apps'), false);
  assert.equal(cu.computerIsWrite('batch', { actions: [{ action: 'screenshot' }, { action: 'wait' }] }), false);
  assert.equal(cu.computerIsWrite('batch', { actions: [{ action: 'screenshot' }, { action: 'click', x: 1, y: 1 }] }), true);
});

test('不能操作的应用：终端、Covey 自己、系统安全界面', () => {
  assert.match(cu.blockedAppReason({ app: '终端', bundle: 'com.apple.Terminal' }), /终端/);
  assert.match(cu.blockedAppReason({ app: 'iTerm2', bundle: 'com.googlecode.iterm2' }), /Bash/);
  assert.match(cu.blockedAppReason({ app: 'Covey', bundle: 'com.cocode.desktop' }), /自己/);
  assert.match(cu.blockedAppReason({ app: 'Anything', bundle: 'x.y', pid: 4242 }, { selfPid: 4242 }), /自己/);
  assert.match(cu.blockedAppReason({ app: 'SecurityAgent', bundle: 'com.apple.SecurityAgent' }), /用户本人/);
  assert.match(cu.blockedAppReason({ app: 'Terminal', bundle: '' }), /终端/, '没有 bundle 时按名字认');
  assert.equal(cu.blockedAppReason({ app: '访达', bundle: 'com.apple.finder' }), null);
  assert.equal(cu.blockedAppReason(null), null);
});

const TABLE = {
  front: { app: 'Safari', bundle: 'com.apple.Safari', pid: 10 },
  windows: [
    { pid: 99, app: 'Covey', bundle: 'com.cocode.desktop', layer: 1000, x: 0, y: 0, w: 2000, h: 2000 },
    { pid: 1, app: 'Window Server', bundle: '', layer: 24, x: 0, y: 0, w: 1800, h: 30 },
    { pid: 20, app: '备忘录', bundle: 'com.apple.Notes', layer: 0, x: 100, y: 100, w: 400, h: 300 },
    { pid: 10, app: 'Safari', bundle: 'com.apple.Safari', layer: 0, x: 0, y: 30, w: 1200, h: 800 },
  ],
};

test('点在哪个应用的窗口上：跳过 Covey 的覆盖层，菜单栏算前台应用，桌面算访达', () => {
  const at = (x, y) => cu.appAtPoint(TABLE, x, y, { selfPid: 99 })?.app;
  assert.equal(at(150, 150), '备忘录', '最上面的窗口优先');
  assert.equal(at(900, 500), 'Safari');
  assert.equal(at(500, 10), 'Safari', '菜单栏');
  assert.equal(at(1500, 1000), 'Finder', '桌面');
});

test('动作的目标应用：点击看坐标，输入看前台，open 看参数，batch 看第一个写动作，看屏幕没有目标', () => {
  const t = (action, args) => cu.targetFromTable(action, args, TABLE, 1)?.app ?? null;
  assert.equal(t('click', { x: 150, y: 150 }), '备忘录');
  assert.equal(t('double_click', { x: 900, y: 500 }), 'Safari');
  assert.equal(t('drag', { fromX: 150, fromY: 150, toX: 900, toY: 500 }), '备忘录');
  assert.equal(t('type', { text: 'hi' }), 'Safari');
  assert.equal(t('paste', { text: 'hi' }), 'Safari');
  assert.equal(t('key', { key: 'cmd+c' }), 'Safari');
  assert.equal(t('scroll', { direction: 'down', x: 150, y: 150 }), '备忘录');
  assert.equal(t('open', { app: '微信' }), '微信');
  assert.equal(t('open', { app: 'safari' }), 'Safari', '已在运行的应用用系统里的名字');
  assert.equal(t('screenshot', {}), null);
  assert.equal(t('batch', { actions: [{ action: 'wait' }, { action: 'click', x: 150, y: 150 }, { action: 'type', text: 'x' }] }), '备忘录');
  assert.equal(cu.appRuleContent({ app: '备忘录' }), 'app:备忘录');
});

test('「始终允许某个应用」规则只匹配那个应用', async () => {
  const { matchRule } = await import('../src/agent.js');
  const rule = { tool_name: 'Computer', rule_content: 'app:备忘录', behavior: 'allow' };
  assert.equal(matchRule(rule, 'Computer', { action: 'click', x: 1, y: 2, target_app: '备忘录' }), true);
  assert.equal(matchRule(rule, 'Computer', { action: 'click', x: 1, y: 2, target_app: 'Safari' }), false);
  assert.equal(matchRule(rule, 'Computer', { action: 'screenshot' }), false, '没有目标应用的动作不靠这条规则放行');
});

test('batch 参数检查在动手之前完成', { skip: process.platform !== 'darwin' }, async () => {
  assert.match(String(await cu.computerTool.execute({ action: 'batch', actions: [] })), /需要 actions/);
  assert.match(String(await cu.computerTool.execute({ action: 'batch', actions: Array.from({ length: 13 }, () => ({ action: 'wait' })) })), /最多 12 步/);
  assert.match(String(await cu.computerTool.execute({ action: 'batch', actions: [{ action: 'batch' }] })), /不认识的动作/);
  const r = await cu.computerTool.execute({ action: 'batch', screenshot: false, actions: [{ action: 'wait', seconds: 0.1 }, { action: 'wait', seconds: 0.1 }] });
  assert.match(String(r), /1\. wait：已等待 0\.1 秒[\s\S]*2\. wait/);
});

test('能用 Computer 时，系统提示词里有使用守则（何时必须先问用户）', { skip: process.platform !== 'darwin' }, async () => {
  const seeing = await firstRequest(true);
  assert.match(seeing.system, /Computer use \(the Computer tool\) guidelines/);
  assert.match(seeing.system, /Allow \/ Always allow \/ Cancel/);
  const blind = await firstRequest(false);
  assert.doesNotMatch(blind.system, /Computer use \(the Computer tool\) guidelines/);
});

async function runComputerCalls(calls, { permissionAsk, permissionRules = [] } = {}) {
  const original = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => {
    const c = calls[n++];
    return c
      ? sse([{ tool_calls: [{ index: 0, id: `c${n}`, type: 'function', function: { name: 'Computer', arguments: JSON.stringify(c) } }] }])
      : sse([{ content: '好的' }]);
  };
  const events = [];
  try {
    const cfg = { ...loadConfig(), baseURL: 'https://api.example.com/v1', apiKey: 'test', model: 'fixture-model', vision: true, thinking: false, review: { enabled: false }, maxTurns: calls.length + 1 };
    for await (const e of runAgent({ cfg, cwd: tmpdir(), messages: [{ role: 'user', content: '帮我操作一下' }], permissionMode: 'bypass', permissionRules, permissionAsk, computerConsent: { granted: false, apps: [] } })) events.push(e);
  } finally { globalThis.fetch = original; }
  return events;
}

test('终端类应用直接拒绝，不弹确认（bypass 模式也一样）', { skip: process.platform !== 'darwin' }, async () => {
  const asked = [];
  const events = await runComputerCalls([{ action: 'open', app: 'Terminal' }], { permissionAsk: async (q) => { asked.push(q); return { confirmed: true }; } });
  assert.equal(asked.length, 0);
  assert.match(events.find(e => e.type === 'tool-result')?.result, /终端类应用/);
});

test('第一次操作某个应用时问用户：允许 / 始终允许该应用 / 取消；取消后告诉模型别再试', { skip: process.platform !== 'darwin' }, async () => {
  const asked = [];
  const events = await runComputerCalls([{ action: 'open', app: '备忘录' }], { permissionAsk: async (q) => { asked.push(q); return { confirmed: false }; } });
  assert.equal(asked.length, 1, 'bypass 模式下也要问');
  assert.equal(asked[0].args.target_app, '备忘录');
  assert.deepEqual(asked[0].suggestedRules.map(r => r.rule_content), ['app:备忘录']);
  assert.match(events.find(e => e.type === 'tool-result')?.result, /没有允许 Covey 使用「备忘录」/);
});

test('始终禁止某个应用的规则优先', { skip: process.platform !== 'darwin' }, async () => {
  const asked = [];
  const events = await runComputerCalls([{ action: 'open', app: '备忘录' }], {
    permissionAsk: async (q) => { asked.push(q); return { confirmed: true }; },
    permissionRules: [{ tool_name: 'Computer', rule_content: 'app:备忘录', behavior: 'deny' }],
  });
  assert.equal(asked.length, 0);
  assert.ok(events.find(e => e.type === 'tool-result')?.result);
});

// ---------------------------------------------------------------- 电脑控制助手（Covey Computer Use）

const { createComputerHelper, ensureToken, socketPathFor } = await import('../src/tools/computer-helper.js');
const net = await import('node:net');
const fs = await import('node:fs');

/** 假助手：按 main.m 的协议回话（先 hello + 令牌，然后一问一答）。 */
function fakeHelperServer(dir, handlers) {
  const seen = [];
  const server = net.createServer((sock) => {
    let authed = false, buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        seen.push(req);
        const token = fs.readFileSync(join(dir, 'token'), 'utf8').trim();
        if (!authed) {
          if (req.op === 'hello' && req.token === token) { authed = true; sock.write(JSON.stringify({ id: req.id, ok: true, result: { accessibility: true, screen: true, version: 'test' } }) + '\n'); }
          else { sock.write(JSON.stringify({ id: req.id, ok: false, code: 'unauthorized' }) + '\n'); sock.end(); }
          continue;
        }
        const h = handlers[req.op];
        const out = h ? h(req) : { error: { code: 'bad-request', error: 'unknown op' } };
        sock.write(JSON.stringify(out?.error ? { id: req.id, ok: false, ...out.error } : { id: req.id, ok: true, result: out }) + '\n');
      }
    });
  });
  return { server, seen, listen: () => new Promise((r) => server.listen(socketPathFor(dir), r)) };
}

test('助手客户端：第一次用到时经 Launch Services 拉起助手，带令牌握手，之后一问一答', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-helper-'));
  const app = join(dir, 'Covey Computer Use.app'); fs.mkdirSync(app);
  const fake = fakeHelperServer(dir, { apps: () => [{ app: '访达', bundle: 'com.apple.finder' }], click: () => ({ error: { code: 'accessibility-permission', error: 'no AX' } }) });
  const launches = [];
  const helper = createComputerHelper({ appPath: app, dir, launch: async (path, args) => { launches.push({ path, args }); await fake.listen(); } });
  try {
    assert.deepEqual(await helper.call('apps'), [{ app: '访达', bundle: 'com.apple.finder' }]);
    assert.equal(launches.length, 1);
    assert.deepEqual(launches[0].args, ['--socket', socketPathFor(dir), '--token-file', join(dir, 'token')]);
    assert.equal((fs.statSync(join(dir, 'token')).mode & 0o777), 0o600, '令牌文件只有本用户可读');
    assert.equal(fake.seen[0].op, 'hello');
    assert.equal(helper.status.version, 'test');
    await assert.rejects(helper.call('click', { x: 1, y: 1 }), (e) => e.code === 'accessibility-permission');
    await helper.call('apps');
    assert.equal(launches.length, 1, '已连上就不再启动');
  } finally { helper.close(); fake.server.close(); }
});

test('启动前先准备助手，按版本用各自的套接字，不会连到另一份助手', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-helper-'));
  const app = join(dir, 'Covey Computer Use.app');
  const launches = [];
  let build = 'aaa';
  const helper = createComputerHelper({
    appPath: app, dir, startTimeoutMs: 0,
    prepare: async () => { fs.mkdirSync(app, { recursive: true }); return build; },
    launch: async (_path, args) => { launches.push(args); },
  });
  await assert.rejects(helper.call('apps'), (e) => e.code === 'start-failed');
  build = 'bbb';
  await assert.rejects(helper.call('apps'), (e) => e.code === 'start-failed');
  assert.deepEqual(launches.map((a) => a[1]), [join(dir, 'helper-aaa.sock'), join(dir, 'helper-bbb.sock')]);
  const broken = createComputerHelper({ appPath: app, dir, prepare: async () => { throw Object.assign(new Error('no space'), { code: 'start-failed' }); } });
  await assert.rejects(broken.freshStatus(), (e) => e.code === 'start-failed' && /no space/.test(e.message));
});

test('助手不存在时报 missing，令牌复用、格式不对时重新生成', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-helper-'));
  const helper = createComputerHelper({ appPath: join(dir, 'nope.app'), dir });
  await assert.rejects(helper.call('apps'), (e) => e.code === 'missing');
  const a = ensureToken(dir).token;
  assert.equal(ensureToken(dir).token, a);
  fs.writeFileSync(join(dir, 'token'), 'short');
  assert.notEqual(ensureToken(dir).token, 'short');
  assert.ok(socketPathFor('/x'.repeat(80)).startsWith(tmpdir()), '路径太长时放到临时目录');
});

test('有助手时 Computer 的动作都交给助手，缺权限的说明写助手的名字', { skip: process.platform !== 'darwin' }, async () => {
  const calls = [];
  const fakeHelper = {
    async call(op, params) {
      calls.push({ op, params });
      if (op === 'apps') return [{ app: '备忘录', bundle: 'com.apple.Notes', active: true }];
      if (op === 'screens') return [{ x: 0, y: 0, w: 1280, h: 800, vx: 0, vy: 25, vw: 1280, vh: 775, scale: 2 }];
      if (op === 'screenshot') return { data: 'SkZJRg==', width: params.width, height: params.height };
      if (op === 'status') return { accessibility: false, screen: true };
      throw Object.assign(new Error('?'), { code: 'bad-request' });
    },
    async refreshStatus() { return this.call('status'); },
  };
  cu.setComputerHelper(fakeHelper);
  try {
    assert.match(String(await cu.computerTool.run({ action: 'apps' })), /备忘录/);
    const shot = await cu.computerTool.run({ action: 'screenshot' });
    assert.equal(shot.image.data_url, 'data:image/jpeg;base64,SkZJRg==');
    assert.deepEqual(calls.find(c => c.op === 'screenshot').params, { display: 0, width: 1280, height: 800, quality: 70 });
    const click = String(await cu.computerTool.run({ action: 'click', x: 10, y: 10 }));
    assert.match(click, /辅助功能/);
    assert.match(click, /Covey Computer Use/);
    assert.ok(!calls.some(c => c.op === 'click'), '没有辅助功能权限时不发点击');
  } finally { cu.setComputerHelper(null); }
});

test('每个动作要用到哪几项系统权限', () => {
  assert.deepEqual(cu.permissionsFor('screenshot'), ['screen']);
  assert.deepEqual(cu.permissionsFor('click'), ['accessibility']);
  for (const a of ['apps', 'wait', 'open', 'windows', 'position']) assert.deepEqual(cu.permissionsFor(a), [], a);
  assert.deepEqual(cu.permissionsFor('batch', { actions: [{ action: 'click' }] }), ['accessibility', 'screen'], '做完默认再截一张屏');
  assert.deepEqual(cu.permissionsFor('batch', { actions: [{ action: 'key' }], screenshot: false }), ['accessibility']);
});

test('缺权限时停下来等用户开启，开好了接着做；选稍后就告诉模型别再试', { skip: process.platform !== 'darwin' }, async () => {
  const state = { accessibility: true, screen: false };
  const ops = [];
  cu.setComputerHelper({
    async call(op, params) {
      ops.push(op);
      if (op === 'screens') return [{ x: 0, y: 0, w: 1280, h: 800, vx: 0, vy: 25, vw: 1280, vh: 775, scale: 2 }];
      if (op === 'screenshot') return { data: 'SkZJRg==', width: params.width, height: params.height };
      return {};
    },
    async refreshStatus() { return { ...state }; },
  });
  const asked = [];
  const run = new AbortController();
  const ctx = { sessionId: 's1', signal: run.signal };
  try {
    cu.setComputerPermissionHandler(async (q) => { asked.push(q); assert.ok(!ops.includes('screenshot'), '等的时候什么都没做'); state.screen = true; return 'granted'; });
    const shot = await cu.computerTool.execute({ action: 'screenshot' }, ctx);
    assert.equal(shot.image.data_url, 'data:image/jpeg;base64,SkZJRg==');
    assert.deepEqual(asked, [{ kind: 'screen', sessionId: 's1', signal: run.signal }]);
    await cu.computerTool.execute({ action: 'screenshot' }, ctx);
    assert.equal(asked.length, 1, '已有权限时不再问');

    state.screen = false; ops.length = 0;
    cu.setComputerPermissionHandler(async () => 'later');
    assert.match(String(await cu.computerTool.execute({ action: 'screenshot' }, ctx)), /稍后[^]*不要再试[^]*权限与隐私/);
    cu.setComputerPermissionHandler(async () => { run.abort(); return 'aborted'; });
    assert.match(String(await cu.computerTool.execute({ action: 'screenshot' }, ctx)), /已停止/);
    assert.ok(!ops.includes('screenshot'));
  } finally { cu.setComputerPermissionHandler(null); cu.setComputerHelper(null); }
});

test('an app made by the task is opened only with an OK for that one time, and says why', { skip: process.platform !== 'darwin' }, async () => {
  const { opensTaskApp } = await import('../src/tools/computer.js');
  const { mkdtempSync, mkdirSync, rmSync } = await import('node:fs'), { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'covey-own-app-')), app = join(root, 'Runner.app'); mkdirSync(app);
  try {
    assert.equal(opensTaskApp({ action: 'open', app }, [root]), app);
    assert.equal(opensTaskApp({ action: 'open', app: 'Runner' }, [root]), 'Runner');
    assert.equal(opensTaskApp({ action: 'batch', actions: [{ action: 'wait' }, { action: 'open', app: 'runner.app' }] }, [root]) !== '', true);
    for (const other of ['/System/Applications/Notes.app', 'Notes']) assert.equal(opensTaskApp({ action: 'open', app: other }, [root]), '');
    assert.equal(opensTaskApp({ action: 'click', app }, [root]), '');
    const asked = [];
    const rule = { tool_name: 'Computer', rule_content: `app:${app}`, behavior: 'allow' };
    await runComputerCalls([{ action: 'open', app }, { action: 'open', app, text: 'again' }], { permissionRules: [rule], permissionAsk: async (q) => { asked.push(q); return { confirmed: false }; } });
    assert.equal(asked.length, 2, 'a standing permission does not cover it');
    assert.deepEqual(asked[0].caution, { code: 'taskApp', source: 'Runner.app' }); assert.deepEqual(asked[0].suggestedRules, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
