// 独立临时 ASAPI：验证三列语言选择弹窗（搜索、对勾、键盘、深浅色、窄窗口、切换后立即生效）。
// 截图目录：LANGUAGE_SHOTS=<dir>；BEFORE=1 只为旧界面截一张对比图（CORE_ROOT 指向旧版仓库）。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLocale } from './lib/locales.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const locale = name => readLocale(name).languageDialog;
const zh = locale('zh');
const en = locale('en-US');
const shots = process.env.LANGUAGE_SHOTS || mkdtempSync(join(tmpdir(), 'covey-language-shots-'));
mkdirSync(shots, { recursive: true });
const before = process.env.BEFORE === '1';

const testHome = mkdtempSync(join(tmpdir(), 'covey-language-grid-'));
process.env.TORA_HOME = testHome;
const coreRoot = process.env.CORE_ROOT ? `file://${process.env.CORE_ROOT}/` : new URL('../', import.meta.url).href;
const { startASAPIServer } = await import(new URL('packages/core/src/asapi/server.js', coreRoot).href);
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
async function signedInPage({ width = 1440, height = 900, theme = 'dark', language = 'zh' } = {}) {
	const page = await browser.newPage({ viewport: { width, height }, locale: 'zh-CN', deviceScaleFactor: 2 });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.errors = errors;
	await page.addInitScript(() => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN',
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
	});
	await page.route('https://api.cogniticteam.com/**', route => route.fulfill({ status: 404, body: '{}' }));
	await page.route('https://api.cogniticteam.com/auth/me', route => route.fulfill(json({ id: 'lang-test', username: 'lang-test' })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, windows: [], workDailyRemaining: 1, workWeeklyRemaining: 1 })));
	await page.route('https://api.cogniticteam.com/models', route => route.fulfill(json({ models: [] })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'lang-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.evaluate(({ serverUrl, theme, language }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'lang-test-token');
		localStorage.setItem('username', 'lang-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', language);
	}, { serverUrl: base, theme, language });
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
	await page.getByTestId('account-menu-trigger').waitFor({ state: 'visible' });
	return page;
}

async function openFromAccountMenu(page, itemName, title) {
	await page.getByTestId('account-menu-trigger').click();
	await page.getByRole('menuitem', { name: itemName }).click();
	const dialog = page.getByRole('dialog', { name: title, exact: true });
	await dialog.waitFor({ state: 'visible' });
	await dialog.evaluate(async element => {
		await document.fonts.ready;
		await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
	});
	return dialog;
}
const columns = dialog => dialog.locator('.language-dialog-grid').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
const focusedLanguage = page => page.evaluate(() => document.activeElement?.getAttribute('data-language'));

// 用 CDP 把动画放慢 4 倍，检查关闭时弹窗先淡出（仍在 DOM、data-state=closed、不挡点击），结束后才卸载。
async function expectFadeOut(page, action, label, shot) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Animation.enable');
	await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.25 });
	try {
		await action();
		const sample = () => page.evaluate(() => {
			const dialog = document.querySelector('.language-dialog');
			const overlay = document.querySelector('.language-dialog-overlay');
			return dialog && overlay && {
				state: dialog.dataset.state, overlay: overlay.dataset.state,
				animating: dialog.getAnimations().length > 0 && overlay.getAnimations().length > 0,
				opacity: Number(getComputedStyle(dialog).opacity), overlayOpacity: Number(getComputedStyle(overlay).opacity),
				pointerEvents: getComputedStyle(overlay).pointerEvents,
			};
		});
		const start = await sample();
		assert.ok(start && start.state === 'closed' && start.overlay === 'closed' && start.animating && start.pointerEvents === 'none',
			`${label}：关闭后弹窗和遮罩应仍在并进入淡出 ${JSON.stringify(start)}`);
		await page.waitForTimeout(350);
		const middle = await sample();
		assert.ok(middle && middle.opacity > 0 && middle.opacity < 1 && middle.overlayOpacity < 1, `${label}：淡出进行中透明度应在 0 和 1 之间 ${JSON.stringify(middle)}`);
		if (shot) await page.screenshot({ path: join(shots, shot) });
		await page.waitForFunction(() => !document.querySelector('.language-dialog') && !document.querySelector('.language-dialog-overlay'), null, { timeout: 6000 });
	} finally {
		await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
		await cdp.detach();
	}
	assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'BODY', `${label}：关闭后焦点不应丢到 body`);
}

