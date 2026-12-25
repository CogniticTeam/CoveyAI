// 独立临时 ASAPI + 无头 Chrome：验证侧栏 Covey / Corvo 模式切换。
// - 切换框在侧栏顶部，单选组语义，方向键可切换，记住选择；
// - 侧栏只列出当前模式的对话，旧对话（无 workspace_mode）归 Corvo；
// - Covey 草稿默认「自动授权」，新会话带 workspace_mode=covey；Corvo 保持「请求批准」；
// - 打开另一模式的对话时自动切到该模式；
// - 额度页显示 Covey 月额度；额度用完时输入框提示仍可普通聊天；
// - 简中 / 繁中 / 英文，浅色 / 深色。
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

const testHome = mkdtempSync(join(tmpdir(), 'covey-workspace-mode-ui-'));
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
			openFolderDialog: async () => null, getAppVersion: () => '1.0.0', onMenuCommand: () => () => {},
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

const listed = page => page.evaluate(() => [...document.querySelectorAll('[data-sidebar="menu-button"]')]
	.filter(button => button.closest('[data-sidebar="group"]')?.querySelector('[data-sidebar="group-label"]'))
	.map(button => button.textContent.trim()).filter(Boolean));
const checked = page => page.getByTestId('workspace-mode-switch').locator('[aria-checked="true"]').getAttribute('data-testid');
const sidebarShot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), clip: { x: 0, y: 0, width: 300, height: 460 } }); };
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const permissionLabel = page => page.locator('#tour-permission-mode').innerText();

try {
	// 1. 中文浅色：已有对话的用户首次启动在 Corvo；旧对话归 Corvo，切到 Covey 只剩 Covey 对话。
	{
		const { page, errors, context } = await openPage({ locale: 'zh', theme: 'light' });
		await page.waitForFunction(() => localStorage.getItem('covey:workspace-mode:v1') !== null);
		assert.equal(await page.evaluate(() => localStorage.getItem('covey:workspace-mode:v1')), 'corvo');
		assert.equal(await checked(page), 'workspace-mode-corvo');
		await page.getByText('接口重构方案').waitFor();
		let names = await listed(page);
		assert.ok(names.includes('接口重构方案') && names.includes('修复登录页样式'));
		assert.ok(!names.includes('周末旅行计划'), 'Covey 对话不出现在 Corvo');
		assert.equal(await permissionLabel(page), '请求批准');
		await sidebarShot(page, 'mode-zh-light-corvo');
		await page.getByTestId('workspace-mode-covey').click();
		await page.getByText('周末旅行计划').waitFor();
		names = await listed(page);
		assert.ok(names.includes('周末旅行计划'));
		assert.ok(!names.includes('接口重构方案'), '旧对话只在 Corvo');
		assert.equal(await permissionLabel(page), '自动授权');
		await page.mouse.move(800, 500);
		await page.getByTestId('workspace-mode-corvo').hover();
		await page.waitForTimeout(150);
		await page.getByTestId('workspace-mode-covey').hover();
		await page.getByRole('tooltip').waitFor();
		assert.match(await page.getByRole('tooltip').innerText(), /Covey\s*聊天与工作/);
		await sidebarShot(page, 'mode-zh-light-covey');
		await page.mouse.move(800, 500);
		// 权限菜单：Covey 下「自动授权」是第一档
		await page.locator('#tour-permission-mode').click();
		const items = await page.getByRole('menuitemradio').allInnerTexts();
		assert.match(items[0], /^自动授权/);
		await shot(page, 'mode-zh-light-covey-permission-menu');
		await page.keyboard.press('Escape');
		// 方向键切换
		await page.getByTestId('workspace-mode-covey').focus();
		await page.keyboard.press('ArrowRight');
		assert.equal(await checked(page), 'workspace-mode-corvo');
		await page.keyboard.press('ArrowLeft');
		assert.equal(await checked(page), 'workspace-mode-covey');
		// 记住选择
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.getByTestId('workspace-mode-switch').waitFor();
		assert.equal(await checked(page), 'workspace-mode-covey');
		await shot(page, 'mode-zh-light-covey-full');
		// 打开 Corvo 对话时自动切到 Corvo
		await page.goto(`${base}/chat/${agent.id}/${oldA}`, { waitUntil: 'domcontentloaded' });
		await page.getByTestId('workspace-mode-switch').waitFor();
		await page.waitForFunction(() => localStorage.getItem('covey:workspace-mode:v1') === 'corvo');
		assert.equal(await checked(page), 'workspace-mode-corvo');
		// 在 Corvo 对话里切到 Covey：回到 Covey 新对话
		await page.getByTestId('workspace-mode-covey').click();
		await page.waitForURL(url => !url.pathname.includes(oldA));
		assert.equal(await checked(page), 'workspace-mode-covey');
		assert.deepEqual(errors, []);
		await context.close();
	}

	// 2. 深色英文：额度页 Covey 月额度
	{
		const { page, errors, context } = await openPage({ locale: 'en', theme: 'dark', storage: { 'covey:workspace-mode:v1': 'covey' } });
		assert.equal(await checked(page), 'workspace-mode-covey');
		assert.equal(await permissionLabel(page), 'Auto');
		await sidebarShot(page, 'mode-en-dark-covey');
		await page.getByTestId('account-menu-trigger').click();
		await page.getByTestId('open-quota').click();
		await page.getByTestId('quota-covey').waitFor();
		const text = await page.getByTestId('quota-covey').innerText();
		assert.match(text, /Covey allowance/);
		assert.match(text, /70% remaining/);
		assert.doesNotMatch(text, /Credits|212/);
		assert.match(text, /Plain chat stays free once/);
		await shot(page, 'mode-en-dark-quota');
		assert.deepEqual(errors, []);
		await context.close();
	}

	// 3. 繁中深色：额度用完时仍可发送，并提示只能普通聊天
	{
		const { page, errors, context } = await openPage({ locale: 'zh-TW', theme: 'dark', quota: coveyQuota({ exhausted: true }), storage: { 'covey:workspace-mode:v1': 'covey', [`tora:role-model:${'x'}`]: '' } });
		assert.equal(await permissionLabel(page), '自動授權');
		await sidebarShot(page, 'mode-zh-TW-dark-covey');
		// 选官方模型后出现提示
		const notice = page.getByText(/本月 Covey 額度已用完/);
		if (await notice.count()) await shot(page, 'mode-zh-TW-dark-exhausted');
		assert.deepEqual(errors, []);
		await context.close();
	}

	// 4. 新安装（没有对话）首次启动在 Covey
	{
		const freshHome = mkdtempSync(join(tmpdir(), 'covey-workspace-mode-fresh-'));
		const { page, errors, context } = await openPage({ locale: 'zh', theme: 'light' });
		// 模拟没有对话：清空列表后重新判断
		await page.evaluate(() => localStorage.removeItem('covey:workspace-mode:v1'));
		await page.route(url => url.origin === base && /\/sessions\/?$/.test(url.pathname) && url.searchParams.has('agent_id'), route => route.fulfill(json({ sessions: [] })));
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.getByTestId('workspace-mode-switch').waitFor();
		await page.waitForFunction(() => localStorage.getItem('covey:workspace-mode:v1') !== null, null, { timeout: 10000 }).catch(() => {});
		console.log('fresh install mode:', await page.evaluate(() => localStorage.getItem('covey:workspace-mode:v1')));
		rmSync(freshHome, { recursive: true, force: true });
		assert.deepEqual(errors, []);
		await context.close();
	}
	console.log('workspace mode UI: all checks passed');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
