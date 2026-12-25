// 独立临时 ASAPI + 无头 Chrome：Covey 模式没有知识库和内置浏览器。
// - Covey：侧栏没有「浏览器」和「更多」分组（技能中心放在一级导航），直接打开这些页面会回到新对话，
//   原生菜单「打开浏览器」随模式隐藏、命令被忽略，右侧栏只有工具标签、没有网页；
// - Corvo：以上入口全部照旧；
// - 在 Corvo 专属页面切到 Covey 时回到新对话，切回 Corvo 后页面照常打开。
// - 简中 / 繁中 / 英文，浅色 / 深色。不调用任何真实模型。需要先构建前端。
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

const testHome = mkdtempSync(join(tmpdir(), 'covey-mode-scope-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const server = await startASAPIServer({ port: 0, desktopMemory: true });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const agent = (await (await fetch(base + '/agent/')).json()).agents[0];
async function seedSession(name, extra = {}) {
	const made = await (await fetch(base + '/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent.id, ...extra }) })).json();
	const record = loadSessionRecord(made.session_id);
	record.config.name = name;
	record.config.naming = { auto: false };
	saveSessionRecord(record);
	return made.session_id;
}
const oldA = await seedSession('接口重构方案');
const oldB = await seedSession('修复登录页样式');
const coveyA = await seedSession('周末旅行计划', { workspace_mode: 'covey', permission_mode: 'auto' });
assert.equal(loadSessionRecord(coveyA).config.workspace_mode, 'covey');
assert.equal(loadSessionRecord(coveyA).state.permission_context.mode, 'auto');
assert.equal(loadSessionRecord(oldA).config.workspace_mode, undefined);

const coveyQuota = ({ remaining = 212.5, exhausted = false } = {}) => ({
	enabled: true, chatUnlimited: true, freeChat: true, remainingPercent: 0, canUseAgent: false, subscription: null, windows: [],
	catalogRevision: 9, model: 'deepseek-flash',
	models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', enabled: true, allowed: true, modes: ['chat', 'work', 'tocode'], efforts: ['low', 'high', 'max'], input_modalities: ['text'], context: 1000000 }],
	covey: { source: 'monthly', month: '2026-12', limitCredits: 300, usedCredits: 300 - remaining, remainingCredits: exhausted ? 0 : remaining, remainingPercent: exhausted ? 0 : remaining / 3, resetsAt: '2026-12-31T16:00:00.000Z', exhausted, chatFreeWhenExhausted: true },
});

async function openPage({ locale, theme, storage = {}, quota = coveyQuota(), path = '/' }) {
	const lang = { zh: 'zh-CN', 'zh-TW': 'zh-TW', en: 'en-US' }[locale];
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang, deviceScaleFactor: 2, colorScheme: theme });
	const page = await context.newPage();
	await context.route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(({ lang }) => {
		window.toraWindow = {
			platform: 'darwin',
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, getAppVersion: () => '1.0.0',
			onMenuCommand: cb => { window.__menuCommand = cb; return () => {}; },
			reportWorkspaceMode: mode => { (window.__reportedModes ||= []).push(mode); },
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, { lang });
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'mode-test', username: 'Mahiro' })));
	await page.route('https://api.cogniticteam.com/quota/overview', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, workAllowed: false, cards: [], history: [], availableCards: 0 })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'mode-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.route(url => url.origin === base && url.pathname === '/admin/tochat-quota', route => route.fulfill(json(quota)));
	await page.evaluate(({ serverUrl, lang, theme, storage }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'mode-test-token');
		localStorage.setItem('username', 'Mahiro');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', lang);
		for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
	}, { serverUrl: base, lang: locale === 'en' ? 'en' : locale, theme, storage });
	await page.goto(base + path, { waitUntil: 'domcontentloaded' });
	await page.getByTestId('workspace-mode-switch').waitFor({ timeout: 20000 });
	return { page, errors, context };
}


const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const mode = page => page.evaluate(() => localStorage.getItem('covey:workspace-mode:v1'));
const visible = (page, testId) => page.getByTestId(testId).isVisible().catch(() => false);
const TEXT = {
	zh: { toggle: '切换右侧栏', browser: '浏览器', skills: '技能中心', plan: '计划' },
	'zh-TW': { toggle: '切換右側欄', browser: '瀏覽器', skills: '技能中心', plan: '計劃' },
	en: { toggle: 'Toggle side panels', browser: 'Browser', skills: 'Skills', plan: 'Plan' },
};
const navNames = page => page.evaluate(() => [...document.querySelectorAll('[data-sidebar="menu-button"]')]
	.filter(button => !button.closest('[data-sidebar="group"]')?.querySelector('[data-sidebar="group-label"]'))
	.map(button => button.textContent.trim()).filter(Boolean));

