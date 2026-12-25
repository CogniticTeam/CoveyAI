// Composer ghost-text engine: debounce, cancellation, stale results, cache, type-through, Esc, off switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const ts = createRequire(new URL('../../package.json', import.meta.url))('typescript');
const source = readFileSync(new URL('./smartInput.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } }).outputText;
const module = { exports: {} };
runInNewContext(code, { module, exports: module.exports, setTimeout, clearTimeout, AbortController, Date, Map, Set, Promise });
const { SuggestionEngine, suggestTurns, SMART_INPUT_DELAY_MS } = module.exports;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function harness({ delayMs = 20, answer = draft => `${draft}…`, latency = 5 } = {}) {
	const shown = [], calls = [];
	const engine = new SuggestionEngine({
		delayMs,
		onChange: s => shown.push(s ? s.text : null),
		fetcher: (request, signal) => {
			const call = { request, aborted: false };
			calls.push(call);
			signal.addEventListener('abort', () => { call.aborted = true; });
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => resolve(typeof answer === 'function' ? answer(request.draft) : answer), typeof latency === 'function' ? latency(request.draft) : latency);
				signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
			});
		},
	});
	const input = (draft, extra = {}) => ({ scope: 's1', contextKey: 'c1', draft, eligible: true, build: () => ({ draft, turns: [], mode: 'code' }), ...extra });
	return { engine, shown, calls, input };
}

test('defaults: 350 ms pause', () => assert.equal(SMART_INPUT_DELAY_MS, 350));

test('fast typing sends one request, after the pause, for the last text', async () => {
	const { engine, calls, shown, input } = harness();
	for (const draft of ['帮', '帮我', '帮我优', '帮我优化', '帮我优化一下']) { engine.update(input(draft)); await sleep(5); }
	assert.equal(calls.length, 0, 'no request while typing');
	await sleep(60);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].request.draft, '帮我优化一下');
	assert.equal(shown.at(-1), '帮我优化一下…');
	assert.equal(engine.requests, 1);
});

test('a newer draft aborts the older request and its late result is never shown', async () => {
	const { engine, calls, shown, input } = harness({ latency: draft => draft === '检查一下' ? 80 : 5 });
	engine.update(input('检查一下'));
	await sleep(30);
	assert.equal(calls.length, 1);
	engine.update(input('检查一下代码'));
	assert.equal(calls[0].aborted, true);
	await sleep(120);
	assert.deepEqual(shown.filter(Boolean), ['检查一下代码…']);
});

test('a result that resolves after the draft changed is dropped even if not aborted in time', async () => {
	let release;
	const shown = [];
	const engine = new SuggestionEngine({ delayMs: 1, onChange: s => shown.push(s?.text ?? null), fetcher: () => new Promise(resolve => { release = resolve; }) });
	engine.update({ scope: 's', contextKey: 'c', draft: '旧的内容', eligible: true, build: () => ({}) });
	await sleep(10);
	engine.update({ scope: 's', contextKey: 'c', draft: '新的内容', eligible: true, build: () => ({}) });
	release('旧建议');
	await sleep(10);
	assert.ok(!shown.includes('旧建议'));
});

test('typing the suggestion keeps the rest without a new request; a mismatch hides it', async () => {
	const { engine, calls, shown, input } = harness({ answer: '当前页面的布局' });
	engine.update(input('帮我优化一下'));
	await sleep(50);
	assert.equal(shown.at(-1), '当前页面的布局');
	engine.update(input('帮我优化一下当前'));
	assert.equal(shown.at(-1), '页面的布局');
	engine.update(input('帮我优化一下当前页面'));
	assert.equal(shown.at(-1), '的布局');
	assert.equal(calls.length, 1);
	engine.update(input('帮我优化一下当前页面X'));
	assert.equal(shown.at(-1), null);
});

test('the same draft and context come from the cache, empty answers included', async () => {
	const { engine, calls, shown, input } = harness({ answer: draft => draft === '无话可说啊' ? '' : '并运行测试' });
	engine.update(input('检查一下'));
	await sleep(50);
	engine.update(input('检查一下吧'));
	await sleep(50);
	engine.update(input('检查一下'));
	assert.equal(shown.at(-1), '并运行测试');
	engine.update(input('无话可说啊'));
	await sleep(50);
	engine.update(input('检查一下'));
	engine.update(input('无话可说啊'));
	await sleep(50);
	assert.equal(calls.length, 3, 'cache hits, empty answer remembered');
	engine.update(input('检查一下', { contextKey: 'c2' }));
	await sleep(50);
	assert.equal(calls.length, 4, 'a new message changes the context, so the cache does not apply');
});

test('Esc hides it and does not ask again for the same draft', async () => {
	const { engine, calls, shown, input } = harness();
	engine.update(input('检查一下'));
	await sleep(50);
	engine.dismiss(input('检查一下'));
	assert.equal(shown.at(-1), null);
	engine.update(input('检查一下'));
	await sleep(50);
	assert.equal(shown.at(-1), null);
	assert.equal(calls.length, 1);
	engine.update(input('检查一下吧'));
	await sleep(50);
	assert.equal(calls.length, 2);
});

test('IME composing, caret away from the end or the switch turned off stop everything at once', async () => {
	const { engine, calls, shown, input } = harness({ latency: 40 });
	engine.update(input('nihao', { eligible: false }));
	await sleep(50);
	assert.equal(calls.length, 0, 'no request while composing');
	engine.update(input('你好呀'));
	await sleep(30);
	assert.equal(calls.length, 1);
	engine.update(input('你好呀', { eligible: false }));
	assert.equal(calls[0].aborted, true, 'off aborts the request in flight');
	await sleep(60);
	assert.ok(!shown.some(Boolean));
	assert.equal(engine.busy, false);
});

test('switching conversations clears the suggestion immediately', async () => {
	const { engine, shown, input } = harness();
	engine.update(input('检查一下'));
	await sleep(50);
	assert.ok(shown.at(-1));
	engine.update(input('检查一下', { scope: 's2' }));
	assert.equal(shown.at(-1), null);
});

test('too little text is not guessed from; an empty box is allowed for prediction', async () => {
	const { engine, calls, input } = harness({ answer: '运行项目并检查实际效果' });
	engine.update(input('帮'));
	engine.update(input('  '));
	await sleep(50);
	assert.equal(calls.length, 0);
	engine.update(input(''));
	await sleep(50);
	assert.equal(calls.length, 1);
});

test('turns carry text and tool names only', () => {
	const turns = suggestTurns([
		{ role: 'user', content: [{ type: 'text', text: '修复登录' }, { type: 'data', source: {} }] },
		{ role: 'assistant', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'tool_call', name: 'Edit' }, { type: 'tool_result', output: 'huge' }, { type: 'tool_call', name: 'Edit' }, { type: 'text', text: '已修复' }], finished_reason: 'completed' },
		{ role: 'system', content: [{ type: 'text', text: 'x' }] },
	]);
	assert.deepEqual(JSON.parse(JSON.stringify(turns)), [{ role: 'user', text: '修复登录' }, { role: 'assistant', text: '已修复', tools: ['Edit'] }]);
});
