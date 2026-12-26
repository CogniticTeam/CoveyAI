// The request that leaves must ask for thinking in the user's language, whatever language the prompts are in.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-thinking-language-'));
process.env.TORA_HOME = home;
const { runAgent } = await import('../src/agent.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { thinkingLanguageRule } = await import('../src/thinking-language.js');

afterEach(() => setModelFetcher(null));
process.on('exit', () => rmSync(home, { recursive: true, force: true }));

test('the interface language is the fallback, and Chinese users get the request in Chinese too', () => {
  assert.match(thinkingLanguageRule('zh-CN'), /think in Simplified Chinese\. 用户用中文提问时/);
  assert.match(thinkingLanguageRule('zh-TW'), /Traditional Chinese.*使用者用中文提問時/);
  assert.doesNotMatch(thinkingLanguageRule('en-US'), /\p{Script=Han}/u);
  assert.doesNotMatch(thinkingLanguageRule(undefined), /not evident/);
});

test('work and chat requests both carry it once, and it does not change between turns', async () => {
  const seen = [];
  setModelFetcher(async (_url, init) => {
    seen.push(JSON.parse(init.body).messages.filter(row => row.role === 'system').map(row => row.content).join('\n'));
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
  });
  const cfg = { provider: 'custom', baseURL: 'https://relay.fixture.invalid/v1', apiKey: 'own-model-fixture-0001', model: 'plain', interfaceLanguage: 'zh', injectProjectContext: false, completionCheck: false };
  for (const extra of [{}, { appMode: 'tochat', tochatMode: 'chat' }]) {
    const from = seen.length, messages = [];
    for (const content of ['你好', 'hello']) {
      messages.push({ role: 'user', content });
      for await (const _ of runAgent({ cfg: { ...cfg, ...extra }, cwd: null, messages, permissionMode: 'default' })) { /* run to the end */ }
    }
    const systems = seen.slice(from);
    assert.ok(systems.length >= 2);
    for (const system of systems) assert.equal(system.split(thinkingLanguageRule('zh')).length, 2);
    assert.equal(new Set(systems).size, 1);
  }
});
