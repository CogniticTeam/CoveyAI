// 独立临时 ASAPI + 无头 Chrome：对话分享链接（菜单创建、只发文字并遮盖密钥、撤销、设置里的列表）。云端 /shares 为模拟接口。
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

const testHome = mkdtempSync(join(tmpdir(), 'covey-share-links-ui-'));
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
	const made = await (await fetch(base + '/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent.id }) })).json();
	const record = loadSessionRecord(made.session_id);
	record.config.name = '周末出游计划';
	record.config.naming = { auto: false };
	const at = new Date().toISOString();
	record.display = [
		{ id: 'u1', role: 'user', name: 'user', created_at: at, finished_at: at, content: [{ type: 'text', text: '帮我规划周末，我的 key 是 sk-proj-abcdefghijklmnopqrstuv' }] },
		{ id: 'a1', role: 'assistant', name: 'assistant', created_at: at, finished_at: at, finished_reason: 'completed', content: [
			{ type: 'thinking', thinking: '内部思考' },
			{ type: 'tool_call', id: 't1', name: 'WebSearch', input: '{}' },
			{ type: 'text', text: '周六去植物园，周日去博物馆。' },
		] },
	];
	saveSessionRecord(record);
	return made.session_id;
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
	await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'share-test', username: 'share-test' })));
	await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
	await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 })));
	await page.route('https://api.cogniticteam.com/models', route => route.fulfill(json({ models: [] })));
	await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
	await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
	await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'share-test-ticket' })));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(({ serverUrl, lang, theme }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'share-test-token');
		localStorage.setItem('username', 'share-test');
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

const row = (page, name) => page.locator('[data-session-delete]').filter({ hasText: name });

try {
	await seed();
	const { page, errors } = await openPage({ locale: 'zh', theme: 'light' });
	const shares = [];
	const deleted = [];
	await page.route('https://api.cogniticteam.com/shares', async route => {
		if (route.request().method() === 'POST') {
			const body = JSON.parse(route.request().postData() || '{}');
			const link = { id: 'AbCdEfGhIjKlMnOpQrStUv', url: 'https://api.cogniticteam.com/s/AbCdEfGhIjKlMnOpQrStUv', title: body.title, message_count: body.messages.length, views: 0, created_at: Date.now(), body };
			shares.push(link);
			return route.fulfill(json(link));
		}
		return route.fulfill(json({ shares: shares.filter(item => !deleted.includes(item.id)) }));
	});
	await page.route(/https:\/\/api\.cogniticteam\.com\/shares\/.+/, route => { deleted.push(route.request().url().split('/').pop()); return route.fulfill(json({ ok: true })); });

	await row(page, '周末出游计划').click({ button: 'right' });
	await page.getByRole('menuitem', { name: '分享链接…', exact: true }).click();
	const dialog = page.getByTestId('share-link-dialog');
	await dialog.waitFor({ state: 'visible' });
	if (shots) await page.screenshot({ path: join(shots, 'share-dialog.png') });
	await page.getByTestId('share-link-create').click();
	await page.getByTestId('share-link-url').waitFor({ state: 'visible' });
	assert.equal(await page.getByTestId('share-link-url').inputValue(), 'https://api.cogniticteam.com/s/AbCdEfGhIjKlMnOpQrStUv');
	const sent = shares[0].body;
	assert.equal(sent.title, '周末出游计划');
	assert.equal(sent.source, 'desktop');
	assert.deepEqual(sent.messages.map(message => message.role), ['user', 'assistant']);
	assert.equal(sent.messages[1].text, '周六去植物园，周日去博物馆。', '只发文字，不含思考和工具');
	assert.doesNotMatch(JSON.stringify(sent), /sk-proj|内部思考|WebSearch/, '密钥遮盖，思考与工具不外发');
	if (shots) await page.screenshot({ path: join(shots, 'share-created.png') });
	await page.getByRole('button', { name: '完成', exact: true }).click();
	await dialog.waitFor({ state: 'hidden' });

	// 设置 → 数据管理：列表里能看到并撤销。
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'data' })));
	const list = page.getByTestId('share-links');
	await list.waitFor({ state: 'visible', timeout: 10000 });
	await list.getByText('周末出游计划').waitFor({ state: 'visible' });
	if (shots) await page.screenshot({ path: join(shots, 'share-settings.png') });
	await list.getByRole('button', { name: '撤销', exact: true }).click();
	await list.getByRole('button', { name: '确认撤销？', exact: true }).click();
	await list.getByText('暂无').waitFor({ state: 'visible' });
	assert.deepEqual(deleted, ['AbCdEfGhIjKlMnOpQrStUv']);
	assert.deepEqual(errors, []);
	console.log('share links UI: ok');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await new Promise(resolve => server.close(resolve));
	rmSync(testHome, { recursive: true, force: true });
}
