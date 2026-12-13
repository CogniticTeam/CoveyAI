// 独立临时 ASAPI + 无头 Chrome：验证侧栏置顶对话（菜单、右键、顺序、标识、搜索、重启保持、中英文与浅深色）。
// 需要先构建前端：npm --prefix packages/desktop/frontend run build
// 截图目录：TORA_SCREENSHOT_DIR（默认不截图）。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const testHome = mkdtempSync(join(tmpdir(), 'covey-session-pins-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
let server = await startASAPIServer({ port: 0 });
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function seed() {
	const agent = (await (await fetch(base + '/agent/')).json()).agents[0];
	const names = ['周报整理', 'Q4 预算复盘', '旅行计划', '读书笔记', '接口重构方案'];
	const ids = [];
	for (const [index, name] of names.entries()) {
		const made = await (await fetch(base + '/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent.id }) })).json();
		const record = loadSessionRecord(made.session_id);
		record.config.name = name;
		record.config.naming = { auto: false };
		saveSessionRecord(record);
		// 较早创建的对话活动时间更早，未置顶时排在下面。
		const saved = loadSessionRecord(made.session_id);
		saved.updated_at = new Date(Date.UTC(2026, 11, 1 + index, 8)).toISOString();
		saveSessionRecord(saved, { touch: false });
		ids.push(made.session_id);
	}
	return { agent, ids, names };
}

async function openPage({ locale, theme }) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: locale === 'en' ? 'en-US' : 'zh-CN', deviceScaleFactor: 2 });
	// Never reach the production account service: anything the test does not mock gets a local 404.
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(lang => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, locale === 'en' ? 'en-US' : 'zh-CN');
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'pins-test', username: 'pins-test' })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 })));
	await page.route('https://api.cogniticteam.com/models', route => route.fulfill(json({ models: [] })));
	await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'pins-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(({ serverUrl, lang, theme }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'pins-test-token');
		localStorage.setItem('username', 'pins-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', lang);
	}, { serverUrl: base, lang: locale === 'en' ? 'en' : 'zh', theme });
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.locator('[data-session-delete]').first().waitFor({ state: 'visible' });
	return { page, errors };
}

const rowNames = page => page.locator('[data-session-delete]').evaluateAll(rows => rows.map(row => row.querySelector('[data-sidebar="menu-button"] span.truncate')?.textContent?.trim()));
const row = (page, name) => page.locator('[data-session-delete]').filter({ hasText: name });

try {
	const { ids, names } = await seed();
	const newestFirst = [...names].reverse();

	// 1. 中文浅色：通过「更多」菜单置顶。
	{
		const { page, errors } = await openPage({ locale: 'zh', theme: 'light' });
		assert.deepEqual(await rowNames(page), newestFirst, '未置顶时按最近活动排序');
		await row(page, '周报整理').hover();
		await row(page, '周报整理').locator('[data-sidebar="menu-action"]').click();
		await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
		await page.waitForFunction(() => document.querySelector('[data-session-delete]')?.textContent?.includes('周报整理'));
		assert.deepEqual(await rowNames(page), ['周报整理', ...newestFirst.filter(name => name !== '周报整理')]);
		assert.equal(await row(page, '周报整理').getByTestId('session-pin-mark').getAttribute('aria-label'), '已置顶');
		assert.ok(loadSessionRecord(ids[0]).config.pinned_at, '置顶写入本机会话记录');
		assert.equal(loadSessionRecord(ids[0]).updated_at, new Date(Date.UTC(2026, 11, 1, 8)).toISOString(), '置顶不改变最近活动时间');

		// 2. 右键打开同一个菜单，置顶第二个对话：最近置顶的在最前。
		await row(page, '旅行计划').click({ button: 'right' });
		await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
		await page.waitForFunction(() => document.querySelector('[data-session-delete]')?.textContent?.includes('旅行计划'));
		assert.deepEqual((await rowNames(page)).slice(0, 2), ['旅行计划', '周报整理']);
		await page.mouse.move(900, 500);
		await page.getByRole('menu').waitFor({ state: 'hidden' });
		if (shots) await page.screenshot({ path: join(shots, 'pins-zh-light.png') });

		// 菜单里显示「取消置顶」。
		await row(page, '旅行计划').click({ button: 'right' });
		await page.getByRole('menuitem', { name: '取消置顶', exact: true }).waitFor({ state: 'visible' });
		await page.waitForTimeout(250);
		if (shots) await page.screenshot({ path: join(shots, 'pins-zh-menu.png') });
		await page.keyboard.press('Escape');

		// 3. 搜索面板：未输入时置顶分组在前；输入后置顶对话照常出现并带标识。
		await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
		const search = page.getByTestId('conversation-search');
		await search.waitFor({ state: 'visible' });
		const firstGroup = search.locator('[role="group"]').first();
		assert.equal(await firstGroup.getAttribute('aria-label'), '置顶');
		assert.equal(await firstGroup.getByRole('option').count(), 2);
		await page.waitForTimeout(250);
		if (shots) await page.screenshot({ path: join(shots, 'pins-zh-search.png') });
		await search.getByRole('combobox').fill('周报');
		await search.getByRole('option').filter({ hasText: '周报整理' }).getByTestId('search-pin-mark').waitFor({ state: 'visible' });
		await page.keyboard.press('Escape');
		assert.deepEqual(errors, []);
		await page.close();
	}

	// 4. 重启后保持：关闭并重新启动本机服务，从磁盘读回。
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	server = await startASAPIServer({ port });

	// 5. 英文深色：状态保持，取消置顶后回到原位。
	{
		const { page, errors } = await openPage({ locale: 'en', theme: 'dark' });
		assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true);
		assert.deepEqual((await rowNames(page)).slice(0, 2), ['旅行计划', '周报整理'], '重启后置顶保持');
		assert.equal(await row(page, '周报整理').getByTestId('session-pin-mark').getAttribute('aria-label'), 'Pinned');
		await page.mouse.move(900, 500);
		if (shots) await page.screenshot({ path: join(shots, 'pins-en-dark.png') });
		await row(page, '旅行计划').click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await page.waitForFunction(() => document.querySelector('[data-session-delete]')?.textContent?.includes('周报整理'));
		assert.deepEqual(await rowNames(page), ['周报整理', ...newestFirst.filter(name => name !== '周报整理')]);
		assert.equal(await row(page, '旅行计划').getByTestId('session-pin-mark').count(), 0);
		assert.equal('pinned_at' in loadSessionRecord(ids[2]).config, false);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('session pins UI: ok');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
