// 独立临时 ASAPI + 无头 Chrome：首启权限引导和设置「权限」区域（中英文、浅深色）。
// 主进程的权限桥用假实现代替：真实的系统弹窗只能在签名的打包版里手动验证。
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

const testHome = mkdtempSync(join(tmpdir(), 'covey-permissions-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function openPage({ locale, theme, packaged = true, statuses, onboarded = null, context = null, devNotifications = false, computer = false }) {
	const ctx = context ?? await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: locale === 'en' ? 'en-US' : 'zh-CN', deviceScaleFactor: 2 });
	const page = await ctx.newPage();
	await ctx.route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(({ lang, packaged, statuses, devNotifications, computer }) => {
		// 假的系统权限：请求 notifications → 允许；microphone → 拒绝。记录调用顺序，并检查不并发。
		const state = { ...statuses };
		const kinds = { notifications: 'prompt', microphone: 'prompt', accessibility: 'settings', screen: 'settings' };
		// devNotifications：模拟 npm start 的真实情况——macOS 拒绝临时签名的 Electron 申请通知，不弹窗、状态不变。
		const blocked = new Set();
		const describe = id => ({ id, kind: kinds[id], onboarding: kinds[id] === 'prompt', status: state[id], canRequest: kinds[id] === 'prompt' && state[id] === 'not-determined' && !blocked.has(id), canOpenSettings: true });
		window.__permissionCalls = [];
		const accessState = state => ({ available: true, app: 'Covey Computer Use', ready: state === 'granted', steps: ['accessibility', 'screen'].map(id => ({ id, state })), current: state === 'granted' ? null : 'accessibility', panes: { mode: 'classic' }, waiting: [] });
		window.__access = accessState('missing');
		let running = 0;
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.1.4',
			listPermissions: async () => ({ platform: 'darwin', packaged, items: Object.keys(kinds).map(describe) }),
			requestPermission: async id => {
				running += 1;
				window.__permissionCalls.push(`${running > 1 ? 'OVERLAP:' : ''}request:${id}`);
				await new Promise(resolve => setTimeout(resolve, 150));
				let outcome;
				if (devNotifications && id === 'notifications') { blocked.add(id); outcome = 'devBuild'; }
				else if (state[id] === 'not-determined' && kinds[id] === 'prompt' && !blocked.has(id)) { state[id] = id === 'notifications' ? 'granted' : 'denied'; outcome = state[id]; }
				else { window.__permissionCalls.push(`settings:${id}`); outcome = 'openedSettings'; }
				running -= 1;
				return { ...describe(id), outcome };
			},
			getComputerAccess: async () => (computer ? window.__access : null),
			onComputerAccess: cb => { window.__computerReady = () => { window.__access = accessState('granted'); cb(window.__access); }; return () => {}; },
			openComputerPermissionGuide: async () => { window.__permissionCalls.push('guide'); return true; },
			openPermissionSettings: async id => { window.__permissionCalls.push(`settings:${id}`); return true; },
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, { lang: locale === 'en' ? 'en-US' : 'zh-CN', packaged, statuses, devNotifications, computer });
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'perm-test', username: 'perm-test' })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 })));
	await page.route('https://api.cogniticteam.com/models', route => route.fulfill(json({ models: [] })));
	await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'perm-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(({ serverUrl, lang, theme, onboarded }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'perm-test-token');
		localStorage.setItem('username', 'perm-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', lang);
		if (onboarded) localStorage.setItem('covey:permission-onboarding:v1', onboarded);
	}, { serverUrl: base, lang: locale, theme, onboarded });
	await page.reload({ waitUntil: 'domcontentloaded' });
	return { page, errors, ctx };
}

const fresh = { notifications: 'not-determined', microphone: 'not-determined', accessibility: 'denied', screen: 'not-determined' };
const dialog = page => page.locator('[data-permission-onboarding]');

