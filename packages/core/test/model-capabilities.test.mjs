import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { modelCapabilities } from '../src/model-capabilities.js';
import { chatCompletion, createClient } from '../src/model.js';
import { setModelFetcher } from '../src/model-transport.js';

after(() => setModelFetcher(null));
const SSE = 'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"好"}}\n\ndata: {"type":"message_stop"}\n\n';
async function send(cfg, messages, respond = () => new Response(SSE)) {
  const bodies = [];
  setModelFetcher(async (_url, init) => { bodies.push(JSON.parse(init.body)); return respond(bodies.length); });
  await chatCompletion(createClient({ provider: 'anthropic', baseURL: 'https://api.anthropic.com/v1', apiKey: 'synthetic', ...cfg }), { messages, tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }] });
  return bodies;
}
const history = [
  { role: 'system', content: '系统' }, { role: 'user', content: '做事' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'Read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: '一' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'b', type: 'function', function: { name: 'Read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'b', content: '二' },
];

test('unknown models are not given abilities', () => {
  for (const model of ['', 'deepseek-flash', 'claude-unknown', 'my-claude', 'gpt-6-sol']) assert.deepEqual([modelCapabilities(model).contextWindow, modelCapabilities(model).thinking], [null, null], model);
  assert.equal(modelCapabilities('claude-opus-4-5-20251101').contextWindow, 200_000);
  assert.equal(modelCapabilities('claude-sonnet-4-20250514').contextWindow, 200_000);
  assert.equal(modelCapabilities('anthropic/claude-opus-5-6').contextWindow, 1_000_000);
});

test('models that always think are never asked not to', async () => {
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-fable-5-2']) {
    const [body] = await send({ model, thinking: false, temperature: 0.2 }, history);
    assert.equal(body.thinking, undefined, model);
    assert.equal(body.output_config.effort, 'low');
    assert.equal(body.temperature, undefined);
  }
  const [haiku] = await send({ model: 'claude-haiku-5-5', thinking: false }, history);
  assert.deepEqual(haiku.thinking, { type: 'disabled' });
});

test('each step of a task can read the previous one from the cache, and the history stays as it was', async () => {
  const before = JSON.stringify(history);
  const [body] = await send({ model: 'claude-sonnet-5-6' }, history);
  assert.ok(body.system[0].cache_control);
  const marked = body.messages.map(message => message.content.some(block => block.cache_control));
  assert.deepEqual(marked, [false, false, true, false, true]);
  assert.equal(JSON.stringify(history), before);
});

test('a compatible service that refuses the marker gets the request without it, once', async () => {
  const cfg = { model: 'claude-sonnet-5-6', baseURL: 'https://compatible.example/v1' };
  const refuse = n => n === 1 ? Response.json({ error: { message: 'cache_control: Extra inputs are not permitted' } }, { status: 400 }) : new Response(SSE);
  const bodies = await send(cfg, history, refuse);
  assert.equal(bodies.length, 2);
  assert.doesNotMatch(JSON.stringify(bodies[1]), /cache_control/);
  assert.equal((await send(cfg, history)).length, 1);
});
