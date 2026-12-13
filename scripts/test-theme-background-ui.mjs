// 隔离 ASAPI 与浏览器状态：验证通用页的深浅色、聊天宽度与提示音，旧背景偏好回退为纯色，以及重载持久化。
// v1.1.3 有意移除了设置里的主题页（字体、自定义壁纸），这里不再测它们。
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');

const testHome = mkdtempSync(join(tmpdir(), 'tora-theme-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

try {
	const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: 'zh-CN' });
	// Never reach the production account service: anything the test does not mock gets a local 404.
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	const runtimeRequests=[];page.on('request',request=>{if(new URL(request.url()).pathname==='/admin/runtime')runtimeRequests.push(request.url());});
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(() => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN',
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	});
	await page.goto(base + '/', { waitUntil: 'commit' });
	for (const [route, payload] of Object.entries({
		'auth/me': { id: 'theme-test', username: 'theme-test' },
		models: { models: [] },
		'polls/config': { enabled: true, entryVisible: false },
		'account/messages': { messages: [], unread: 0 },
		'account/events-ticket': { ticket: 'theme-test-ticket' },
	})) await page.route(url => url.origin + url.pathname === `https://api.cogniticteam.com/${route}`, response => response.fulfill({
		status: 200, contentType: 'application/json', body: JSON.stringify(payload),
	}));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => {
		socket.onMessage(message => { if (message === 'ping') socket.send('pong'); });
	});
	await page.evaluate(serverUrl => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'theme-test-token');
		localStorage.setItem('username', 'theme-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
	}, base);
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.locator('#tour-chat-input').first().waitFor({ state: 'visible' });
	assert.equal(await page.evaluate(() => document.documentElement.dataset.appBackground), 'none');
	assert.equal(await page.locator('.app-wallpaper').first().evaluate(el => getComputedStyle(el).backgroundImage), 'none');
	await page.evaluate(() => {
		localStorage.setItem('tora.background', 'midnight');
		window.dispatchEvent(new Event('tora:background-changed'));
	});
	assert.equal(await page.evaluate(() => document.documentElement.dataset.appBackground), 'none', '旧版内置背景偏好应回退为纯色');

	const openSettings = async () => {
		await page.getByRole('button', { name: /theme-test/i }).first().click();
		await page.getByRole('menuitem', { name: '设置', exact: true }).click();
		await page.getByRole('heading', { name: '通用', exact: true }).waitFor({ state: 'visible' });
	};
	await openSettings();
	const settings = page.getByRole('dialog', { name: '设置', exact: true });
	assert.equal(await settings.isVisible(), true);
	assert.equal(await settings.getByRole('button', { name: '主题', exact: true }).count(), 0, '主题页已下线，不应再出现在导航中');
	// 旧插件或链接请求已下线的主题页时回到通用页；高级页现在是常规板块。
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'theme' })));
	await page.getByRole('heading', { name: '通用', exact: true }).waitFor({ state: 'visible' });
	await page.screenshot({ path: '/tmp/tora-settings-without-debug.png' });
	assert.equal(await page.getByRole('switch', { name: '提示音', exact: true }).count(), 1);
	const headingSize = await page.getByRole('heading', { name: '通用', exact: true }).evaluate(el => getComputedStyle(el).fontSize);

	// 深浅色：按钮切换立即生效。
	await settings.getByRole('button', { name: '深色', exact: true }).click();
	await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
	assert.ok(await page.locator('.app-wallpaper').last().evaluate(el => getComputedStyle(el).backgroundImage === 'none'), '深色模式也应保持纯色背景');
	await page.screenshot({ path: '/tmp/tora-theme-settings-dark.png' });

	// 聊天宽度：默认宽版，选择后写入偏好。
	const widthSelect = settings.getByRole('combobox', { name: '对话记录宽度', exact: true });
	assert.match(await widthSelect.textContent(), /宽版/);
	await widthSelect.click();
	await page.getByRole('option', { name: '窄版', exact: true }).click();
	await page.waitForFunction(() => localStorage.getItem('tora.chat.width') === 'narrow');

	// 提示音音量：菜单在窗口底部也完整显示，键盘可选。
	await page.setViewportSize({ width: 960, height: 600 });
	const volume = page.getByRole('combobox', { name: '音量', exact: true });
	assert.match(await volume.textContent(), /60%/, '默认音量应显示实际值');
	await volume.click();
	const bounds = await page.getByRole('listbox').boundingBox();
	assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 600, '窗口底部的选项应完整显示');
	await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'option' && document.activeElement.textContent.includes('60%'));
	await page.keyboard.press('ArrowDown');
	await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'option' && document.activeElement.textContent.includes('75%'));
	await page.keyboard.press('Enter');
	await page.waitForFunction(() => JSON.parse(localStorage.getItem('tora_sound') || '{}').volume === 0.75);

	await settings.getByRole('button', { name: '账号', exact: true }).click();
	assert.equal(await page.getByRole('heading', { name: '账号', exact: true }).evaluate(el => getComputedStyle(el).fontSize), headingSize, '账号与通用页标题应一致');
	await page.keyboard.press('Escape');
	await settings.waitFor({ state: 'hidden' });
	await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'account-menu-trigger', null, { timeout: 5000 });
	await page.setViewportSize({ width: 1360, height: 850 });

	// 重载后深浅色、聊天宽度和音量都保留。
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.locator('#tour-chat-input').first().waitFor({ state: 'visible' });
	assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), true, '颜色模式应跨重载保留');
	assert.equal(await page.locator('[data-chat-width]').first().getAttribute('data-chat-width'), 'narrow', '聊天宽度应跨重载保留');
	assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('tora_sound'))).volume, 0.75);
	await openSettings();
	await settings.getByRole('button', { name: '浅色', exact: true }).click();
	await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
	await page.screenshot({ path: '/tmp/tora-theme-settings-light.png' });
	await page.keyboard.press('Escape');
	await settings.waitFor({ state: 'hidden' });

	await openSettings();
	await page.getByRole('button', { name: '数据管理', exact: true }).click();
	await page.getByRole('button', { name: '导入聊天记录', exact: true }).click();
	await page.getByTestId('session-import-dialog').waitFor({ state: 'visible' });
	await page.getByRole('dialog', { name: '设置', exact: true }).waitFor({ state: 'hidden' });
	await page.keyboard.press('Escape');
	await page.getByTestId('session-import-dialog').waitFor({ state: 'hidden' });
	assert.deepEqual(runtimeRequests,[],'设置页不应读取或改写内部运行配置');
	assert.deepEqual(errors, [], `页面脚本错误：${errors.join(' | ')}`);
	console.log('旧背景回退、深浅色、聊天宽度、提示音及重载持久化：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
