// Review panel logic without a window: hunks to rows, comments that follow their line, and the message sent.
// Usage: node --test scripts/test-review-comments.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTs } from './lib/load-ts.mjs';

const store = new Map();
globalThis.localStorage = new Proxy({ getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) }, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
const { anchorAt, locateAnchor, parsePatch, splitRecorded } = await loadTs('packages/desktop/frontend/src/lib/review/diffRows.ts');
const { reviewComments } = await loadTs('packages/desktop/frontend/src/lib/review/comments.ts');
const { reviewMessage } = await loadTs('packages/desktop/frontend/src/lib/review/message.ts');

const patch = ['@@ -10,5 +10,6 @@ function total() {', ' {', '   let sum = 0;', '-  return a;', '+  return sum;', '+  // done', ' }', ' ', '@@ -40,3 +41,3 @@', ' {', '-  old();', '+  fresh();', ' }', '\\ No newline at end of file'].join('\n');

test('rows carry the numbers of both versions', () => {
	const rows = parsePatch(patch);
	assert.deepEqual(rows.map(row => [row.kind, row.old, row.new]), [['hunk', undefined, undefined], ['same', 10, 10], ['same', 11, 11], ['del', 12, undefined], ['add', undefined, 12], ['add', undefined, 13], ['same', 13, 14], ['same', 14, 15], ['hunk', undefined, undefined], ['same', 40, 41], ['del', 41, undefined], ['add', undefined, 42], ['same', 42, 43]]);
	assert.equal(rows[0].text, 'function total() {'); assert.equal(rows[0].skipped, 9); assert.equal(rows[8].skipped, 25);
	assert.deepEqual(parsePatch('@@ -0,0 +1,2 @@\n+a\n+b').map(row => row.new), [undefined, 1, 2]);
	assert.deepEqual(parsePatch('@@ -1,2 +0,0 @@\n-a\n-b').map(row => row.old), [undefined, 1, 2]);
});

test('a comment follows its line, is not taken for a twin, and is outdated once the line is rewritten', () => {
	const rows = parsePatch(patch), sum = anchorAt(rows, 4, 'a.js'), brace = anchorAt(rows, 12, 'a.js'), gone = anchorAt(rows, 3, 'a.js');
	assert.deepEqual([sum.side, sum.line, sum.before, sum.after], ['new', 12, ['  let sum = 0;', '{'], ['  // done', '}', '']]);
	assert.deepEqual([gone.side, gone.line], ['old', 12]);
	const shifted = parsePatch(['@@ -1,2 +1,4 @@', '+// one', '+// two', ' first', ' second', ...patch.split('\n').map(line => line.replace('+10,6', '+12,6').replace('+41,3', '+43,3'))].join('\n'));
	assert.equal(shifted[locateAnchor(shifted, sum)].new, 14); assert.equal(shifted[locateAnchor(shifted, brace)].new, 45, 'the second }, not the first'); assert.equal(shifted[locateAnchor(shifted, gone)].old, 12);
	assert.equal(locateAnchor(parsePatch(patch.replace('+  return sum;', '+  return total;')), sum), -1);
	assert.equal(locateAnchor(parsePatch('@@ -1,2 +1,3 @@\n x\n+}\n y'), brace), -1, 'a lone } somewhere else is not it');
	assert.equal(locateAnchor([], sum), -1);
});

test('comments are written, edited, dropped when empty, kept across restarts and restored after a failed send', () => {
	const rows = parsePatch(patch), at = index => anchorAt(rows, index, 'src/a.js'), all = () => reviewComments.read('s').comments;
	reviewComments.open('s', at(4)); reviewComments.open('s', at(4)); assert.equal(all().length, 1, 'one editor per line');
	reviewComments.type('s', all()[0].id, ' use a clearer name '); reviewComments.save('s', all()[0].id); assert.equal(all()[0].body, 'use a clearer name'); assert.equal('draft' in all()[0], false);
	reviewComments.open('s', at(3)); reviewComments.save('s', all()[1].id); assert.equal(all().length, 1, 'an empty comment is not kept');
	reviewComments.edit('s', all()[0].id); reviewComments.type('s', all()[0].id, 'changed'); reviewComments.cancel('s', all()[0].id); assert.equal(all()[0].body, 'use a clearer name');
	assert.equal(JSON.parse(store.get('covey:review:v1:s')).comments.length, 1);
	const sent = reviewComments.read('s'); reviewComments.clear('s'); assert.equal(store.size, 0); reviewComments.restore('s', sent); assert.equal(all().length, 1);
	const kept = store.size; reviewComments.open('temp-1', at(4)); assert.equal(reviewComments.read('temp-1').comments.length, 1); assert.equal(store.size, kept, 'a temporary chat writes nothing to disk');
	const words = { 'review.message.intro': 'INTRO', 'review.message.line': '{path}:{line}' }, t = (key, values = {}) => words[key]?.replace('{path}', values.path).replace('{line}', values.line) ?? key;
	assert.equal(reviewMessage(all(), 'and add a test', path => path.slice(4), t), 'INTRO\n\n**1. `a.js`:12**\n\n```text noLineNumbers\n  11 |   let sum = 0;\n> 12 |   return sum;\n  13 |   // done\n```\n\nuse a clearer name\n\nand add a test');
});

test('recorded diffs of several files are told apart', () => {
	const files = splitRecorded('--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+--- not a header\n\n--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+b');
	assert.deepEqual(files.map(file => [file.path, file.created, file.added, file.removed]), [['new.txt', true, 1, 0], ['x.txt', false, 1, 1]]);
});