try {
	// 1. 中文浅色、npm start 开发运行：首启出现引导，每项一行、各自开启，一次只请求一项。
	{
		const { page, errors, ctx } = await openPage({ locale: 'zh', theme: 'light', packaged: false, statuses: fresh, computer: true });
		await dialog(page).waitFor({ state: 'visible', timeout: 20000 });
		const row = id => page.locator(`[data-onboarding-item="${id}"]`);
		assert.match(await dialog(page).innerText(), /系统权限[^]*通知[^]*麦克风[^]*操作电脑/);
		assert.equal(await page.locator('[data-permission-onboarding] [data-permission-dev-note]').count(), 1);
		if (shots) await page.screenshot({ path: join(shots, 'onboarding-zh-light.png') });
		await row('notifications').getByRole('button').click();
		await row('notifications').locator('[data-onboarding-on]').waitFor({ state: 'visible' });
		assert.deepEqual(await page.evaluate(() => window.__permissionCalls), ['request:notifications'], '只请求点了的那一项');
		await row('microphone').getByRole('button').click();
		await row('microphone').locator('[data-permission-outcome="denied"]').waitFor({ state: 'visible' });
		if (shots) await page.screenshot({ path: join(shots, 'onboarding-denied-zh-light.png') });
		// 被拒绝的一项可以一键去系统设置，并显示结果。
		await row('microphone').getByRole('button', { name: '打开系统设置', exact: true }).click();
		await row('microphone').locator('[data-permission-outcome="openedSettings"]').waitFor({ state: 'visible' });
		await row('computer').getByRole('button').click();
		assert.equal(await page.evaluate(() => window.__permissionCalls.at(-1)), 'guide');
		await page.evaluate(() => window.__computerReady());
		await row('computer').locator('[data-onboarding-on]').waitFor({ state: 'visible' });
		if (shots) await page.screenshot({ path: join(shots, 'onboarding-done-zh-light.png') });
		await page.getByRole('button', { name: '完成', exact: true }).click();
		await dialog(page).waitFor({ state: 'detached' });
		assert.equal(await page.evaluate(() => localStorage.getItem('covey:permission-onboarding:v1')), 'done');

		// 再次打开（同一存储）：不再弹引导。
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.waitForTimeout(3000);
		assert.equal(await dialog(page).count(), 0, '引导只出现一次');
		assert.deepEqual(errors, []);
		await ctx.close();
	}

	// 2. 「稍后」记为 skipped，不请求任何权限；没有助手时不出现「操作电脑」。
	for (const [locale, theme, computer] of [['en', 'dark', true], ['zh-TW', 'light', true], ['zh', 'dark', false]]) {
		const { page, errors, ctx } = await openPage({ locale, theme, statuses: fresh, computer });
		await dialog(page).waitFor({ state: 'visible', timeout: 20000 });
		assert.equal(await page.locator('[data-onboarding-item="computer"]').count(), computer ? 1 : 0);
		assert.equal(await page.locator('[data-permission-onboarding] [data-permission-dev-note]').count(), 0, '打包版不显示开发说明');
		if (shots) await page.screenshot({ path: join(shots, `onboarding-${locale}-${theme}.png`) });
		await dialog(page).getByRole('button').last().click();
		await dialog(page).waitFor({ state: 'detached' });
		assert.equal(await page.evaluate(() => localStorage.getItem('covey:permission-onboarding:v1')), 'skipped');
		assert.deepEqual(await page.evaluate(() => window.__permissionCalls), []);
		assert.deepEqual(errors, []);
		await ctx.close();
	}

	// 3. 设置 → 权限与隐私 → 权限：显示状态；没问过的「允许」，拒绝过 / 只能去设置的「打开系统设置」。
	for (const [locale, theme] of [['zh', 'light'], ['en', 'dark']]) {
		const statuses = { notifications: 'granted', microphone: 'denied', accessibility: 'denied', screen: 'not-determined' };
		const { page, errors, ctx } = await openPage({ locale, theme, statuses, onboarded: 'done' });
		await page.waitForTimeout(1500);
		await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'privacy' })));
		const section = page.locator('[data-permissions-section]');
		await section.waitFor({ state: 'visible', timeout: 15000 });
		await section.scrollIntoViewIfNeeded();
		const zh = locale === 'zh';
		const row = id => page.locator(`[data-permission="${id}"]`);
		assert.equal(await page.locator('[data-computer-access]').count(), 0, '没有助手时逐行显示');
		assert.equal(await row('notifications').locator('[data-permission-status]').innerText(), zh ? '已允许' : 'Allowed');
		assert.equal(await row('notifications').getByRole('button').count(), 0);
		assert.equal(await row('microphone').getByRole('button').innerText(), zh ? '打开系统设置' : 'Open System Settings');
		assert.equal(await row('accessibility').getByRole('button').innerText(), zh ? '打开系统设置' : 'Open System Settings');
		if (shots) await section.screenshot({ path: join(shots, `permissions-settings-${locale}-${theme}.png`) });
		await row('microphone').getByRole('button').click();
		await page.waitForFunction(() => window.__permissionCalls.length === 1);
		await row('microphone').locator('[data-permission-outcome="openedSettings"]').waitFor({ state: 'visible' });
		assert.deepEqual(await page.evaluate(() => window.__permissionCalls), ['request:microphone', 'settings:microphone']);
		assert.equal(await dialog(page).count(), 0);
		assert.deepEqual(errors, []);
		await ctx.close();
	}
	// 4. 复现「允许按钮点不动」：npm start 下通知请求被 macOS 拒绝、不弹窗。
	//    点「允许」后按钮显示「正在请求…」，结束后出现原因说明，按钮不再是「允许」。
	{
		const statuses = { notifications: 'not-determined', microphone: 'granted', accessibility: 'granted', screen: 'granted' };
		const { page, errors, ctx } = await openPage({ locale: 'zh', theme: 'light', packaged: false, statuses, onboarded: 'done', devNotifications: true });
		await page.waitForTimeout(1500);
		await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'privacy' })));
		const section = page.locator('[data-permissions-section]');
		await section.waitFor({ state: 'visible', timeout: 15000 });
		await section.scrollIntoViewIfNeeded();
		const notif = section.locator('[data-permission="notifications"]');
		const button = notif.getByRole('button');
		assert.equal(await button.innerText(), '允许');
		await button.click();
		await notif.getByRole('button', { name: '正在请求…' }).waitFor({ state: 'visible' });
		const note = notif.locator('[data-permission-outcome="devBuild"]');
		await note.waitFor({ state: 'visible' });
		assert.match(await note.innerText(), /开发版无法申请通知/);
		assert.equal(await notif.locator('[data-permission-status]').innerText(), '尚未询问');
		assert.equal(await notif.getByRole('button').innerText(), '打开系统设置', '不能还是点了没反应的「允许」');
		if (shots) await section.screenshot({ path: join(shots, 'permissions-settings-devbuild-zh-light.png') });
		assert.deepEqual(errors, []);
		await ctx.close();
	}
	console.log('permissions UI: ok');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