try {
	if (before) {
		const page = await signedInPage();
		await page.getByTestId('account-menu-trigger').click();
		await page.getByRole('menuitem', { name: '语言' }).click();
		await page.getByRole('dialog').waitFor({ state: 'visible' });
		await page.waitForTimeout(400);
		await page.screenshot({ path: join(shots, '0-before-zh-dark.png') });
		console.log('旧界面截图：', join(shots, '0-before-zh-dark.png'));
	} else {
		// 1. 中文 + 深色：标题、搜索聚焦、三列、两行卡片、当前语言对勾。
		const page = await signedInPage();
		const dialog = await openFromAccountMenu(page, '语言', zh.title);
		const search = dialog.getByRole('searchbox', { name: zh.search });
		assert.equal(await search.evaluate(element => element === document.activeElement), true, '打开即聚焦搜索框');
		assert.equal(await columns(dialog), 3, '宽窗口三列');
		const cards = dialog.locator('button[data-language]');
		assert.equal(await cards.count(), 9, '全部 9 种语言');
		assert.deepEqual(await cards.evaluateAll(list => list.map(card => card.dataset.language)), ['ar', 'en-GB', 'en-US', 'fr', 'ru', 'zh', 'es', 'zh-HK', 'zh-TW'], '按英文名字母排序');
		const zhCard = dialog.locator('button[data-language="zh"]');
		assert.equal(await zhCard.getAttribute('aria-pressed'), 'true');
		assert.equal(await zhCard.locator('.language-dialog-check').count(), 1, '当前语言显示对勾');
		assert.equal(await dialog.locator('.language-dialog-check').count(), 1, '只有一个对勾');
		assert.equal(await zhCard.locator('.language-dialog-card-english').textContent(), 'Simplified Chinese');
		const hoverTarget = dialog.locator('button[data-language="zh-HK"]');
		const idleBg = await hoverTarget.evaluate(element => getComputedStyle(element).backgroundColor);
		await hoverTarget.hover();
		await page.waitForTimeout(200);
		assert.notEqual(await hoverTarget.evaluate(element => getComputedStyle(element).backgroundColor), idleBg, '悬停有浅色高亮');
		await page.screenshot({ path: join(shots, '1-zh-dark.png') });
		await expectFadeOut(page, () => dialog.getByRole('button', { name: zh.close, exact: true }).click(), '关闭按钮', '1b-zh-dark-fade-out.png');
		await openFromAccountMenu(page, '语言', zh.title);

		// 2. 键盘：↓ 进入当前语言，←→↑ 移动，↑ 回到搜索框，Esc 关闭。
		await search.focus();
		await page.keyboard.press('ArrowDown');
		assert.equal(await focusedLanguage(page), 'zh');
		await page.keyboard.press('ArrowRight');
		assert.equal(await focusedLanguage(page), 'es');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('ArrowLeft');
		assert.equal(await focusedLanguage(page), 'ru');
		await page.keyboard.press('ArrowDown');
		assert.equal(await focusedLanguage(page), 'zh-HK', '↓ 跳到下一行同一列');
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('ArrowUp');
		assert.equal(await search.evaluate(element => element === document.activeElement), true, '第一行按 ↑ 回到搜索框');
		await page.keyboard.press('Tab');
		assert.equal(await focusedLanguage(page), 'ar', 'Tab 进入卡片');
		await expectFadeOut(page, () => page.keyboard.press('Escape'), 'Esc');
		await openFromAccountMenu(page, '语言', zh.title);
		await expectFadeOut(page, () => page.mouse.click(1300, 120), '点遮罩');

		// 3. 搜索：本地名、英文名都能过滤；无结果提示。
		const again = await openFromAccountMenu(page, '语言', zh.title);
		const box = again.getByRole('searchbox', { name: zh.search });
		await box.fill('traditional');
		assert.equal(await again.locator('button[data-language]').count(), 2);
		await box.fill('繁體');
		assert.equal(await again.locator('button[data-language]').count(), 2);
		await box.fill('hong');
		assert.deepEqual(await again.locator('button[data-language]').evaluateAll(list => list.map(card => card.dataset.language)), ['zh-HK']);
		await box.fill('engl');
		await page.screenshot({ path: join(shots, '2-zh-dark-search.png') });
		await box.fill('klingon');
		assert.equal(await again.getByRole('status').textContent(), zh.noResults);
		await page.screenshot({ path: join(shots, '3-zh-dark-empty.png') });

		// 4. 切换到 English (US)：回车选择第一个结果，弹窗关闭，界面立即变英文。
		await box.fill('english (united states)');
		await expectFadeOut(page, () => box.press('Enter'), '选完语言');
		assert.equal(await page.evaluate(() => localStorage.getItem('tora_language_preference')), 'en-US');
		await page.getByTestId('account-menu-trigger').click();
		await page.getByRole('menuitem', { name: 'Language', exact: true }).waitFor({ state: 'visible' });
		await page.keyboard.press('Escape');
		assert.deepEqual(page.errors, [], `浏览器脚本错误：${page.errors.join(' | ')}`);
		await page.close();

		// 5. 英文 + 浅色。
		const light = await signedInPage({ theme: 'light', language: 'en-US' });
		const lightDialog = await openFromAccountMenu(light, 'Language', en.title);
		assert.equal(await lightDialog.locator('button[data-language="en-US"]').getAttribute('aria-pressed'), 'true');
		assert.equal(await lightDialog.getByRole('searchbox', { name: en.search }).count(), 1);
		await light.screenshot({ path: join(shots, '4-en-light.png') });

		// 6. 窄窗口：2 列 → 1 列，无横向溢出，列表在弹窗内滚动（每个尺寸单独开页，截图更稳定）。
		assert.deepEqual(light.errors, [], `浏览器脚本错误：${light.errors.join(' | ')}`);
		await light.close();
		const medium = await signedInPage({ theme: 'light', language: 'en-US', width: 680, height: 700 });
		const mediumDialog = await openFromAccountMenu(medium, 'Language', en.title);
		assert.equal(await columns(mediumDialog), 2);
		await medium.screenshot({ path: join(shots, '5-en-light-680.png') });
		await medium.close();
		const narrow = await signedInPage({ theme: 'dark', language: 'zh', width: 420, height: 380 });
		const narrowDialog = await openFromAccountMenu(narrow, '语言', zh.title);
		assert.equal(await columns(narrowDialog), 1);
		const fits = await narrowDialog.evaluate(element => {
			const rect = element.getBoundingClientRect();
			const grid = element.querySelector('.language-dialog-grid');
			return { inside: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight, scrolls: grid.scrollHeight > grid.clientHeight, overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth };
		});
		assert.deepEqual(fits, { inside: true, scrolls: true, overflowX: false }, '窄窗口时弹窗留在视口内、列表内部滚动');
		await narrow.screenshot({ path: join(shots, '6-zh-dark-420.png') });
		assert.deepEqual(narrow.errors, [], `浏览器脚本错误：${narrow.errors.join(' | ')}`);
		await narrow.close();

		// 6b. 系统开启「减少动态效果」时直接关闭。
		const reduced = await signedInPage();
		await reduced.emulateMedia({ reducedMotion: 'reduce' });
		await openFromAccountMenu(reduced, '语言', zh.title);
		const closedIn = await reduced.evaluate(async () => {
			const start = performance.now();
			document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			while (document.querySelector('.language-dialog') && performance.now() - start < 2000) await new Promise(resolve => requestAnimationFrame(resolve));
			return performance.now() - start;
		});
		assert.ok(closedIn < 150, `减少动态效果时应立即关闭，实际 ${Math.round(closedIn)}ms`);
		await reduced.close();

		// 7. 设置/登录页的语言按钮打开同一弹窗，带「自动检测」。
		const signedOut = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale: 'zh-CN', deviceScaleFactor: 2 });
		await signedOut.route('https://api.cogniticteam.com/**', route => route.fulfill({ status: 404, body: '{}' }));
		await signedOut.addInitScript(() => {
			localStorage.setItem('tora:first-run:intro:v1', '1');
			localStorage.setItem('tora:first-run:tour:v1', '1');
			localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
			localStorage.setItem('tora.theme', 'dark');
			window.toraWindow = { isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN', getRequiredUpdate: () => null, onRequiredUpdate: () => () => {} };
		});
		await signedOut.goto(base + '/', { waitUntil: 'domcontentloaded' });
		await signedOut.getByRole('button', { name: '语言', exact: true }).click();
		const authDialog = signedOut.getByRole('dialog', { name: zh.title, exact: true });
		await authDialog.waitFor({ state: 'visible' });
		const auto = authDialog.locator('button[data-language="auto"]');
		assert.equal(await auto.getAttribute('aria-pressed'), 'true', '未手动选择时「自动检测」带对勾');
		assert.match(await auto.textContent(), /自动检测.*跟随系统语言/);
		await signedOut.waitForTimeout(300);
		await signedOut.screenshot({ path: join(shots, '7-login-auto.png') });
		await authDialog.locator('button[data-language="zh-TW"]').click();
		await authDialog.waitFor({ state: 'hidden' });
		await signedOut.getByRole('button', { name: '語言', exact: true }).waitFor({ state: 'visible' });
		await signedOut.close();

		console.log('语言弹窗：三列卡片、对勾、悬停、键盘、搜索/无结果、切换即生效、浅色、2/1 列窄窗口、自动检测：通过');
		console.log('截图目录：', shots);
	}
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
