// 全文搜索：规范化规则（中日英文、大小写、全半角、空白）、命中定位、索引缓存与性能。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findMatchRanges, matchSnippet, normalizeSearchText, searchTerms } from '../src/search-text.js';

const home = mkdtempSync(join(tmpdir(), 'covey-session-search-'));
process.env.TORA_HOME = home;
const store = await import('../src/asapi/store.js');
after(() => rmSync(home, { recursive: true, force: true }));

const text = (id, role, value) => ({ id, role, content: [{ type: 'text', text: value }] });
let seq = 0;
function seed(name, display, updated = `2026-12-${String(10 + (seq % 15)).padStart(2, '0')}T00:00:00.000Z`) {
	seq += 1;
	const record = store.createSessionRecord({ agent_id: 'agent-a', coveyCfg: {} });
	record.config.name = name;
	record.display = display;
	store.saveSessionRecord(record);
	const saved = store.loadSessionRecord(record.id);
	saved.updated_at = updated;
	store.saveSessionRecord(saved, { touch: false });
	return record.id;
}

test('规范化：大小写、全角半角、半角片假名、各种空白', () => {
	assert.equal(normalizeSearchText('Hello　ＷＯＲＬＤ\t\n１２３'), 'hello world 123');
	assert.equal(normalizeSearchText('ｶﾀｶﾅ'), 'カタカナ');
	assert.deepEqual(searchTerms('  Budget   预算 budget '), ['budget', '预算']);
	assert.deepEqual(searchTerms('   '), []);
});

test('命中范围映射回原文，跨越被折叠的空白和全角字符', () => {
	const source = 'Q4 ＢＵＤＧＥＴ 复盘：预算\n\n超支';
	const ranges = findMatchRanges(source, searchTerms('budget 预算'));
	assert.deepEqual(ranges.map(([a, b]) => source.slice(a, b)), ['ＢＵＤＧＥＴ', '预算']);
	// 带表情（代理对）也不会错位。
	const emoji = '🚀 Launch plan 🚀 launch';
	assert.deepEqual(findMatchRanges(emoji, ['launch']).map(([a, b]) => emoji.slice(a, b)), ['Launch', 'launch']);
	const snippet = matchSnippet(`${'很长的前文。'.repeat(20)}这里提到了关键词，后面还有${'很多内容。'.repeat(40)}`, ['关键词']);
	assert.match(snippet, /^….*关键词.*…$/);
	assert.ok([...snippet].length < 150);
});

test('搜索标题和消息内容，多词 AND，返回最相关的那条消息', () => {
	const a = seed('Q4 预算复盘', [text('m1', 'user', '帮我看下季度数据'), text('m2', 'assistant', '预算超支 12%，主要是差旅'), text('m3', 'user', '差旅能再细分吗')]);
	const b = seed('Travel notes', [text('n1', 'user', 'Book the ＨＯＴＥＬ in Kyoto'), text('n2', 'assistant', 'ホテルを予約しました')]);
	seed('无关', [text('x1', 'user', 'nothing here')]);

	const byTitle = store.searchSessions('预算');
	assert.equal(byTitle[0].id, a);
	assert.equal(byTitle[0].title_match, true);
	assert.equal(byTitle[0].message_id, 'm2');

	const both = store.searchSessions('预算 差旅');
	assert.deepEqual(both.map(hit => hit.id), [a]);
	assert.equal(both[0].message_id, 'm2', '两个词都命中的消息优先');
	assert.equal(both[0].match_count, 2);
	assert.match(both[0].snippet, /预算超支/);

	assert.equal(store.searchSessions('hotel KYOTO')[0].message_id, 'n1', '大小写和全角不影响');
	assert.equal(store.searchSessions('ﾎﾃﾙ')[0].message_id, 'n2', '半角片假名也能找到');
	assert.deepEqual(store.searchSessions('预算 kyoto'), [], '跨对话不拼凑 AND');
	assert.equal(store.searchSessions('kyoto', { agent_id: 'other' }).length, 0);
	assert.equal(b.length > 0, true);
});

test('改动和删除会话后索引随之更新', () => {
	const id = seed('临时', [text('t1', 'user', '原来的内容 alpha')]);
	assert.equal(store.searchSessions('alpha').length, 1);
	const record = store.loadSessionRecord(id);
	record.display.push(text('t2', 'assistant', '新增的 beta'));
	store.saveSessionRecord(record);
	assert.equal(store.searchSessions('beta')[0].message_id, 't2');
	store.deleteSession(id);
	assert.equal(store.searchSessions('alpha').length, 0);
});

test('大量对话：缓存后的搜索足够快', () => {
	const words = ['部署', 'deploy', 'release', '回滚', 'database', '数据库', 'cache', '缓存'];
	for (let i = 0; i < 600; i++) {
		seed(`会话 ${i}`, Array.from({ length: 12 }, (_, j) => text(`p${i}-${j}`, j % 2 ? 'assistant' : 'user', `${words[(i + j) % words.length]} 第 ${j} 条消息 ${'内容 '.repeat(40)}`)));
	}
	seed('needle', [text('needle-1', 'user', '独一无二的针 needle')]);
	store.resetSessionSearchIndex();
	let started = performance.now();
	store.searchSessions('回滚 database');
	const cold = performance.now() - started;
	started = performance.now();
	const hits = store.searchSessions('独一无二');
	const warm = performance.now() - started;
	assert.equal(hits[0].message_id, 'needle-1');
	// 全量测试并行跑时机器很忙，只比较相对速度：缓存后至少快一倍。
	assert.ok(warm < cold / 2 && warm < 1500, `缓存后应很快，实际 ${warm.toFixed(1)}ms（首次 ${cold.toFixed(1)}ms）`);
	console.log(`# 600+ 会话：首次 ${cold.toFixed(1)}ms，缓存后 ${warm.toFixed(1)}ms`);
});
