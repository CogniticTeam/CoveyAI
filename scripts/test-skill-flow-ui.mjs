// 隔离本地会话验证技能使用流程：技能状态条、/技能名 直接调用、斜杠菜单描述、设置页说明。
// 不调用真实模型、不修改用户数据。截图写到 TORA_SCREENSHOT_DIR（默认系统临时目录）。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium');
const testHome = mkdtempSync(join(tmpdir(), 'covey-skill-flow-'));
const shots = process.env.TORA_SCREENSHOT_DIR || tmpdir();
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { importSkillFromLocal, loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');

const skillDir = join(testHome, 'pdf-tools');
mkdirSync(skillDir);
writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: pdf-tools\ndescription: 从 PDF 中提取文字和表格并总结要点\n---\n# PDF 工具\n先用 pdftotext 提取文字，再按章节总结。\n');
const skill = importSkillFromLocal({ path: skillDir });

const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', '--single-process'] });

try {
	const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
	const { session_id: sessionId } = await (await fetch(`${base}/sessions/`, {
		method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ agent_id: agentId }),
	})).json();
	const record = loadSessionRecord(sessionId);
	const start = '2026-12-16T12:00:00.000Z';
	const end = '2026-12-16T12:00:09.000Z';
	const text = (id, value) => ({ id, type: 'text', text: value, created_at: start, finished_at: end });
	const done = assistantMsgShell('skill-reply');
	done.created_at = start;
	done.finished_at = end;
	done.content = [
		{ id: 'skill-call', type: 'tool_call', name: 'Skill', input: JSON.stringify({ name: 'pdf-tools' }), state: 'finished', created_at: start, finished_at: end },
		{ id: 'skill-call', type: 'tool_result', name: 'Skill', output: [text('skill-result', '<skill name="pdf-tools">\n# PDF 工具\n先用 pdftotext 提取文字。\n</skill>\n\nFollow these instructions for the current task.')], state: 'success', created_at: start, finished_at: end },
		text('conclusion', '报告共三章，要点如下。'),
	];
	const running = assistantMsgShell('skill-running');
	running.created_at = start;
	running.content = [
		{ id: 'skill-live', type: 'tool_call', name: 'Skill', input: JSON.stringify({ name: 'pdf-tools' }), state: 'finished', created_at: start, finished_at: null },
	];
	record.display = [userMsg('总结 report.pdf'), done, userMsg('再总结一份'), running];
	saveSessionRecord(record);

	const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: 'zh-CN', deviceScaleFactor: 2 });
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(() => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN',
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
	});
	await page.goto(base + '/', { waitUntil: 'commit' });
	for (const path of ['/auth/me', '/models', '/polls/config', '/account/messages', '/account/events-ticket']) {
		const value = path === '/auth/me' ? { id: 'skill-test', username: 'skill-test' }
			: path === '/models' ? { models: [] }
			: path === '/polls/config' ? { enabled: true, entryVisible: true }
			: path === '/account/messages' ? { messages: [], unread: 0 }
			: { ticket: 'skill-test-ticket' };
		await page.route(`https://api.cogniticteam.com${path}`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) }));
	}
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(serverUrl => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'skill-test-token');
		localStorage.setItem('username', 'skill-test');
		localStorage.setItem('tora.theme', 'light');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
	}, base);
	await page.goto(`${base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });

	// 1. 完成的回复：过程折叠，技能状态仍在外面可见。
	const finished = page.locator('[data-role="assistant"]').filter({ hasText: '报告共三章' }).first();
	await finished.waitFor({ state: 'visible' });
	const pill = finished.locator('[data-skill-use="pdf-tools"]');
	assert.equal(await pill.getAttribute('data-state'), 'success');
	assert.equal((await pill.innerText()).trim(), '已使用技能 pdf-tools');
	await finished.locator('[data-task-process] button').first().click();
	await finished.locator('[data-tool-call-group]').getByText('1 个技能').waitFor({ state: 'visible' });

	// 2. 没跑完就结束的旧回复：如实显示“已停止加载”，而不是假装用上了。
	const stopped = page.locator('[data-skill-use="pdf-tools"][data-state="interrupted"]');
	await stopped.waitFor({ state: 'visible' });
	assert.equal((await stopped.innerText()).trim(), '已停止加载技能 pdf-tools');
	await page.screenshot({ path: join(shots, 'covey-skill-status.png') });

	// 3. 斜杠菜单显示描述；/技能名 + 任务 直接发送并附加技能。
	const sent = [];
	await page.route(`${base}/chat/`, async route => {
		sent.push(JSON.parse(route.request().postData() || '{}'));
		await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', session_id: sessionId }) });
	});
	const textarea = page.locator('#tour-chat-textarea').first();
	await textarea.fill('/pdf');
	await page.locator('[data-slash-description]').filter({ hasText: '从 PDF 中提取文字' }).waitFor({ state: 'visible' });
	await page.screenshot({ path: join(shots, 'covey-skill-slash-menu.png') });
	await textarea.fill('/pdf-tools 总结这份报告');
	await textarea.press('Enter');
	await page.waitForFunction(() => document.querySelector('#tour-chat-textarea')?.value === '');
	await page.waitForTimeout(300);
	const body = sent.at(-1);
	assert.ok(body, '应当发送了消息');
	assert.deepEqual(body.selected_skill_ids, [skill.id]);
	const inputText = JSON.stringify(body.input);
	assert.match(inputText, /总结这份报告/);
	assert.doesNotMatch(inputText, /\/pdf-tools/);
	assert.match(JSON.stringify(body.auto_context || []), /先用 pdftotext 提取文字/);

	// 4. Enter 选中菜单里的技能后回到输入任务（输入框清空，技能成为附件）。
	await textarea.fill('/pdf-to');
	await page.locator('[data-slash-description]').first().waitFor({ state: 'visible' });
	await textarea.press('Enter');
	await page.waitForFunction(() => document.querySelector('#tour-chat-textarea')?.value === '');
	assert.equal(await page.getByRole('button', { name: /移除.*pdf-tools|pdf-tools/ }).count() > 0, true, '技能以附件形式保留');

	assert.deepEqual(errors, []);
	console.log('skill flow UI ok', shots);
} finally {
	await browser.close();
	server.close();
	rmSync(testHome, { recursive: true, force: true });
}
