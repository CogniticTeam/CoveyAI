// Formula delimiters on Desktop follow the iOS rules (ios/Tests/MathMarkupTests.swift has the same cases).
// Usage: node --test scripts/test-math-markup.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTs } from './lib/load-ts.mjs';

const { normalizeMath, pendingMath, withoutPendingMath } = await loadTs('packages/desktop/frontend/src/lib/mathMarkup.ts');

test('all delimiters within text', () => {
	assert.equal(normalizeMath('设 \\(x^2\\) 与 $y_1$，还有 $$z$$ 成立'), '设 $$x^2$$ 与 $$y_1$$，还有 $$z$$ 成立');
	assert.equal(normalizeMath('$x$的值，$2$，$-3$，$5\\%$'), '$$x$$的值，$$2$$，$$-3$$，$$5\\%$$');
	assert.equal(normalizeMath('$\\text{速度} = \\frac{s}{t}$'), '$$\\text{速度} = \\frac{s}{t}$$');
	assert.equal(normalizeMath('先 \\(a +\nb\\) 后'), '先 $$a +\nb$$ 后');
});
test('prices, code and escapes are left alone', () => {
	for (const text of ['It costs $5 to $10.', '$5 and $6', '$5/$10', 'US$5 或 CA$6', '价格从 $5 涨到 $8', '价格$5，涨到$', '$5 or 6 dollars$', '\\$5 和 \\$6',
		'`$x$` 与 ``\\(y\\)``', '[a](https://a.com/?a=$b$c)', '$HOME and $PATH', '$HOME/$USER', '见 \\[1\\] 和 \\[注\\]', '$ x $', 'a$b$c',
		'```sh\necho $x$ \\(y\\)\n$$\n```', '~~~\n$$\nx\n~~~', '> ```\n> $x$\n> ```', '说明：\n\n    $x$ \\[y\\]\n\n后文']) assert.equal(normalizeMath(text), text);
});
test('formulas on lines of their own', () => {
	assert.equal(normalizeMath('$$\nx = 1\n- 2\n$$\n后文'), '$$\nx = 1\n- 2\n$$\n后文');
	assert.equal(normalizeMath('因此有：\\[x\\] 其中 $y$'), '因此有：\n$$\nx\n$$\n其中 $$y$$');
	assert.equal(normalizeMath('$$x$$，'), '$$\nx\\text{,}\n$$');
	assert.equal(normalizeMath('\\[\na\n\\]'), '$$\na\n$$');
	assert.equal(normalizeMath('$$ 没有结束\n正文'), '\\$\\$ 没有结束\n正文');
	assert.equal(normalizeMath('1. $$\nx\n$$'), '1. $$x$$');
	assert.equal(normalizeMath('- 有 \\[z\\]\n- 下一项'), '- 有 \n  $$\n  z\n  $$\n- 下一项');
	assert.equal(normalizeMath('> \\[z\\]'), '> $$\\displaystyle z$$');
});
test('table cells keep their formulas', () => {
	assert.equal(normalizeMath('| $|x|$ | \\(\\frac{1}{2}\\) |\n| $5 | $6 |'), '| $$\\vert x\\vert$$ | $$\\frac{1}{2}$$ |\n| $5 | $6 |');
});
test('an unfinished formula is held back at every step, and what shows only grows', () => {
	const text = '设 $x_1$ 与 \\(y\\)，价格 $5 起：\n\n$$\n\\frac{a}{b}\n$$\n\n- 有 \\[z\\]。\n\n```\n$q\n```\n完';
	let shown = '';
	for (let count = 1; count <= text.length; count += 1) {
		const now = normalizeMath(withoutPendingMath(text.slice(0, count)));
		assert.ok(now.startsWith(shown), `${count}: ${JSON.stringify(shown)} -> ${JSON.stringify(now)}`);
		assert.equal((now.replace(/```[^]*/, '').match(/\$\$/g) ?? []).length % 2, 0, now);
		shown = now;
	}
	assert.equal(shown, normalizeMath(text));
	for (const done of [text, 'It costs $5 to', '```\n$x', '价格 $5 起']) assert.equal(pendingMath(done), -1);
	assert.ok(pendingMath('设 $x') >= 0); assert.ok(pendingMath('设 \\') >= 0);
});
