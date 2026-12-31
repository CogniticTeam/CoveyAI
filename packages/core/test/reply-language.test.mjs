// The request that leaves must tie the language of answer and thinking to the person's own words, not to the interface.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-reply-language-'));
process.env.TORA_HOME = home;
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { REPLY_LANGUAGE_RULE, REPLY_LANGUAGE_NOTE, markAutomaticMessage } = await import('../src/reply-language.js');

afterEach(() => setModelFetcher(null));
process.on('exit', () => rmSync(home, { recursive: true, force: true }));

const base = { provider: 'custom', baseURL: 'https://relay.fixture.invalid/v1', apiKey: 'own-model-fixture-0001', model: 'plain', injectProjectContext: false, completionCheck: false };
const text = content => typeof content === 'string' ? content : content.map(part => part.text ?? '').join('\n');
async function send(options) {
  const seen = [];
  setModelFetcher(async (_url, init) => {
    seen.push(JSON.parse(init.body).messages);
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
  });
  for await (const _ of runAgent({ cwd: null, permissionMode: 'default', ...options })) { /* run to the end */ }
  assert.ok(seen.length);
  return seen.at(-1);
}
const systemOf = rows => rows.filter(row => row.role === 'system').map(row => text(row.content)).join('\n');

test('every mode carries the rule once, and neither the interface language nor the message changes it', async () => {
  for (const mode of [{}, { coveyMode: true }, { appMode: 'tochat', tochatMode: 'chat' }]) {
    const systems = [];
    for (const interfaceLanguage of ['zh', 'en-US', 'ja', undefined]) for (const content of ['你好', 'hello', 'привет']) {
      systems.push(systemOf(await send({ cfg: { ...base, ...mode, interfaceLanguage }, messages: [{ role: 'user', content }], desktopHarness: true })));
    }
    assert.equal(systems[0].split(REPLY_LANGUAGE_RULE).length, 2);
    assert.equal(new Set(systems).size, 1);
  }
});

test('the Chinese notes Covey adds to a message end with whose language counts', async () => {
  for (const coveyMode of [true, false]) {
    const messages = [{ role: 'user', content: 'Why is the sky blue?' }];
    const sent = await send({ cfg: { ...base, coveyMode, interfaceLanguage: 'zh' }, messages, desktopHarness: true, desktopMemory: { query: 'sky' } });
    const last = text(sent.at(-1).content);
    assert.ok(last.startsWith('Why is the sky blue?'));
    assert.match(last, /本轮工作环境与召回资料/);
    assert.ok(last.endsWith(REPLY_LANGUAGE_NOTE));
    // The conversation itself keeps only what the person wrote.
    assert.equal(messages.find(row => row.role === 'user').content, 'Why is the sky blue?');
  }
  const file = await send({ cfg: base, messages: [{ role: 'user', content: 'Summarize\n\n<file>合同正文</file>', harness_user_text: 'Summarize' }], desktopHarness: true });
  assert.ok(text(file.at(-1).content).endsWith(REPLY_LANGUAGE_NOTE));
});

test('automatic messages in the user role are marked, the person\'s own are not', async () => {
  const resume = { role: 'user', harness_resume: 'r1', content: '继续执行本会话上一个未完成任务' };
  const sent = await send({ cfg: base, messages: [{ role: 'user', content: 'Fix the test' }, { role: 'assistant', content: 'Working' }, resume], desktopHarness: true });
  assert.match(text(sent.at(-1).content), /^继续执行[\s\S]*not written by the user/);
  assert.equal(resume.content, '继续执行本会话上一个未完成任务');
  const own = { role: 'user', content: 'hello' };
  assert.equal(markAutomaticMessage(own), own);
});
