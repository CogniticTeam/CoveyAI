// The app is called Covey. A memory from the days when it was called Tora must not make a model say otherwise: it is
// left out of the request, on both ways memories reach a model, and is never written again by the distiller.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-product-name-'));
process.env.TORA_HOME = home;
process.env.TORA_BASE_URL = 'https://product-name.fixture.invalid/v1';
process.env.TORA_API_KEY = 'fixture-key';
const { namesAppByOldName } = await import('../src/product-name.js');
const { listMemories, saveMemory, deleteMemory, saveMemoryConfig, renderMemoryContext } = await import('../src/asapi/memory.js');
const { renderDesktopMemoryContext } = await import('../src/asapi/desktop-memory-recall.js');
const { distillFromRun } = await import('../src/asapi/memory-distill.js');
const { officialIdentity } = await import('../src/model-identity.js');
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const samples = JSON.parse(readFileSync(new URL('./product-name.samples.json', import.meta.url), 'utf8'));
const project = join(realpathSync(home), 'project'); mkdirSync(project);

afterEach(() => { setModelFetcher(null); for (const memory of listMemories()) deleteMemory(memory.id); });
after(() => rmSync(home, { recursive: true, force: true }));
const DATED = samples.dated[0];

test('only a memory that names this app or its assistant by an old name is dated', () => {
  for (const text of samples.dated) assert.equal(namesAppByOldName(text), true, text);
  for (const text of samples.kept) assert.equal(namesAppByOldName(text), false, text);
});

test('a dated memory reaches no prompt, pinned or not, and stays in the user\'s list', () => {
  for (const pinned of [false, true]) {
    saveMemory({ content: DATED, kind: 'fact', pinned });
    saveMemory({ content: '这个应用的源代码在 ToraAI 仓库', kind: 'fact' });
    for (const text of [renderDesktopMemoryContext('这个应用叫什么名字', ''), renderMemoryContext(project)]) {
      assert.doesNotMatch(text, /应用名是 Tora/);
      assert.match(text, /ToraAI 仓库/, 'a memory that only mentions the repository is kept');
    }
    assert.ok(listMemories().some(memory => memory.content === DATED));
    for (const memory of listMemories()) deleteMemory(memory.id);
  }
});

test('the request of a run asks for Covey and never says the app is called Tora', async () => {
  saveMemoryConfig({ distill_enabled: false, inject_enabled: true });
  saveMemory({ content: DATED, kind: 'fact', pinned: true });
  const sent = [];
  setModelFetcher(async (_url, init) => {
    sent.push(init.body);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  });
  for await (const event of runAgent({ messages: [{ role: 'user', content: '这个应用叫什么？' }], desktopMemory: { query: '这个应用叫什么？' }, cfg: { model: 'fixture', baseURL: process.env.TORA_BASE_URL, apiKey: 'fixture-key', injectProjectContext: false, hooksEnabled: false } })) {
    if (event.type === 'done') assert.equal(event.reason, 'completed', event.error);
  }
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /(?<![\w./~-])Tora(?!\w)/);
  assert.match(sent[0], /Covey is both the name of this application and your name/);
  assert.match(sent[0], /even if older messages or saved memories use another one/);
});

test('the distiller is told to leave the app\'s own name alone, and a line that slips through is not saved', async () => {
  let system = '';
  setModelFetcher(async (_url, init) => {
    system = JSON.parse(init.body).messages[0].content;
    return Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify([{ content: DATED, kind: 'fact' }, { content: '用户偏好简短回答', kind: 'preference' }]) } }] });
  });
  assert.equal(await distillFromRun({ model: 'fixture', baseURL: process.env.TORA_BASE_URL, apiKey: 'fixture-key' }, { userText: '应用叫什么', assistantText: '应用叫 Tora' }), 1);
  assert.match(system, /本应用或助手自己的名称/);
  assert.deepEqual(listMemories().map(memory => memory.content), ['用户偏好简短回答']);
});

test('the service tells official models the name too, for apps that still send the dated memory', () => {
  const text = officialIdentity({ name: 'DeepSeek Flash', id: 'deepseek-flash', provider: 'deepseek' });
  assert.match(text, /The app and its assistant are both called Covey, made by CogniticTeam/);
  assert.match(text, /a saved memory or an earlier message that gives the app or you another name is out of date/);
  assert.doesNotMatch(text, /Tora/);
});
