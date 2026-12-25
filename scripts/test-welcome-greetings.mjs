import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readLocale } from './lib/locales.mjs';

const require = createRequire(new URL('../packages/desktop/frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../packages/desktop/frontend/src/lib/greetings.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { daySlot, greetingIds, greetingText, pickGreetingId, SALUTATION_ID } = await import('data:text/javascript,' + encodeURIComponent(outputText));

const catalogs = ['en', 'en-US', 'en-GB', 'zh', 'zh-HK', 'zh-TW', 'zh-Hant'];
const locale = (name) => readLocale(name).chat;
const listKeys = ['greetingLines', 'greetingMorningLines', 'greetingAfternoonLines', 'greetingEveningLines', 'greetingNightLines'];
// Removed features must not come back through welcome copy.
const retired = /智能体角色|智能體角色|Agent Role|飞书|飛書|Feishu|Lark|官方插件|Apple Intelligence|Apple 模型/i;

test('每种语言都有 16 句通用欢迎语和每个时段 3 句，不重复、不空、无插值', () => {
	for (const name of catalogs) {
		const chat = locale(name);
		assert.equal(chat.greetingLines.length, 16, `${name} 通用欢迎语数量`);
		for (const key of listKeys.slice(1)) assert.equal(chat[key].length, 3, `${name}.${key} 数量`);
		const all = listKeys.flatMap(key => chat[key]);
		assert.equal(new Set(all).size, all.length, `${name} 有重复的欢迎语`);
		for (const line of all) {
			assert.ok(line.trim() && line.length <= 60, `${name} 欢迎语为空或过长: ${line}`);
			assert.doesNotMatch(line, /\{\{|\}\}/, `${name} 欢迎语不应含插值: ${line}`);
			assert.doesNotMatch(line, retired, `${name} 欢迎语提到了已删除的功能: ${line}`);
		}
		// Every part of the day offers the salutation plus at least 19 lines.
		for (const slot of ['morning', 'afternoon', 'evening', 'night']) {
			assert.ok(greetingIds(slot, chat.greetingLines.length, 3).length >= 20);
		}
	}
});

test('时段划分保持原有规则', () => {
	assert.deepEqual([4, 5, 11, 12, 17, 18, 22, 23, 0].map(daySlot),
		['night', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night']);
});

test('随机轮换永远不会连续两次相同，并能覆盖全部候选', () => {
	const ids = greetingIds('morning', 16, 3);
	let last = null;
	const seen = new Set();
	let seed = 7;
	const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
	for (let index = 0; index < 5000; index += 1) {
		const id = pickGreetingId(ids, last, random);
		assert.notEqual(id, last, `第 ${index} 次与上一次重复`);
		assert.ok(ids.includes(id));
		seen.add(id);
		last = id;
	}
	assert.equal(seen.size, ids.length, '有欢迎语从未出现');
	// Edge values of random() still avoid the previous line.
	for (const value of [0, 0.999999]) {
		for (const previous of [SALUTATION_ID, 'general.0', 'general.15', 'morning.2', null]) {
			assert.notEqual(pickGreetingId(ids, previous, () => value), previous);
		}
	}
	assert.equal(pickGreetingId([SALUTATION_ID], SALUTATION_ID), SALUTATION_ID, '只有一个候选时允许重复');
});

test('按 id 取文案：语言切换保持同一句，失效 id 回退到问候', () => {
	const en = locale('en');
	const zh = locale('zh');
	const slotLines = (chat) => ({ morning: chat.greetingMorningLines, afternoon: chat.greetingAfternoonLines, evening: chat.greetingEveningLines, night: chat.greetingNightLines });
	assert.equal(greetingText('general.2', en.greetingLines, slotLines(en)), en.greetingLines[2]);
	assert.equal(greetingText('general.2', zh.greetingLines, slotLines(zh)), zh.greetingLines[2]);
	assert.equal(greetingText('night.1', zh.greetingLines, slotLines(zh)), zh.greetingNightLines[1]);
	assert.equal(greetingText('general.99', en.greetingLines, slotLines(en)), null);
	assert.equal(greetingText(SALUTATION_ID, en.greetingLines, slotLines(en)), null);
});
