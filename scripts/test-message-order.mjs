// 单元测试：用户消息里附件的位置、旧记录兼容，以及任务过程里截图留在所属步骤。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './lib/load-ts.mjs';

const { orderedUserContent, attachmentRuns, mergeToolRounds } = await loadTs('packages/desktop/frontend/src/lib/messageOrder.ts');
const text = value => ({ type: 'text', text: value });
const image = id => ({ type: 'data', id });
const names = blocks => blocks.map(block => block.id ?? block.text);

test('带顺序标记的消息原样显示', () => {
	const content = [text('前'), image('a'), text('后'), image('b')];
	assert.deepEqual(names(orderedUserContent({ content, metadata: { content_order: 'input' } })), ['前', 'a', '后', 'b']);
});

test('旧记录的附件回到文字之前，多张图片先后不变，空文字块不显示', () => {
	assert.deepEqual(names(orderedUserContent({ content: [text('问题'), image('a'), image('b')], metadata: {} })), ['a', 'b', '问题']);
	assert.deepEqual(names(orderedUserContent({ content: [text(''), image('a')] })), ['a']);
	assert.deepEqual(names(orderedUserContent({ content: [text('只有文字')] })), ['只有文字']);
});

test('相邻附件排成一行，被文字隔开的各自成行', () => {
	const runs = attachmentRuns([image('a'), image('b'), text('中'), image('c')]);
	assert.deepEqual(runs.map(run => [run.attachments, names(run.blocks)]), [[true, ['a', 'b']], [false, ['中']], [true, ['c']]]);
});

test('工具汇总：没有图片时仍是末尾一行，有图片的步骤就地收行', () => {
	const tools = (...calls) => ({ type: 'group', calls });
	const merge = blocks => mergeToolRounds(blocks, block => block.calls ?? null, call => call.endsWith('!'), calls => tools(...calls))
		.map(block => block.calls ? `[${block.calls}]` : block.text);
	assert.deepEqual(merge([text('1'), tools('a'), text('2'), tools('b')]), ['1', '2', '[a,b]']);
	assert.deepEqual(merge([text('1'), tools('a'), text('2'), tools('b!'), text('3'), tools('c')]), ['1', '2', '[a,b!]', '3', '[c]']);
	assert.deepEqual(merge([text('1')]), ['1']);
});
