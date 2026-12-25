// 桌面端语音输入：DeepSeek 优先、智谱回退的路由测试（全部 mock，不发真实请求）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const home = mkdtempSync(join(tmpdir(), 'covey-voice-'));
process.env.TORA_HOME = home;
const { transcribeSamples, voiceStatus } = await import('../voice.js');
const ORIGIN = 'https://fixture.invalid';
const samples = new Float32Array(16000); // 1s 静音
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function recorder(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    const form = init.body;
    calls.push({ url, auth: init.headers.authorization, model: form.get('model'), file: form.get('file') });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, fetch };
}
const setKey = (key) => { mkdirSync(join(home, 'voice'), { recursive: true }); writeFileSync(join(home, 'voice', 'voice-config.json'), JSON.stringify({ glmAsrKey: key })); };
const clearKey = () => rmSync(join(home, 'voice'), { recursive: true, force: true });

test('已登录时请求发往 DeepSeek 路径，带登录 token 和 WAV 文件', async () => {
  clearKey();
  const r = recorder([json(200, { text: ' 你好 ', duration_ms: 1000 })]);
  assert.equal(await transcribeSamples(samples, { token: 'tok', origin: ORIGIN + '/', fetch: r.fetch }), '你好');
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, `${ORIGIN}/tochat/audio/transcriptions`);
  assert.equal(r.calls[0].auth, 'Bearer tok');
  assert.equal(r.calls[0].model, null);
  const head = new TextDecoder().decode(new Uint8Array(await r.calls[0].file.arrayBuffer()).slice(0, 12));
  assert.ok(head.startsWith('RIFF') && head.endsWith('WAVE'));
});

test('已登录且有自用 GLM Key 时仍先走 DeepSeek', async () => {
  setKey('glm-fixture');
  const r = recorder([json(200, { text: 'ok' })]);
  await transcribeSamples(samples, { token: 'tok', origin: ORIGIN, fetch: r.fetch });
  assert.equal(r.calls[0].url, `${ORIGIN}/tochat/audio/transcriptions`);
  clearKey();
});

for (const [name, failure] of [['503', json(503, { detail: 'DeepSeek 语音服务暂不可用，请稍后重试' })], ['404 旧服务端', json(404, { detail: 'Not Found' })], ['429', json(429, { detail: '语音请求过于频繁' })], ['网络中断', new TypeError('fetch failed')]]) {
  test(`DeepSeek ${name} 时回退智谱 Covey 网关`, async () => {
    clearKey();
    let fellBack = null;
    const r = recorder([failure, json(200, { text: '回退结果' })]);
    assert.equal(await transcribeSamples(samples, { token: 'tok', origin: ORIGIN, fetch: r.fetch, onFallback: (e) => { fellBack = e; } }), '回退结果');
    assert.deepEqual(r.calls.map((c) => c.url), [`${ORIGIN}/tochat/audio/transcriptions`, `${ORIGIN}/asr/v1/audio/transcriptions`]);
    assert.equal(r.calls[1].auth, 'Bearer tok');
    assert.equal(r.calls[1].model, 'glm-asr-2512');
    assert.ok(fellBack);
  });
}

test('回退时有自用 GLM Key 则直连智谱', async () => {
  setKey('glm-fixture');
  const r = recorder([json(502, { detail: 'x' }), json(200, { text: 'byok' })]);
  assert.equal(await transcribeSamples(samples, { token: 'tok', origin: ORIGIN, fetch: r.fetch }), 'byok');
  assert.equal(r.calls[1].url, 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions');
  assert.equal(r.calls[1].auth, 'Bearer glm-fixture');
  clearKey();
});

for (const status of [400, 401, 403, 413]) {
  test(`DeepSeek ${status} 不回退，直接报服务端说明`, async () => {
    clearKey();
    const r = recorder([json(status, { detail: `说明${status}` })]);
    await assert.rejects(transcribeSamples(samples, { token: 'tok', origin: ORIGIN, fetch: r.fetch }), new RegExp(`说明${status}`));
    assert.equal(r.calls.length, 1);
  });
}

test('回退也失败时报 DeepSeek 的原始错误', async () => {
  clearKey();
  const r = recorder([json(503, { detail: 'DeepSeek 语音服务暂不可用，请稍后重试' }), json(503, { detail: { message: 'zhipu down' } })]);
  await assert.rejects(transcribeSamples(samples, { token: 'tok', origin: ORIGIN, fetch: r.fetch }), /DeepSeek 语音服务暂不可用/);
  assert.equal(r.calls.length, 2);
});

test('未登录：有 GLM Key 直连智谱，无 Key 报错且不发请求', async () => {
  setKey('glm-fixture');
  const r = recorder([json(200, { text: 'local' })]);
  assert.equal(await transcribeSamples(samples, { token: null, origin: ORIGIN, fetch: r.fetch }), 'local');
  assert.equal(r.calls[0].url, 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions');
  clearKey();
  const r2 = recorder([]);
  await assert.rejects(transcribeSamples(samples, { token: null, fetch: r2.fetch }), /未登录/);
  assert.equal(r2.calls.length, 0);
});

test('误触（<0.2s）不发请求；状态通道标为 deepseek', async () => {
  clearKey();
  const r = recorder([]);
  assert.equal(await transcribeSamples(new Float32Array(100), { token: 'tok', fetch: r.fetch }), '');
  assert.equal(r.calls.length, 0);
  assert.equal(voiceStatus({ token: 'tok' }).channel, 'deepseek');
  assert.equal(voiceStatus({}).modelReady, false);
});
