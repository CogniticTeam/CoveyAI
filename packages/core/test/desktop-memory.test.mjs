import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const home = mkdtempSync(join(tmpdir(), 'tora-desktop-memory-'));
process.env.TORA_HOME = home;
process.env.TORA_BASE_URL = 'https://desktop-memory.fixture.invalid/v1';
process.env.TORA_API_KEY = 'fixture-key';

const { listMemories, saveMemory, deleteMemory, saveMemoryConfig, CONTEXT_BUDGET } = await import('../src/asapi/memory.js');
const { renderDesktopMemoryContext } = await import('../src/asapi/desktop-memory-recall.js');
const { runAgent } = await import('../src/agent.js');
const { memorySaveTool, memorySearchTool, memoryListTool, memoryForgetTool } = await import('../src/tools/memory.js');
const { startASAPIServer } = await import('../src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord, listAgents } = await import('../src/asapi/store.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { isRunning } = await import('../src/asapi/bridge.js');

const project = join(realpathSync(home), 'project');
const other = join(realpathSync(home), 'other');
mkdirSync(project);
mkdirSync(other);
after(() => rmSync(home, { recursive: true, force: true }));

function reset() {
  for (const memory of listMemories()) deleteMemory(memory.id);
  saveMemoryConfig({ auto_save_enabled: true, inject_enabled: true });
}

const completion = content => new Response(
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream' } }
);

test('桌面召回按项目隔离，预算内优先使用置顶、全局偏好及相关条目', () => {
  reset();
  saveMemory({ content: '默认用中文回复', kind: 'preference' });
  saveMemory({ content: '部署使用 canary 环境', project_key: project });
  saveMemory({ content: '部署使用另一个项目的发布通道', project_key: other, pinned: true });
  saveMemory({ content: '普通全局背景不随意注入' });
  saveMemory({ content: '发布前准备证据', project_key: project, pinned: true });
  const context = renderDesktopMemoryContext('canary，如何部署？', project);
  assert.match(context, /默认用中文回复/);
  assert.match(context, /部署使用 canary 环境/);
  assert.match(context, /发布前准备证据/);
  assert.doesNotMatch(context, /另一个项目|普通全局背景/);
  assert.doesNotMatch(renderDesktopMemoryContext('部署', ''), /canary|发布前准备证据|另一个项目/);
  assert.doesNotMatch(renderDesktopMemoryContext('你好', project), /canary/);

  for (let index = 0; index < 5; index++) {
    saveMemory({ content: `目录 ${index} ${'发布'.repeat(900)}`, pinned: true }, { desktop: true });
  }
  assert.ok(renderDesktopMemoryContext('部署', project).length <= CONTEXT_BUDGET);
  assert.ok(renderDesktopMemoryContext('部署', project, 520).length <= 520);
});

test('桌面记忆工具按会话项目读取及删除，自动提炼保留手动内容', async () => {
  reset();
  const toolContext = { cwd: other, desktopMemory: { projectKey: project } };
  const visible = saveMemory({ content: '采用 vite 打包', project_key: project }).memory;
  const privateMemory = saveMemory({ content: '采用 vite 构建客户代码', project_key: other, pinned: true }).memory;
  assert.match(await memorySearchTool.execute({ query: 'Vite?' }, toolContext), /vite 打包/);
  assert.match(await memorySearchTool.execute({ query: 'vi' }, toolContext), /vite 打包/);
  assert.doesNotMatch(await memorySearchTool.execute({ query: 'Vite?' }, toolContext), /客户代码/);
  assert.doesNotMatch(await memoryListTool.execute({}, toolContext), /客户代码/);
  assert.match(await memoryForgetTool.execute({ id: privateMemory.id }, toolContext), /没有 id/);
  assert.match((await memoryForgetTool.execute({ id: visible.id }, toolContext)).text, /已删除/);
  assert.ok(listMemories().some(memory => memory.id === privateMemory.id));

  const original = saveMemory({ content: '上线审批必需', kind: 'convention', source: 'manual', pinned: true }, { desktop: true }).memory;
  const origin = { session_id: 'source', message_id: 'user' };
  const duplicate = saveMemory({ content: '上线审批必需。', kind: 'fact', source: 'distill' }, { desktop: true, origin });
  assert.equal(duplicate.deduped, true);
  assert.deepEqual(duplicate.memory, original);
  const distinct = saveMemory({ content: '上线审批非必需', kind: 'fact', source: 'distill' }, { desktop: true, origin });
  assert.notEqual(distinct.memory.id, original.id);
});

test('桌面 Agent 的全局偏好适用于无目录会话，开关只控制自动注入', async () => {
  reset();
  saveMemory({ content: '默认给出简洁答复', kind: 'preference' });
  const runs = [];
  setModelFetcher(async (_url, options) => {
    runs.push(JSON.parse(options.body));
    return completion('完成');
  });
  try {
    const capture = async (cfg = {}) => {
      const messages = [{ role: 'user', content: '你好' }];
      const opts = { messages, desktopMemory: { query: '你好' }, cfg: {
        model: 'fixture', baseURL: process.env.TORA_BASE_URL, apiKey: 'fixture-key',
        injectProjectContext: false, hooksEnabled: false, ...cfg,
      } };
      for await (const event of runAgent(opts)) {
        if (event.type === 'done') assert.equal(event.reason, 'completed', event.error);
      }
      assert.doesNotMatch(messages[0].content, /默认给出简洁答复/);
      return runs.at(-1).messages[0].content;
    };
    assert.match(await capture(), /默认给出简洁答复/);
    assert.doesNotMatch(await capture({ appMode: 'tochat', tochatMode: 'chat' }), /默认给出简洁答复/);
    saveMemoryConfig({ inject_enabled: false });
    assert.doesNotMatch(await capture(), /默认给出简洁答复|记忆使用指引/);
  } finally {
    setModelFetcher(null);
  }
});

test('桌面 ASAPI 每轮召回；模型在回答中保存的记忆不另发请求，并关联到来源消息', async () => {
  reset();
  const srv = await startASAPIServer({ desktopMemory: true });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const agent = listAgents()[0];
  const requests = [];
  let save = null;
  setModelFetcher(async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (!save || body.messages.at(-1).role === 'tool') return completion('好的');
    const calls = save.map((args, index) => ({ index, id: `call-${requests.length}-${index}`, type: 'function', function: { name: 'MemorySave', arguments: JSON.stringify(args) } }));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  });
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const result = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    assert.equal(result.status, 200, path);
    return result.json();
  };
  try {
    const { session_id: sessionId } = await api('/sessions/', { agent_id: agent.id, cwd: project, model_source: 'custom' });
    const session = loadSessionRecord(sessionId);
    session.config.naming = { auto: false };
    saveSessionRecord(session);
    const chat = async text => {
      await api('/chat/', { agent_id: agent.id, session_id: sessionId, input: { content: [{ type: 'text', text }] }, auto_context: [{ type: 'text', text: 'hiddenmarker 住在火星' }] });
      for (let i = 0; i < 200 && isRunning(sessionId); i++) await delay(20);
      assert.equal(isRunning(sessionId), false);
    };
    await api('/memories', { content: 'vite 开发命令', scope: 'project', project_key: project });
    await api('/memories', { content: '另一项目的 vite', scope: 'project', project_key: other, pinned: true });
    await chat('如何启动 vite？');
    assert.equal(requests.length, 1, 'a turn with nothing to remember is one request');
    assert.match(requests[0].messages[0].content, /vite 开发命令/);
    assert.doesNotMatch(requests[0].messages[0].content, /另一项目/);

    const sourceText = '我叫小明，住在上海。';
    save = [
      { content: '用户叫小明', kind: 'profile', quote: '我叫小明' },
      { content: '用户住在火星', kind: 'profile', quote: '住在火星' },
    ];
    await chat(sourceText);
    assert.equal(requests.length, 3);
    const saved = listMemories().filter(memory => memory.source === 'distill');
    assert.deepEqual(saved.map(memory => [memory.content, memory.scope]), [['用户叫小明', 'global']], 'words that came with the message, but not from the person, are not kept');
    const result = loadSessionRecord(sessionId).display.at(-1).content.find(block => block.type === 'tool_result');
    assert.deepEqual(result.metadata.memory, { id: saved[0].id, change: 'saved', content: '用户叫小明' });
    assert.deepEqual(await api(`/memories/${saved[0].id}/origin`), { origin: { text: sourceText } });

    save = null;
    await chat('推荐周末去处');
    assert.match(requests.at(-1).messages[0].content, /用户叫小明/, 'what is known about the person is there whatever the question');
    assert.ok(!loadSessionRecord(sessionId).internal.some(message => message.role === 'system' && /用户叫小明/.test(message.content)));

    save = [{ content: '用户叫大明', kind: 'profile', quote: '改名叫大明', replaces: saved[0].id }];
    await chat('我改名叫大明了');
    assert.deepEqual(listMemories().filter(memory => memory.kind === 'profile').map(memory => memory.content), ['用户叫大明']);

    await api('/memory-config', { auto_save_enabled: false });
    save = [{ content: '用户 30 岁', kind: 'profile', quote: '我 30 岁' }];
    await chat('我 30 岁');
    assert.ok(!listMemories().some(memory => /30/.test(memory.content)), 'switched off');
    save = [{ content: '用户 30 岁', kind: 'profile', quote: '我 30 岁', asked: true }];
    await chat('请记住：我 30 岁');
    assert.equal(listMemories().find(memory => /30/.test(memory.content))?.source, 'tool');
  } finally {
    setModelFetcher(null);
    await new Promise(resolve => srv.close(resolve));
  }
});