async function checkCovey(page, locale, name) {
	const text = TEXT[locale];
	await page.waitForFunction(() => document.querySelector('[data-testid="workspace-mode-covey"]')?.getAttribute('aria-checked') === 'true');
	assert.equal(await page.locator('#tour-browser-nav').count(), 0, 'Covey: 没有浏览器入口');
	assert.equal(await page.getByTestId('nav-more-toggle').count(), 0, 'Covey: 没有「更多」分组');
	for (const id of ['knowledge-nav']) assert.equal(await page.getByTestId(id).count(), 0, `Covey: 没有 ${id}`);
	assert.ok(await page.locator('#tour-skills-nav').isVisible(), 'Covey: 技能中心在一级导航');
	const names = await navNames(page);
	assert.ok(!names.some(n => n === text.browser), names.join('|'));
	assert.ok((await page.evaluate(() => window.__reportedModes ?? [])).includes('covey'), '原生菜单收到 Covey 模式');
	// 原生菜单「打开浏览器」命令在 Covey 下不生效
	await page.evaluate(() => window.__menuCommand?.('browser'));
	await page.waitForTimeout(200);
	assert.ok(!new URL(page.url()).pathname.startsWith('/browser'));
	// 直接打开 Corvo 专属页面：回到新对话
	for (const path of ['/knowledge', '/browser']) {
		await page.evaluate(p => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
		await page.waitForURL(url => url.pathname.startsWith('/chat'), { timeout: 5000 });
	}
	// 右侧栏：只有工具标签，没有网页
	await page.getByRole('button', { name: text.toggle }).click();
	await page.locator('.browser-chrome').waitFor();
	assert.equal(await page.locator('.browser-chrome').getAttribute('data-web'), 'false');
	assert.equal(await page.locator('.browser-toolbar').count(), 0, 'Covey: 右侧栏没有地址栏');
	assert.equal(await page.locator('.browser-tab-select[aria-controls="browser-current-page"]').count(), 0, 'Covey: 没有网页标签');
	assert.ok(await page.locator('.browser-tab-select[aria-selected="true"]').innerText().then(t => t.includes(text.plan)));
	assert.equal(await page.evaluate(() => typeof window.__toraBrowser), 'undefined', 'Covey: 不注册 Agent 浏览器桥');
	// 外部请求打开浏览器面板：忽略
	await page.evaluate(() => dispatchEvent(new CustomEvent('tora:open-panel', { detail: 'browser' })));
	await page.waitForTimeout(200);
	assert.equal(await page.locator('.browser-toolbar').count(), 0);
	await page.locator('.browser-chrome [aria-label]').first().waitFor();
	await page.mouse.move(900, 600);
	await shot(page, `${name}-covey`);
	await page.getByRole('button', { name: text.toggle }).click();
}

async function checkCorvo(page, locale, name) {
	const text = TEXT[locale];
	await page.waitForFunction(() => document.querySelector('[data-testid="workspace-mode-corvo"]')?.getAttribute('aria-checked') === 'true');
	assert.ok(await page.locator('#tour-browser-nav').isVisible(), 'Corvo: 浏览器入口仍在');
	if ((await page.getByTestId('nav-more-toggle').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('nav-more-toggle').click();
	for (const id of ['knowledge-nav']) await page.getByTestId(id).waitFor({ state: 'visible' });
	await page.getByRole('button', { name: text.toggle }).click();
	await page.locator('.browser-chrome').waitFor();
	assert.equal(await page.locator('.browser-chrome').getAttribute('data-web'), 'true');
	// Covey 里打开过的「计划」仍在，Corvo 下网页标签与之并列
	// 「+」菜单里有「新标签页」，打开后出现地址栏
	await page.locator('.browser-tab-bar .browser-icon-button').first().click();
	await page.getByRole('menuitem').first().click();
	await page.locator('.browser-toolbar').waitFor();
	assert.equal(await page.evaluate(() => typeof window.__toraBrowser), 'object', 'Corvo: Agent 浏览器桥照旧');
	await page.mouse.move(900, 600);
	await page.waitForTimeout(500);
	await shot(page, `${name}-corvo`);
	await page.getByRole('button', { name: text.toggle }).click();
	// 菜单命令照旧
	await page.evaluate(() => window.__menuCommand?.('browser'));
	await page.waitForURL(url => url.pathname.startsWith('/browser'));
	await page.locator('.browser-toolbar').waitFor();
	await shot(page, `${name}-corvo-browser-page`);
	// 在 Corvo 专属页面切到 Covey：回到新对话；切回后页面照常可开
	await page.getByTestId('knowledge-nav').click().catch(async () => { await page.goto(base + '/knowledge', { waitUntil: 'domcontentloaded' }); });
	await page.waitForURL(url => url.pathname.startsWith('/knowledge'));
	await page.getByTestId('workspace-mode-covey').click();
	await page.waitForURL(url => url.pathname.startsWith('/chat'));
	assert.equal(await mode(page), 'covey');
	await page.getByTestId('workspace-mode-corvo').click();
	if ((await page.getByTestId('nav-more-toggle').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('nav-more-toggle').click();
	await page.getByTestId('knowledge-nav').click();
	await page.waitForURL(url => url.pathname.startsWith('/knowledge'));
}

const cases = [
	{ locale: 'zh', theme: 'light' },
	{ locale: 'zh', theme: 'dark' },
	{ locale: 'zh-TW', theme: 'light' },
	{ locale: 'zh-TW', theme: 'dark' },
	{ locale: 'en', theme: 'light' },
	{ locale: 'en', theme: 'dark' },
];
try {
	for (const { locale, theme } of cases) {
		const name = `scope-${locale}-${theme}`;
		const { page, errors, context } = await openPage({ locale, theme, storage: { 'covey:workspace-mode:v1': 'covey' }, path: '/chat?new=1' });
		await checkCovey(page, locale, name);
		await page.getByTestId('workspace-mode-corvo').click();
		await checkCorvo(page, locale, name);
		assert.deepEqual(errors, []);
		await context.close();
		console.log(`${name}: ok`);
	}
	console.log('Covey mode scope UI: all checks passed');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
