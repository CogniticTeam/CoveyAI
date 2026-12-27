// 独立临时 ASAPI：核对每种回答下方的复制、评价、朗读、分享和更多按钮，并确认点赞真的发出请求。
// 不弹窗口：headless Chrome。可选 REPLY_ACTIONS_SHOTS=目录 输出截图（中英文、浅深色）。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const shots = process.env.REPLY_ACTIONS_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const testHome = mkdtempSync(join(tmpdir(), 'tora-reply-actions-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

const start = '2026-12-13T04:00:00.000Z';
const end = '2026-12-13T04:00:09.000Z';
const text = (id, value) => ({ id, type: 'text', text: value, created_at: start, finished_at: end });
const reply = (id, content, extra = {}) => Object.assign(assistantMsgShell(id), { created_at: start, finished_at: end, content }, extra);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// 每个回答期望看到的按钮：c=复制 r=朗读 f=点赞点踩
const CASES = [
	['plain', reply('r-plain', [text('t1', '普通文字回答')]), 'crf'],
	['legacy', reply('r-legacy', [text('t2', '旧会话回答，只有 finished_at')]), 'crf'],
	['tools-then-text', reply('r-tools', [
		text('p1', '我先看看文件。'),
		{ id: 'call-1', type: 'tool_call', name: 'Read', input: JSON.stringify({ path: 'a.ts' }), state: 'finished', created_at: start, finished_at: end },
		{ id: 'call-1', type: 'tool_result', name: 'Read', output: [text('o1', '内容')], state: 'success', created_at: start, finished_at: end },
		text('c1', '用工具之后的结论'),
	], { finished_reason: 'completed' }), 'crf'],
	['tools-no-conclusion', reply('r-noconc', [
		text('p2', '我检查过文件，发现入口在 main.ts。'),
		{ id: 'call-2', type: 'tool_call', name: 'Read', input: JSON.stringify({ path: 'main.ts' }), state: 'finished', created_at: start, finished_at: end },
		{ id: 'call-2', type: 'tool_result', name: 'Read', output: [text('o2', '内容')], state: 'success', created_at: start, finished_at: end },
	], { finished_reason: 'completed' }), 'crf'],
	['tool-image', reply('r-image', [
		{ id: 'call-3', type: 'tool_call', name: 'Screenshot', input: '{}', state: 'finished', created_at: start, finished_at: end },
		{ id: 'call-3', type: 'tool_result', name: 'Screenshot', output: [{ id: 'img', type: 'data', source: { type: 'base64', media_type: 'image/png', data: PNG } }], state: 'success', created_at: start, finished_at: end },
		text('c3', '截图里是空白页面。'),
	], { finished_reason: 'completed' }), 'crf'],
	// 只有工具输出（图片）没有文字：没有可复制或朗读的内容，但仍可评价。
	['image-only', reply('r-image-only', [
		{ id: 'call-4', type: 'tool_call', name: 'Screenshot', input: '{}', state: 'finished', created_at: start, finished_at: end },
		{ id: 'call-4', type: 'tool_result', name: 'Screenshot', output: [{ id: 'img2', type: 'data', source: { type: 'base64', media_type: 'image/png', data: PNG } }], state: 'success', created_at: start, finished_at: end },
	], { finished_reason: 'completed' }), 'f'],
	['thinking', reply('r-think', [
		{ id: 'th', type: 'thinking', thinking: '想一想', created_at: start, finished_at: end },
		text('c4', '想过之后的回答'),
	], { finished_reason: 'completed' }), 'crf'],
	['english', reply('r-en', [text('c5', 'An English answer to read aloud.')], { finished_reason: 'completed' }), 'crf'],
	['interrupted', reply('r-int', [text('c6', '停下前的半段回答')], { finished_reason: 'interrupted' }), 'crf'],
	// 出错的回答：有意不收集反馈（没有可评价的完整回答）。
	['error', reply('r-err', [text('c7', '出错前的文字')], { finished_reason: 'error', error: { type: 'unknown', message: '测试错误' } }), 'cr'],
];

async function newPage(locale, colorScheme, viewport = { width: 1360, height: 900 }) {
	const page = await browser.newPage({ viewport, locale, colorScheme });
	const errors = [];
	const feedback = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(lang => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
	}, locale);
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route('https://api.cogniticteam.com/**', async route => {
		const path = new URL(route.request().url()).pathname;
		const json = value => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
		if (path === '/auth/me') return json({ id: 'reply-test', username: 'reply-test' });
		if (path === '/models') return json({ models: [] });
		if (path === '/polls/config') return json({ enabled: true, entryVisible: true });
		if (path === '/account/messages') return json({ messages: [], unread: 0 });
		if (path === '/account/events-ticket') return json({ ticket: 'reply-test-ticket' });
		if (path === '/tochat/feedback') { feedback.push(JSON.parse(route.request().postData() || '{}')); return json({ ok: true }); }
		return route.fulfill({ status: 404, body: '{}' });
	});
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(([serverUrl, lang]) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'reply-test-token');
		localStorage.setItem('username', 'reply-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('i18nextLng', lang);
	}, [base, locale]);
	return { page, errors, feedback };
}

