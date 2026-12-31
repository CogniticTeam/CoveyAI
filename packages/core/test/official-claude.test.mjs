// Official Claude models: joined from the quota answer, sent with the right effort, thinking echoed back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinModelAllowed, getBuiltinModels, setBuiltinCatalog, withPoolModels } from '../src/builtin-models.js';
import { chatCompletion, createClient, thinkingParameterProperties } from '../src/model.js';

const flash = { id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', context: 1048576, modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], enabled: true };
const claude = id => ({ id, name: id, provider: 'anthropic', context: 1e6, maxOutput: 64000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], allowed: true });

test('Claude is listed only while the service offers it', () => {
	assert.deepEqual(getBuiltinModels().map(model => model.id), ['deepseek-flash'], 'before the catalog is loaded');
	assert.equal(builtinModelAllowed('claude-haiku-5-5', 'tocode'), true, 'the service decides until then');
	assert.equal(builtinModelAllowed('gpt-6-sol', 'tocode'), false);
	const off = { models: [flash] };
	assert.deepEqual(withPoolModels(off), off);
	setBuiltinCatalog(withPoolModels(off).models);
	assert.equal(builtinModelAllowed('claude-haiku-5-5', 'tocode'), false);
	const joined = withPoolModels({ models: [flash], modelPool: { enabled: true, models: [claude('claude-haiku-5-5'), claude('claude-fable-5-2'), claude('gpt-6.2-sol')] } });
	assert.deepEqual(joined.models.map(model => [model.id, !!model.pool]), [['deepseek-flash', false], ['claude-haiku-5-5', true], ['claude-fable-5-2', true]]);
	setBuiltinCatalog(joined.models);
	assert.deepEqual(getBuiltinModels().map(model => model.id), ['deepseek-flash', 'claude-haiku-5-5', 'claude-fable-5-2']);
	assert.equal(builtinModelAllowed('claude-fable-5-2', 'tocode'), true);
});

test('effort follows the choice, and earlier thinking goes back with the message', async () => {
	const levels = model => thinkingParameterProperties({ provider: 'tochat-official', model }).thinkingEffort;
	assert.equal(levels('claude-opus-5-6').default, 'medium');
	assert.equal(levels('claude-fable-5-2').default, 'high');
	const bodies = [], original = globalThis.fetch;
	globalThis.fetch = async (_url, init) => {
		bodies.push(JSON.parse(init.body));
		return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
	};
	try {
		const items = [{ type: 'reasoning', id: 'thinking_0', encrypted_content: 'sig', summary: [], tora_provider: 'anthropic' }];
		const messages = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b', tora_response_items: items }, { role: 'user', content: 'c' }];
		const client = extra => createClient({ provider: 'tochat-official', protocol: 'chat', baseURL: 'https://api.test/tochat/v1', apiKey: 'session', appMode: 'tocode', tochatMode: 'work', ...extra });
		for (const extra of [{ model: 'claude-sonnet-5-6', thinking: true, thinkingEffort: 'max' }, { model: 'claude-sonnet-5-6', thinking: true }, { model: 'claude-haiku-5-5', thinking: false }]) await chatCompletion(client(extra), { messages });
		assert.deepEqual(bodies.map(body => body.reasoning_effort), ['max', 'medium', 'low']);
		assert.ok(bodies.every(body => body.messages[1].tora_response_items?.[0].encrypted_content === 'sig'));
	} finally { globalThis.fetch = original; }
});
