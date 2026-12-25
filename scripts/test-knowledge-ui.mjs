// 独立临时 ASAPI + 无头 Chrome：本机知识库（侧栏入口、新建、上传、索引就绪、检索测试）。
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

const testHome = mkdtempSync(join(tmpdir(), 'covey-knowledge-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
let server = await startASAPIServer({ port: 0 });
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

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
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'kb-test', username: 'kb-test' })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 })));
	await page.route('https://api.cogniticteam.com/models', route => route.fulfill(json({ models: [] })));
	await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'kb-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(({ serverUrl, lang, theme }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'kb-test-token');
		localStorage.setItem('username', 'kb-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('covey:workspace-mode:v1', 'corvo'); // 知识库只在 Corvo 模式里
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', lang);
	}, { serverUrl: base, lang: locale === 'en' ? 'en' : 'zh', theme });
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.getByTestId('nav-more-toggle').click();
	await page.waitForTimeout(400);
	return { page, errors };
}

try {
	const { page, errors } = await openPage({ locale: 'zh', theme: 'light' });
	await page.getByTestId('knowledge-nav').click();
	await page.getByRole('button', { name: '创建知识库' }).first().click();
	await page.getByTestId('kb-create-name').fill('公司制度');
	if (shots) await page.screenshot({ path: join(shots, 'kb-create.png') });
	await page.getByTestId('kb-create-submit').click();
	await page.getByText('公司制度').first().waitFor({ state: 'visible' });
	await page.locator('input[type="file"]').first().setInputFiles({ name: '报销制度.md', mimeType: 'text/markdown', buffer: Buffer.from('# 差旅报销\n\n出差住宿每晚上限 600 元。\n\n每天餐补 120 元。') });
	await page.getByText('已就绪').first().waitFor({ state: 'visible', timeout: 15000 });
	await page.getByText('本机关键词检索').first().waitFor({ state: 'visible' });
	if (shots) await page.screenshot({ path: join(shots, 'kb-ready.png') });
	await page.getByRole('button', { name: '测试', exact: true }).first().click();
	await page.getByPlaceholder('输入自然语言问题…').fill('住宿上限');
	await page.getByRole('button', { name: '搜索', exact: true }).click();
	await page.getByText(/600 元/).first().waitFor({ state: 'visible' });
	if (shots) await page.screenshot({ path: join(shots, 'kb-search.png') });
	assert.deepEqual(errors, []);
	console.log('knowledge base UI: ok');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
