// DeepSeek Flash 思考强度：任何档位（含关闭思考）都必须换成官方网关接受的值，
// 关闭思考时不能再报“此模型不支持该思考强度”。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'covey-deepseek-effort-'));
process.env.TORA_HOME = home;
const { createClient, chatCompletion, nearestEffort, deepSeekThinkingExtra } = await import('../src/model.js');
const { setModelFetcher } = await import('../src/model-transport.js');
const { validateToChatBody } = await import('../../auth-worker/src/tochat.js');

afterEach(() => setModelFetcher(null));
process.on('exit', () => rmSync(home, { recursive: true, force: true }));

const official = { provider: 'tochat-official', baseURL: 'https://api.cogniticteam.com/tochat/v1', apiKey: 'fixture-token', model: 'deepseek-flash' };
const LEVELS = [undefined, 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'bogus'];

/** 模拟官方网关：用服务端真实的 validateToChatBody 校验，失败时按网关格式返回 400。 */
function gateway({ legacyOnce = false } = {}) {
  const seen = [];
  let legacy = legacyOnce;
  setModelFetcher(async (url, init) => {
    const body = JSON.parse(init.body);
    // legacyOnce：第一次请求还原修复前客户端的行为（关闭思考时带 reasoning_effort:'none'）。
    if (legacy && body.thinking?.type === 'disabled') { body.reasoning_effort = 'none'; legacy = false; }
    seen.push(body);
    try { validateToChatBody(body, 'chat'); }
    catch (error) { return Response.json({ detail: error.message }, { status: 400 }); }
    return Response.json({ choices: [{ message: { role: 'assistant', content: `ok:${body.reasoning_effort ?? 'off'}` } }] });
  });
  return seen;
}

test('nearestEffort maps unsupported levels to the closest DeepSeek level', () => {
  const ds = ['low', 'high', 'max'];
  assert.equal(nearestEffort(ds, 'medium'), 'high');
  assert.equal(nearestEffort(ds, 'xhigh'), 'max');
  assert.equal(nearestEffort(ds, 'minimal'), 'low');
  assert.equal(nearestEffort(ds, 'none'), 'low');
  assert.equal(nearestEffort(ds, 'bogus'), 'high');
  for (const level of ds) assert.equal(nearestEffort(ds, level), level);
  assert.equal(nearestEffort(['low', 'medium', 'high'], 'max'), 'high');
});

test('thinking off never sends a reasoning_effort the gateway rejects', () => {
  for (const thinkingEffort of LEVELS) {
    assert.deepEqual(deepSeekThinkingExtra({ thinking: false, thinkingEffort }), { thinking: { type: 'disabled' } });
    const on = deepSeekThinkingExtra({ thinking: true, thinkingEffort });
    assert.equal(on.thinking.type, 'enabled');
    assert.ok(['low', 'high', 'max'].includes(on.reasoning_effort), `${thinkingEffort} -> ${on.reasoning_effort}`);
  }
});

test('every thinking choice for official DeepSeek Flash passes the real gateway validator', async () => {
  const seen = gateway();
  for (const thinking of [true, false]) for (const thinkingEffort of LEVELS) {
    const { message } = await chatCompletion(createClient({ ...official, thinking, thinkingEffort }), { messages: [{ role: 'user', content: 'hi' }] });
    assert.match(String(message.content), /^ok:/, `thinking=${thinking} effort=${thinkingEffort}`);
  }
  assert.equal(seen.length, LEVELS.length * 2, 'no retries or fallbacks needed');
});

test('thinking off on DeepSeek Flash: the gateway accepts the old wire, and the current wire sends no effort', async () => {
  const seen = gateway({ legacyOnce: true });
  const ask = async () => {
    const client = createClient({ ...official, temperature: 0.5, thinking: false, thinkingEffort: 'low' });
    const { message } = await chatCompletion(client, { messages: [{ role: 'user', content: '1+1?' }] });
    return String(message?.content || '');
  };
  // The gateway (validateToChatBody, 12-15) treats reasoning_effort:"none" with thinking disabled as no effort.
  assert.equal(await ask(), 'ok:none');
  // Today's client sends no effort at all when thinking is off.
  assert.equal(await ask(), 'ok:off');
  const last = seen.at(-1);
  assert.deepEqual(last.thinking, { type: 'disabled' });
  assert.equal(Object.hasOwn(last, 'reasoning_effort'), false);
});