/** 每条回答里实际渲染出来的按钮种类。 */
const actionsOf = (page) => page.evaluate(() => [...document.querySelectorAll('[data-role="assistant"]')].map(node => {
	const labels = [...node.querySelectorAll('.message-actions button')].map(button => button.getAttribute('aria-label') || '');
	return { id: node.closest('[data-reply-id]')?.getAttribute('data-reply-id') || '', labels };
}));

try {
	const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
	const { session_id: sessionId } = await (await fetch(`${base}/sessions/`, {
		method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agentId }),
	})).json();
	const record = loadSessionRecord(sessionId);
	record.display = CASES.flatMap(([name, message]) => [userMsg(`问题 ${name}`), message]);
	saveSessionRecord(record);

	const failures = [];
	for (const [locale, scheme] of [['zh-CN', 'light'], ['en-US', 'dark']]) {
		const { page, errors, feedback } = await newPage(locale, scheme);
		await page.goto(`${base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });
		await page.locator('[data-role="assistant"]').filter({ hasText: '出错前的文字' }).first().waitFor({ state: 'visible' });
		const zh = locale === 'zh-CN';
		const label = { c: zh ? '复制' : 'Copy', r: zh ? '朗读' : 'Read aloud', f: zh ? '评价回答' : 'Rate reply' };
		const rendered = await actionsOf(page);
		assert.equal(rendered.length, CASES.length, `应渲染 ${CASES.length} 条回答，实际 ${rendered.length}`);
		CASES.forEach(([name, , expected], index) => {
			const labels = rendered[index].labels;
			for (const kind of 'crf') {
				const has = labels.includes(label[kind]);
				if (has !== expected.includes(kind)) failures.push(`${locale}/${scheme} ${name}: ${kind === 'c' ? '复制' : kind === 'r' ? '朗读' : '评价'} ${has ? '不应出现' : '缺失'}（按钮：${labels.join(',') || '无'}）`);
			}
		});
		if (failures.length) console.error(failures.join('\n'));

		// 点赞要真的发到账号服务，且带上当前会话。
		const first = page.locator('[data-role="assistant"]').first();
		await first.locator('[data-slot="bubble"]').first().hover();
		await first.getByRole('button', { name: label.f, exact: true }).click();
		await page.getByRole('menuitemcheckbox', { name: zh ? '有帮助' : 'Good response', exact: true }).click();
		await page.waitForFunction(() => document.querySelector('[data-role="assistant"] button[data-rating="1"]'));
		assert.equal(feedback.length, 1, '点赞应发出一次反馈请求');
		assert.equal(feedback[0].rating, 1);
		assert.match(feedback[0].conversation_id, /^[0-9a-f-]{36}$/);

		if (shots) {
			// 截修好的那条：以工具调用结尾、没有结论的回答。
			const target = page.locator('[data-role="assistant"]').nth(CASES.findIndex(([name]) => name === 'tools-no-conclusion'));
			await target.scrollIntoViewIfNeeded();
			await target.hover();
			await page.waitForTimeout(250);
			await page.screenshot({ path: join(shots, `desktop-${locale}-${scheme}.png`) });
		}
		assert.deepEqual(errors, [], `浏览器脚本错误：${errors.join(' | ')}`);
		await page.close();
	}

	// 窄窗口：按钮不能被挤掉或裁掉。
	{
		const { page } = await newPage('zh-CN', 'light', { width: 560, height: 820 });
		await page.goto(`${base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });
		const first = page.locator('[data-role="assistant"]').first();
		await first.waitFor({ state: 'visible' });
		await first.locator('[data-slot="bubble"]').first().hover();
		for (const name of ['复制', '评价回答', '朗读', '分享对话', '更多操作']) {
			const box = await first.getByRole('button', { name, exact: true }).boundingBox();
			if (!box || box.x < 0 || box.x + box.width > 560) failures.push(`窄窗口：${name} 不在可视范围内`);
		}
		if (shots) await page.screenshot({ path: join(shots, 'desktop-narrow.png') });
		await page.close();
	}

	assert.deepEqual(failures, [], `\n${failures.join('\n')}`);
	console.log('回答操作按钮：各类回答、中英文、浅深色、窄窗口与点赞请求：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
