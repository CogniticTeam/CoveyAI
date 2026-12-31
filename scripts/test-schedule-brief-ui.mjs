// 独立临时 ASAPI + 无头 Chrome：在“定时任务”页新建简报和一次性任务，再编辑、暂停和删除，检查提交到 core 的设置。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');

function contrastRatio(foreground, background) {
	const rgb = value => value.startsWith('#')
		? (value.length === 4 ? [...value.slice(1)].map(part => part + part) : value.slice(1).match(/.{2}/g)).map(part => parseInt(part, 16))
		: value.match(/[\d.]+/g).slice(0, 3).map(Number);
	const luminance = value => rgb(value).map(channel => {
		const normalized = channel / 255;
		return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
	}).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
	const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
	return (values[0] + 0.05) / (values[1] + 0.05);
}

const testHome = mkdtempSync(join(tmpdir(), 'covey-brief-ui-'));
const project = join(testHome, 'Covey');
mkdirSync(project);
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { listSchedules } = await import('../packages/core/src/asapi/schedules.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', '--single-process'] });

try {
	const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: 'zh-CN' });
	// Never reach the production account service: anything the test does not mock gets a local 404.
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	page.setDefaultTimeout(8000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(folder => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN',
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => folder, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, project);
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/auth/me', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'composer-test', username: 'composer-test' }) }));
	// New chats no longer pick a model and the composer hides its input until one is chosen,
	// so the account starts with one custom model that the test picks below.
	let cloudModels = [{ id: 'composer-model', provider: 'custom', label: 'Composer', model: 'composer-model', baseURL: 'http://composer-model.invalid/v1', apiKey: 'test', enabled: true, vision: null }];
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/billing/subscription', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false }) }));
await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/tochat/quota', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: {planId:'plus',name:'Covey Plus',expiresAt:'2099-01-01T00:00:00Z'}, windows: [{key:'fiveHour',remainingPercent:100,resetAt:null}], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 }) }));
await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: cloudModels }) }));
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/polls/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true, entryVisible: true }) }));
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/account/messages', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [], unread: 0 }) }));
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/account/events-ticket', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ticket: 'composer-test-ticket' }) }));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(serverUrl => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'composer-test-token');
		localStorage.setItem('username', 'composer-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
	}, base);
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.goto(base + '/schedule', { waitUntil: 'domcontentloaded' });
	await page.getByTestId('new-schedule').click();
	const dialog = page.getByRole('dialog');
	await dialog.waitFor({ state: 'visible' });
	await page.getByTestId('schedule-kind-brief').click();
	await page.getByTestId('schedule-brief-topics').fill('AI 行业动态\n苹果新闻');
	assert.equal(await dialog.locator('input[type="time"]').inputValue(), '08:00', '简报默认早上 8 点');
	assert.equal(await dialog.getByText('权限模式').count() + await dialog.getByText('Permission mode').count(), 0, '简报不显示权限模式');
	await page.getByTestId('schedule-note').waitFor({ state: 'visible' });
	// 模型选择器：弹出菜单里选测试账号的自定义模型（菜单项可能在“更多模型”子菜单里）。
	await dialog.locator('[data-slot="popover-trigger"]').last().click();
	const picker = page.getByTestId('model-picker');
	await picker.waitFor({ state: 'visible' });
	let option = page.getByRole('button', { name: 'composer-model', exact: true });
	await option.or(picker.getByText(/更多模型/)).first().waitFor().catch(async error => { console.log(await picker.innerText()); throw error; });
	if (!(await option.count())) { await picker.getByText(/更多模型/).first().click(); option = page.getByRole('button', { name: 'composer-model', exact: true }); }
	await option.first().click();
	await picker.waitFor({ state: 'hidden' });
	await dialog.getByRole('button', { name: '创建', exact: true }).click();
	await dialog.waitFor({ state: 'hidden' });
	const [schedule] = listSchedules();
	assert.deepEqual(schedule.data.brief, { topics: ['AI 行业动态', '苹果新闻'], range: 'day', length: 'short' });
	assert.equal(schedule.data.cron_expression, '0 8 * * *');
	assert.equal(schedule.data.name, 'AI 行业动态，苹果新闻简报');
	assert.equal(schedule.data.description, '');

	// 一次性任务：名称留空时取第一行，模型沿用上面选过的以外需要重选。
	await page.getByTestId('new-schedule').click();
	await page.getByTestId('schedule-instructions').fill('提醒我交水费\n账单在邮箱里');
	await dialog.getByRole('combobox', { name: '频率' }).click();
	await page.getByRole('option', { name: '一次', exact: true }).click();
	await dialog.locator('[data-slot="popover-trigger"]').last().click();
	await picker.waitFor({ state: 'visible' });
	option = page.getByRole('button', { name: 'composer-model', exact: true });
	await option.first().click();
	await dialog.getByRole('button', { name: '创建', exact: true }).click();
	await dialog.waitFor({ state: 'hidden' });
	let task = listSchedules().find(item => !item.data.brief);
	assert.equal(task.data.name, '提醒我交水费');
	assert.match(task.data.once_at, /T09:00$/);
	assert.equal(task.data.permission_mode, 'auto');

	const row = page.getByTestId('schedule-row').filter({ hasText: '提醒我交水费' });
	const menu = async name => { await row.getByRole('button', { name: '更多' }).click(); await page.getByRole('menuitem', { name }).click(); };
	await menu('编辑');
	await dialog.getByRole('combobox', { name: '频率' }).click();
	await page.getByRole('option', { name: '每月', exact: true }).click();
	await dialog.locator('input[type="time"]').fill('18:30');
	await dialog.getByRole('button', { name: '保存', exact: true }).click();
	await dialog.waitFor({ state: 'hidden' });
	task = listSchedules().find(item => item.id === task.id);
	assert.equal(task.data.once_at, null);
	assert.match(task.data.cron_expression, /^30 18 \d+ \* \*$/);
	await row.getByRole('switch').click();
	await row.getByText('已暂停').waitFor();
	assert.equal(listSchedules().find(item => item.id === task.id).data.enabled, false);
	await menu('删除');
	await dialog.getByRole('button', { name: '删除', exact: true }).click();
	await row.waitFor({ state: 'detached' });
	assert.equal(listSchedules().length, 1);
	assert.deepEqual(errors, [], `浏览器脚本错误：${errors.join(' | ')}`);
	console.log('定时任务的新建、编辑、暂停和删除：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