test('引用、代码块、子任务里的话和证件、卡号都不保存', async () => {
  reset();
  const ctx = (text, live = true) => ({ desktopMemory: { projectKey: '', ...(live ? { origin: { session_id: 's', message_id: 'm' }, ownWords: () => [text] } : {}) } });
  const save = (args, text, live) => memorySaveTool.execute({ kind: 'profile', ...args }, ctx(text, live));
  assert.match(await save({ content: '用户叫小红', quote: '我叫小红' }, '翻译这句：\n> 我叫小红'), /没有保存/);
  assert.match(await save({ content: '用户叫小红', quote: '我叫小红' }, '```\n我叫小红\n```'), /没有保存/);
  assert.match(await save({ content: '用户叫小红', quote: '我叫小红' }, '我叫小红', false), /没有保存/);
  for (const number of ['4111 1111 1111 1111', '11010519491231002X', 'GB82 WEST 1234 5698 7654 32', '护照号是 E12345678', 'my cvv is 123', '123-45-6789']) {
    assert.match(await save({ content: `用户的号码 ${number}`, quote: number, asked: true }, `请记住 ${number}`), /保存失败/, number);
  }
  assert.equal(listMemories().length, 0);
  for (const harmless of ['用户 1990-12-31 出生', '用户的护照 2027 年到期', '用户的公司有 12000 人']) {
    assert.match((await save({ content: harmless, quote: harmless }, harmless)).text, /已存入/, harmless);
  }
});

test('a memory with an end date is used until then, and recalled memories carry their date', async () => {
  const { saveMemory, listMemories, isExpired, deleteMemory } = await import('../src/asapi/memory.js');
  const { renderDesktopMemoryContext } = await import('../src/asapi/desktop-memory-recall.js');
  const save = (content, expires_at) => saveMemory({ content, kind: 'preference', scope: 'global', source: 'manual', pinned: true, expires_at }, { desktop: true }).memory;
  const past = save('临时约定：周五前只改文档', new Date(Date.now() - 1000).toISOString());
  const kept = save('回答用简体中文', new Date(Date.now() + 86400000).toISOString());
  const context = renderDesktopMemoryContext('文档', '');
  assert.doesNotMatch(context, /周五前/);
  assert.match(context, /"updated":"\d{4}-\d\d-\d\d","content":"回答用简体中文"/);
  assert.ok(listMemories().some(m => m.id === past.id && isExpired(m)), 'still listed for the person to see');
  assert.equal(save('临时约定：周五前只改文档').expires_at, undefined);
  for (const { id } of [past, kept]) deleteMemory(id);
});
