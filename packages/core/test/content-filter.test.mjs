// The provider's content check: it is asked for, a refused reply is taken back, and a refusal does not spoil later messages.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-content-filter-')));
process.env.TORA_HOME = home;
const { runAgent } = await import('../src/agent.js');
const { isRunning, startChatRun, subscribe } = await import('../src/asapi/bridge.js');
const { createSessionRecord, listAgents, loadSessionRecord, saveSessionRecord } = await import('../src/asapi/store.js');
const { loadConfig, saveConfig } = await import('../src/config.js');
const { setModelFetcher } = await import('../src/model-transport.js');

const base = { apiKey: 'fixture', injectProjectContext: false, hooksEnabled: false, shellSandbox: false, persistentShell: false, checkpointEnabled: false, mcpServers: {} };
const official = { ...base, baseURL: 'https://filter.invalid/tochat/v1', provider: 'tochat-official', model: 'deepseek-flash', backgroundReplies: false };
after(() => { setModelFetcher(null); rmSync(home, { recursive: true, force: true }); });

const stream = (...chunks) => new Response([...chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`), 'data: [DONE]\n\n'].join(''), { headers: { 'content-type': 'text/event-stream' } });
const piece = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const say = text => stream(piece({ content: text }), piece({}, 'stop'));
const refusedReply = () => stream(piece({ reasoning_content: 'RISKY-THOUGHT' }), piece({ content: 'RISKY-ANSWER' }), piece({}, 'content_filter'));
const refusedInput = () => Response.json({ code: 'content_filter', detail: '输入未通过内容安全检查，请调整后重试。' }, { status: 400 });
const useTool = () => stream(piece({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Echo', arguments: '{}' } }] }), piece({}, 'tool_calls'));

async function run(messages, cfg, ...answers) {
  const requests = [], events = [];
  setModelFetcher(async (_url, init) => { requests.push(JSON.parse(init.body)); return answers.shift()(); });
  const echo = { name: 'Echo', description: 'x', parameters: { type: 'object', properties: {} }, readOnly: true, execute: async () => 'RISKY-RESULT' };
  for await (const event of runAgent({ desktopHarness: true, permissionMode: 'bypass', cwd: home, extraTools: [echo], cfg, messages })) events.push(event);
  return { requests, events, done: events.at(-1) };
}
const sent = request => JSON.stringify(request.messages);

test('official DeepSeek is asked to check, other models are not sent the field', async () => {
  const { requests } = await run([{ role: 'user', content: '你好' }], official, () => say('好'));
  assert.deepEqual(requests[0].safety_check, { level: 'high' });
  assert.equal(requests[0].tool_choice, 'auto');
  for (const cfg of [{ ...official, model: 'claude-sonnet-5-6' }, { ...base, baseURL: 'https://own.invalid/v1', model: 'own' }]) {
    assert.equal('safety_check' in (await run([{ role: 'user', content: '你好' }], cfg, () => say('好'))).requests[0], false);
  }
});

for (const [name, answer] of [['reply', refusedReply], ['question', refusedInput]]) test(`a refused ${name} stays out of later messages, and is asked in full again`, async () => {
  const messages = [{ role: 'user', content: 'FIRST' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'RISKY-QUESTION' }];
  const refused = await run(messages, official, answer);
  assert.equal(refused.requests.length, 1); assert.equal(refused.done.code, 'CONTENT_FILTER');
  assert.ok(refused.events.some(event => event.type === 'content-filtered'));
  assert.ok(!JSON.stringify(messages).includes('RISKY-ANSWER'));
  const again = await run(structuredClone(messages), official, () => say('好'));
  assert.match(sent(again.requests[0]), /RISKY-QUESTION/);
  messages.push({ role: 'user', content: 'NEXT' });
  const next = await run(messages, official, () => say('好'));
  assert.doesNotMatch(sent(next.requests[0]), /RISKY/); assert.match(sent(next.requests[0]), /FIRST.*NEXT/s);
});

test('a refused tool result is removed; the question and the call stay', async () => {
  const messages = [{ role: 'user', content: 'QUESTION' }];
  const refused = await run(messages, official, useTool, refusedInput);
  assert.match(sent(refused.requests[1]), /RISKY-RESULT/);
  messages.push({ role: 'user', content: 'NEXT' });
  const next = await run(messages, official, () => say('好'));
  assert.doesNotMatch(sent(next.requests[0]), /RISKY/); assert.match(sent(next.requests[0]), /QUESTION.*Echo.*NEXT/s);
});

test('what a refused reply had shown is taken back from the conversation', async () => {
  saveConfig({ ...base, baseURL: 'https://filter.invalid/v1', model: 'fixture' });
  const agent = listAgents()[0];
  const record = createSessionRecord({ coveyCfg: loadConfig(), agent_id: agent.id, cwd: mkdtempSync(join(home, 'w-')), chat_model_config: { type: 'openai_compatible', credential_id: '', model: 'fixture', parameters: { thinking: false } } });
  record.config.naming = { auto: false }; saveSessionRecord(record);
  const events = []; subscribe(record.id, ({ event }) => events.push(event));
  setModelFetcher(async () => refusedReply());
  startChatRun(record.id, agent, { userText: 'QUESTION' }, { desktopHarness: true });
  while (!events.some(event => event.type === 'REPLY_END') || isRunning(record.id)) await delay(3);
  const shown = events.filter(event => /_BLOCK_START$/.test(event.type)).map(event => event.block_id);
  const taken = events.find(event => event.name === 'candidate_retracted').value.block_ids;
  assert.equal(shown.length, 2); assert.deepEqual([...taken].sort(), [...shown].sort());
  const reply = loadSessionRecord(record.id).display.at(-1);
  assert.deepEqual(reply.content, []); assert.equal(reply.error.type, 'content_filter');
});
