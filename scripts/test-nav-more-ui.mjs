// 独立临时 ASAPI + 无头 Chrome：验证导航栏顺序（新对话、搜索、定时任务、浏览器、更多）、
// 「更多」分组平滑展开/收起（遵守减少动态效果、收起时不可聚焦、记住状态、所在页面自动展开）、
// 「新对话」文案、⌘K 与菜单命令仍可用。
// 不调用任何真实模型。需要先构建前端：npm --prefix packages/desktop/frontend run build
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

const testHome = mkdtempSync(join(tmpdir(), 'covey-nav-more-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0, desktopMemory: true });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function openPage({ locale, theme, width = 1440, height = 900, reducedMotion = 'no-preference', storage = {} }) {
	const context = await browser.newContext({ viewport: { width, height }, locale: locale === 'en' ? 'en-US' : 'zh-CN', deviceScaleFactor: 2, reducedMotion, colorScheme: theme });
	const page = await context.newPage();
	await context.route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(({ lang }) => {
		const listeners = [];
		window.__menu = action => listeners.forEach(cb => cb(action));
		window.toraWindow = {
			platform: 'darwin',
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, getAppVersion: () => '1.0.0',
			onMenuCommand: cb => { listeners.push(cb); return () => {}; },
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, { lang: locale === 'en' ? 'en-US' : 'zh-CN' });
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'nav-test', username: 'nav-test' })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 })));
	await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'nav-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(({ serverUrl, lang, theme, storage }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'nav-test-token');
		localStorage.setItem('username', 'nav-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', lang);
		localStorage.setItem('covey:workspace-mode:v1', 'corvo'); // 更多分组只在 Corvo 模式里
		for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
	}, { serverUrl: base, lang: locale === 'en' ? 'en' : 'zh', theme, storage });
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.getByTestId('nav-more-toggle').waitFor({ timeout: 20000 });
	return { page, errors, context };
}

const navLabels = page => page.evaluate(() => {
	const menu = document.querySelector('[data-testid="new-conversation"]').closest('ul');
	return [...menu.children].flatMap(li => li.id === 'nav-more-group'
		? [`[${[...li.querySelectorAll('[data-sidebar="menu-button"] > span')].map(span => span.textContent.trim()).join('|')}]`]
		: [li.querySelector('[data-sidebar="menu-button"] > span')?.textContent.trim()]);
});
const groupHeight = page => page.getByTestId('nav-more-group').evaluate(element => element.getBoundingClientRect().height);
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const sidebarShot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), clip: { x: 0, y: 0, width: 300, height: Math.min(page.viewportSize().height, 620) } }); };

try {
	// 1. 中文浅色：顺序、新对话、默认收起、平滑展开、记住状态
	{
		const { page, errors, context } = await openPage({ locale: 'zh', theme: 'light' });
		assert.deepEqual(await navLabels(page), ['新对话', '搜索', '定时任务', '浏览器', '更多', '[技能中心|知识库]']);
		const toggle = page.getByTestId('nav-more-toggle');
		assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
		assert.equal(await groupHeight(page), 0, '默认收起，不占位');
		assert.equal(await page.getByTestId('nav-more-group').evaluate(element => element.inert), true, '收起时不可聚焦');
		const transition = await page.getByTestId('nav-more-group').evaluate(element => getComputedStyle(element).transitionProperty);
		assert.match(transition, /grid-template-rows/);
		await sidebarShot(page, 'nav-zh-light-collapsed');
		await toggle.click();
		await page.waitForTimeout(90);
		const midway = await groupHeight(page);
		await page.waitForTimeout(400);
		const full = await groupHeight(page);
		assert.ok(full > 60, `展开后应显示分组内的入口（高度 ${full}）`);
		assert.ok(midway > 0 && midway < full, `展开应有中间帧（${midway} / ${full}）`);
		assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
		await sidebarShot(page, 'nav-zh-light-expanded');
		await shot(page, 'nav-zh-light-expanded-full');
		// ⌘K 搜索仍可用
		await page.keyboard.press('Meta+k');
		await page.getByRole('dialog').waitFor();
		await page.keyboard.press('Escape');
		await page.getByRole('dialog').waitFor({ state: 'detached' });
		// 进入分组内的页面后选中态可见；重新加载后记住展开
		await page.getByTestId('knowledge-nav').click();
		await page.waitForURL(/\/knowledge/);
		await page.reload({ waitUntil: 'domcontentloaded' });
		await toggle.waitFor();
		assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
		// 收起
		await toggle.click();
		await page.waitForTimeout(450);
		assert.equal(await groupHeight(page), 0);
		assert.deepEqual(errors, []);
		await context.close();
	}

	// 2. 英文深色：文案，菜单命令「技能中心」跳转后分组自动展开
	{
		const { page, errors, context } = await openPage({ locale: 'en', theme: 'dark' });
		assert.deepEqual(await navLabels(page), ['New Conversation', 'Search', 'Automation', 'Browser', 'More', '[Skill Hub|Knowledge]']);
		await sidebarShot(page, 'nav-en-dark-collapsed');
		await page.evaluate(() => window.__menu('skills'));
		await page.waitForURL(/\/skill/);
		await page.waitForTimeout(450);
		assert.equal(await page.getByTestId('nav-more-toggle').getAttribute('aria-expanded'), 'true');
		await sidebarShot(page, 'nav-en-dark-expanded');
		await page.evaluate(() => window.__menu('new-task'));
		await page.waitForURL(/\/chat/);
		assert.deepEqual(errors, []);
		await context.close();
	}

	// 3. 减少动态效果：无过渡，直接到位
	{
		const { page, errors, context } = await openPage({ locale: 'zh', theme: 'dark', reducedMotion: 'reduce' });
		const durations = await page.getByTestId('nav-more-group').evaluate(element => getComputedStyle(element).transitionDuration);
		assert.ok(durations.split(',').every(value => parseFloat(value) * (value.trim().endsWith('ms') ? 0.001 : 1) <= 0.01), `减少动态效果时不应有过渡（${durations}）`);
		await page.getByTestId('nav-more-toggle').click();
		await page.waitForTimeout(30);
		assert.ok(await groupHeight(page) > 60, '减少动态效果时立即展开');
		await sidebarShot(page, 'nav-zh-dark-expanded-reduced-motion');
		assert.deepEqual(errors, []);
		await context.close();
	}

	// 4. 窄窗口 + 繁中
	for (const [locale, lang] of [['zh', 'zh-TW']]) {
		const { page, errors, context } = await openPage({ locale, theme: 'light', width: 860, height: 600, storage: { tora_language_preference: lang, 'covey.nav.moreOpen': '1' } });
		const labels = await navLabels(page);
		assert.deepEqual(labels.slice(0, 5), ['新對話', '搜尋', '自動化', '瀏覽器', '更多']);
		await page.waitForTimeout(300);
		await shot(page, 'nav-zh-TW-narrow-expanded');
		assert.deepEqual(errors, []);
		await context.close();
	}
	console.log('nav more UI: all checks passed');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
