// 焦点提示不能是蓝色外框：登录页、语言弹窗和主界面，深浅色各查一遍。
// 同时确认键盘焦点仍然看得见（有边框、描边或阴影变化）。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const shots = process.env.FOCUS_RING_SHOTS || '';

const testHome = mkdtempSync(join(tmpdir(), 'tora-focus-ring-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

/** Runs in the page: the frame colours (outline, border, box-shadow) of the focused element and its wrappers. */
function readFocusFrame() {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 1;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	const rgba = color => {
		context.clearRect(0, 0, 1, 1);
		context.fillStyle = '#000';
		context.fillStyle = color;
		context.fillRect(0, 0, 1, 1);
		return [...context.getImageData(0, 0, 1, 1).data];
	};
	const colorTokens = value => value.match(/(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi) || [];
	const frames = [];
	let visible = false;
	let element = document.activeElement;
	for (let depth = 0; element && element !== document.body && depth < 4; depth += 1, element = element.parentElement) {
		const style = getComputedStyle(element);
		const label = `${element.tagName.toLowerCase()}${element.id ? '#' + element.id : ''}.${String(element.className).split(/\s+/).slice(0, 2).join('.')}`;
		if (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) {
			frames.push({ label, kind: 'outline', color: rgba(style.outlineColor) });
			if (depth === 0) visible = true;
		}
		for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
			if (style[`border${side}Style`] !== 'none' && parseFloat(style[`border${side}Width`]) > 0) frames.push({ label, kind: 'border', color: rgba(style[`border${side}Color`]) });
		}
		if (style.boxShadow !== 'none') {
			for (const token of colorTokens(style.boxShadow)) frames.push({ label, kind: 'shadow', color: rgba(token) });
			if (depth < 2) visible = true;
		}
	}
	const active = document.activeElement;
	return { frames, visible, tag: active?.tagName.toLowerCase() || '', text: (active?.getAttribute('aria-label') || active?.textContent || '').trim().slice(0, 30) };
}

const isBlue = ([r, g, b, a]) => a > 12 && b - Math.max(r, g) > 28;

async function assertNoBlueFrame(page, where) {
	await page.waitForTimeout(180); // let the focus transition settle
	const state = await page.evaluate(readFocusFrame);
	const blue = state.frames.filter(frame => isBlue(frame.color));
	assert.deepEqual(blue, [], `${where}：聚焦「${state.tag} ${state.text}」时出现蓝色外框`);
	return state;
}

async function checkLogin(theme) {
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(mode => {
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora_language_preference', 'zh');
		localStorage.setItem('tora.theme', mode);
		localStorage.removeItem('tora_auth_token');
		window.toraWindow = { isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN', getRequiredUpdate: () => null, onRequiredUpdate: () => () => {} };
	}, theme);
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
	await page.locator('.tora-auth-form [data-auth-step="entry"]').waitFor({ state: 'visible' });
	assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark');

	// 键盘走一遍登录页。
	let seen = 0;
	for (let step = 0; step < 8; step += 1) {
		await page.keyboard.press('Tab');
		const state = await assertNoBlueFrame(page, `登录页（${theme}）`);
		if (state.tag === 'button' || state.tag === 'a') { seen += 1; assert.equal(state.visible, true, `登录页（${theme}）：键盘焦点「${state.text}」应仍然可见`); }
	}
	assert.ok(seen > 0, '登录页应有可用键盘到达的按钮');
	if (shots) await page.screenshot({ path: join(shots, `desktop-login-tab-${theme}.png`) });

	// 语言弹窗：搜索框聚焦、键盘移到语言卡片。
	await page.getByRole('button', { name: '语言', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.waitFor({ state: 'visible' });
	const search = dialog.getByRole('searchbox');
	await search.click();
	const searchState = await assertNoBlueFrame(page, `语言弹窗搜索框（${theme}）`);
	assert.equal(searchState.visible, true, '搜索框聚焦时应保留中性提示');
	if (shots) await page.screenshot({ path: join(shots, `desktop-language-search-${theme}.png`) });
	for (let step = 0; step < 4; step += 1) {
		await page.keyboard.press('Tab');
		const state = await assertNoBlueFrame(page, `语言弹窗（${theme}）`);
		if (state.tag === 'button') assert.equal(state.visible, true, `语言弹窗（${theme}）：键盘焦点「${state.text}」应仍然可见`);
	}
	if (shots) await page.screenshot({ path: join(shots, `desktop-language-tab-${theme}.png`) });
	assert.deepEqual(errors, [], `页面脚本错误：${errors.join(' | ')}`);
	await page.close();
}

async function checkApp(theme) {
	const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: 'zh-CN' });
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	await page.addInitScript(() => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN', reportLanguage: () => {}, reportTheme: () => {},
			getRequiredUpdate: () => null, onRequiredUpdate: () => () => {}, refreshAccount: async () => {}, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	});
	const json = (path, body) => page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com' + path, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
	await page.goto(base + '/', { waitUntil: 'commit' });
	await json('/auth/me', { id: 'focus-test', username: 'focus-test' });
	await json('/billing/subscription', { subscription: null, windows: [], remainingPercent: 0 });
	await json('/tochat/quota', { enabled: false, models: [], chatRemaining: 150, remainingPercent: 1 });
	await json('/models', { models: [{ id: 'focus-model', provider: 'custom', label: 'Focus', model: 'focus-model', baseURL: 'http://focus-model.invalid/v1', apiKey: 'test', enabled: true, vision: null }] });
	await json('/polls/config', { enabled: true, entryVisible: true });
	await json('/account/messages', { messages: [], unread: 0 });
	await json('/account/events-ticket', { ticket: 'focus-test-ticket' });
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(([serverUrl, mode]) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'focus-test-token');
		localStorage.setItem('username', 'focus-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora.theme', mode);
	}, [base, theme]);
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.locator('#tour-chat-input').first().waitFor({ state: 'visible' });
	assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark');

	// 焦点色令牌本身不能是蓝色。
	const ring = await page.evaluate(() => {
		const probe = document.createElement('div');
		probe.style.cssText = 'position:fixed;outline:2px solid var(--ring);border:1px solid var(--sidebar-ring)';
		document.body.append(probe);
		const style = getComputedStyle(probe);
		const colors = [style.outlineColor, style.borderTopColor].map(value => value.match(/[\d.]+/g).slice(0, 3).map(Number).concat(255));
		probe.remove();
		return colors;
	});
	for (const color of ring) assert.equal(isBlue(color), false, `--ring / --sidebar-ring（${theme}）应为中性色，实际 ${color}`);

	// 输入框：点击聚焦。
	// 选好模型后输入框才显示。
	await page.locator('#tour-llm-select').first().click();
	await page.locator('[data-slot="popover-content"]').getByRole('button', { name: 'focus-model', exact: true }).click();
	await page.locator('[data-slot="popover-content"]').waitFor({ state: 'hidden' });
	await page.locator('#tour-chat-textarea').first().click();
	await assertNoBlueFrame(page, `主界面输入框（${theme}）`);
	if (shots) await page.screenshot({ path: join(shots, `desktop-composer-focus-${theme}.png`) });

	// 键盘走过主界面的按钮和侧栏。
	let visibleCount = 0;
	let buttonCount = 0;
	for (let step = 0; step < 30; step += 1) {
		await page.keyboard.press('Tab');
		const state = await assertNoBlueFrame(page, `主界面（${theme}）`);
		if (state.tag === 'button' || state.tag === 'a') { buttonCount += 1; if (state.visible) visibleCount += 1; }
		if (shots && step === 3) await page.screenshot({ path: join(shots, `desktop-app-tab-${theme}.png`) });
	}
	assert.ok(buttonCount > 5, '主界面应有可用键盘到达的按钮');
	assert.equal(visibleCount, buttonCount, `主界面（${theme}）：每个键盘焦点都应保留可见提示（${visibleCount}/${buttonCount}）`);
	await page.close();
}

try {
	for (const theme of ['light', 'dark']) {
		await checkLogin(theme);
		await checkApp(theme);
	}
	console.log('登录页、语言弹窗与主界面的焦点提示（深浅色）无蓝色外框且键盘焦点可见：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
