// 输入框打码的换算：显示的是遮盖后的文字，真正的内容始终完整；任何编辑都不能把圆点写进原文。
// 密钥样本在运行时生成。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';

import { loadTs } from './lib/load-ts.mjs';

const { applyEdit, draftSpans, renderDraft, snapSelection, toDisplay, toRaw } = await loadTs('packages/desktop/frontend/src/lib/secretDraft.ts');
const key = () => `sk-${randomBytes(16).toString('hex')}`;

/** 像浏览器那样编辑显示的文字，再换算回原文。 */
function box(initial = '') {
	let raw = initial;
	let spans = draftSpans(raw);
	const self = {
		get raw() { return raw; },
		get shown() { return renderDraft(raw, spans); },
		get spans() { return spans; },
		replace(from, to, text, restore) {
			const shown = self.shown;
			const edit = applyEdit(raw, spans, shown.slice(0, from) + text + shown.slice(to), from + text.length, restore);
			raw = edit.raw;
			self.moved = edit.spans;
			spans = draftSpans(raw);
			self.caret = toDisplay(spans, edit.caret);
			return self;
		},
		type(text) { for (const char of text) { const at = self.caret ?? self.shown.length; self.replace(at, at, char); } return self; },
		backspace() { const at = self.caret ?? self.shown.length; return self.replace(Math.max(0, at - 1), at, ''); },
	};
	return self;
}

test('粘贴：立即遮盖，原文完整，光标在后面', () => {
	const secret = key();
	const input = box('用这个').replace(3, 3, secret);
	assert.equal(input.raw, `用这个${secret}`);
	assert.ok(!input.shown.includes(secret.slice(4, 12)));
	assert.equal(input.caret, input.shown.length);
	input.type('，帮我测试');
	assert.equal(input.raw, `用这个${secret}，帮我测试`);
});

test('逐字输入：遮盖后继续输入仍接在密钥后面', () => {
	const secret = key();
	const input = box().type(`密钥 ${secret} 好`);
	assert.equal(input.raw, `密钥 ${secret} 好`);
	assert.ok(!input.shown.includes(secret.slice(4, 10)));
});

test('退格删掉整个密钥；前后的字照常编辑', () => {
	const secret = key();
	const input = box(`a ${secret} bb`);
	const end = input.shown.length;
	// 光标在密钥后面按一次退格
	input.replace(end - 4, end - 3, '');
	assert.equal(input.raw, 'a  bb');
	const twice = box(`xx${' '}${secret}`);
	twice.replace(1, 2, '');
	assert.equal(twice.raw, `x ${secret}`);
});

test('选中一部分密钥替换：整个换掉，不留半截', () => {
	const secret = key();
	const input = box(`k ${secret} end`);
	input.replace(4, 7, 'Z');
	assert.equal(input.raw, 'k Z end');
});

test('选区和光标不会停在圆点中间', () => {
	const secret = key();
	const spans = draftSpans(`k ${secret} end`);
	const maskEnd = 2 + spans[0].mask.length;
	assert.deepEqual(snapSelection(spans, 3, 3, 2), [maskEnd, maskEnd]);
	assert.deepEqual(snapSelection(spans, maskEnd - 1, maskEnd - 1, maskEnd), [2, 2]);
	assert.deepEqual(snapSelection(spans, 4, 5, 0), [2, maskEnd]);
	assert.deepEqual(snapSelection(spans, 0, maskEnd + 2, 0), [0, maskEnd + 2]);
});

test('剪切后粘回同一个输入框，得到的是原文', () => {
	const secret = key();
	const input = box(`a ${secret} b`);
	const mask = input.spans[0].mask;
	const cut = { text: mask, raw: secret };
	input.replace(2, 2 + mask.length, '');
	assert.equal(input.raw, 'a  b');
	input.replace(0, 0, mask, text => text === cut.text ? cut.raw : text);
	assert.equal(input.raw, `${secret}a  b`);
});

test('输入法组字期间位置跟着移动，已遮盖的部分不重算', () => {
	const secret = key();
	const raw = `前${secret}后`;
	const spans = draftSpans(raw);
	const shown = renderDraft(raw, spans);
	const edit = applyEdit(raw, spans, `ni${shown}`, 2);
	assert.equal(edit.raw, `ni${raw}`);
	assert.equal(renderDraft(edit.raw, edit.spans), `ni${shown}`);
});

test('随机编辑 20000 次：原文里从不出现圆点，未碰到的密钥一字不差', () => {
	const pick = list => list[Math.floor(Math.random() * list.length)];
	for (let round = 0; round < 200; round += 1) {
		const input = box();
		let kept = null;
		for (let step = 0; step < 100; step += 1) {
			const size = input.shown.length;
			const from = Math.floor(Math.random() * (size + 1));
			const to = Math.random() < 0.6 ? from : Math.min(size, from + Math.floor(Math.random() * 6));
			const secret = Math.random() < 0.1 ? key() : null;
			input.replace(from, to, secret ?? pick(['a', ' ', '\n', '你好', '密码：', '', 'x1', ' ok ']));
			assert.ok(!input.raw.includes('•'), JSON.stringify(input.raw));
			for (const [index, span] of input.spans.entries()) {
				assert.equal(toDisplay(input.spans, toRaw(input.spans, toDisplay(input.spans, span.end))), toDisplay(input.spans, span.end), String(index));
			}
			if (secret) kept = secret;
		}
		if (kept) {
			const solo = box(`start ${kept} finish`);
			solo.replace(0, 1, 'S').replace(solo.shown.length, solo.shown.length, '!');
			assert.equal(solo.raw, `Start ${kept} finish!`);
		}
	}
});
