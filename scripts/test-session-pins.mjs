import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../packages/desktop/frontend/src/lib/sessionPins.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { orderSessionsForSidebar, pinnedAt } = await import('data:text/javascript,' + encodeURIComponent(outputText));

const view = (id, updated, pinned) => ({ session: { id, updated_at: updated, created_at: '2026-01-01T00:00:00.000Z', config: pinned === undefined ? {} : { pinned_at: pinned } } });

test('置顶对话固定在最上方，最近置顶的在前，其余按最近活动排序', () => {
	const list = [
		view('old', '2026-12-01T00:00:00.000Z'),
		view('pinned-early', '2026-11-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'),
		view('new', '2026-12-12T00:00:00.000Z'),
		view('pinned-late', '2026-10-01T00:00:00.000Z', '2026-12-10T00:00:00.000Z'),
		view('cleared', '2026-12-11T00:00:00.000Z', null),
	];
	const order = orderSessionsForSidebar(list).map(item => item.session.id);
	assert.deepEqual(order, ['pinned-late', 'pinned-early', 'new', 'cleared', 'old']);
	assert.equal(list[0].session.id, 'old', '排序不能改动传入的列表');
});

test('置顶时间相同时按最近活动排序；空字符串和缺省都视为未置顶', () => {
	const same = '2026-12-05T00:00:00.000Z';
	const order = orderSessionsForSidebar([view('a', '2026-12-01T00:00:00.000Z', same), view('b', '2026-12-09T00:00:00.000Z', same)]).map(item => item.session.id);
	assert.deepEqual(order, ['b', 'a']);
	assert.equal(pinnedAt(view('x', same, '')), null);
	assert.equal(pinnedAt(view('y', same)), null);
	assert.equal(pinnedAt(view('z', same, same)), same);
});

test('每种界面语言都有置顶相关文案', () => {
	for (const name of ['en', 'en-GB', 'en-US', 'zh', 'zh-HK', 'zh-TW', 'zh-Hant']) {
		const locale = JSON.parse(readFileSync(new URL(`../packages/desktop/frontend/src/i18n/locales/${name}.json`, import.meta.url), 'utf8'));
		for (const value of [locale['session-menu'].pin, locale['session-menu'].unpin, locale.conversationList.pinned, locale.conversationSearch.groups.pinned]) {
			assert.equal(typeof value, 'string', `${name} 缺少置顶文案`);
			assert.ok(value.trim(), `${name} 的置顶文案为空`);
		}
	}
	const zh = JSON.parse(readFileSync(new URL('../packages/desktop/frontend/src/i18n/locales/zh.json', import.meta.url), 'utf8'));
	assert.equal(zh['session-menu'].pin, '置顶');
	assert.equal(zh['session-menu'].unpin, '取消置顶');
});
