// 上传图片只显示缩略图：输入框和已发送消息里都不出现图片文件名，其他文件照旧显示文件名。
// 中英、明暗各截一张图（TORA_SHOT_DIR 指定目录时保存）。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const shotDir = process.env.TORA_SHOT_DIR;

// A small colourful PNG, so the thumbnail is visible in screenshots.
function gradientPng(width, height) {
	const rows = [];
	for (let y = 0; y < height; y++) {
		const row = Buffer.alloc(1 + width * 3);
		for (let x = 0; x < width; x++) row.set([Math.round(255 * x / width), Math.round(255 * y / height), 200], 1 + x * 3);
		rows.push(row);
	}
	const chunk = (type, data) => {
		const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
		return Buffer.concat([length, Buffer.from(type), data, crc]);
	};
	const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const png = gradientPng(160, 120);

const testHome = mkdtempSync(join(tmpdir(), 'tora-image-thumbs-ui-'));
const project = join(testHome, 'Covey');
mkdirSync(project);
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg } = await import('../packages/core/src/asapi/protocol.js');
const { saveConfig } = await import('../packages/core/src/config.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const cloudModels = [{ id: 'deepseek-ui-test', provider: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash', baseURL: 'https://api.deepseek.com/v1', apiKey: 'test', enabled: true, vision: null }];
saveConfig({ modelList: cloudModels });

const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
const { session_id: sessionId } = await (await fetch(`${base}/sessions/`, {
	method: 'POST', headers: { 'content-type': 'application/json' },
	body: JSON.stringify({ agent_id: agentId, cwd: project }),
})).json();
const record = loadSessionRecord(sessionId);
const at = new Date().toISOString();
const photo = userMsg('看看这张照片和报告');
photo.content.push(...[
	{ id: 'img-1', type: 'data', name: 'holiday-photo.png', created_at: at, source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
	// 模型不读图时只发送识别的文字，历史里没有像素：显示图片图标，也不显示名字。
	{ id: 'img-2', type: 'data', name: 'scan-receipt.jpg', created_at: at, source: { type: 'url', url: 'covey-attachment:scan-receipt.jpg', media_type: 'image/jpeg' }, extracted: { kind: 'image', meta: { ocr: true }, chars: 12 } },
	{ id: 'doc-1', type: 'data', name: '季度报告.pdf', created_at: at, source: { type: 'url', url: 'covey-attachment:%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A.pdf', media_type: 'application/pdf' }, extracted: { kind: 'pdf', meta: { pages: 3 }, chars: 900 } },
]);
record.display = [photo];
record.config.chat_model_config = { type: 'openai_compatible', credential_id: 'cocode-models', model: 'deepseek-flash', parameters: {} };
saveSessionRecord(record);

const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
const errors = [];

async function openPage(language) {
	const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, locale: language === 'en-US' ? 'en-US' : 'zh-CN' });
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	page.on('pageerror', error => errors.push(error.message));
	const json = (path, body) => page.route(url => url.origin + url.pathname === `https://api.cogniticteam.com${path}`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
	await json('/auth/me', { id: 'thumbs-test', username: 'thumbs-test' });
	await json('/billing/subscription', { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false });
	await json('/tochat/quota', { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: { planId: 'plus', name: 'Covey Plus', expiresAt: '2099-01-01T00:00:00Z' }, windows: [{ key: 'fiveHour', remainingPercent: 100, resetAt: null }], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 });
	await json('/models', { models: cloudModels });
	await json('/polls/config', { enabled: true, entryVisible: true });
	await json('/account/messages', { messages: [], unread: 0 });
	await json('/account/events-ticket', { ticket: 'thumbs-test-ticket' });
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.addInitScript(([folder, lang]) => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => folder, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, [project, language]);
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.evaluate(([serverUrl, lang]) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'thumbs-test-token');
		localStorage.setItem('username', 'thumbs-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora_language_preference', lang);
	}, [base, language]);
	await page.goto(`${base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });
	await page.getByText('看看这张照片和报告', { exact: true }).first().waitFor({ state: 'visible' });
	return page;
}

try {
	for (const [language, alt, remove] of [['zh-CN', '图片', '移除图片'], ['en-US', 'Image', 'Remove image']]) {
		const page = await openPage(language);
		// 已发送消息：图片只有缩略图；PDF 仍显示文件名。
		const sentImage = page.locator('main [data-kind="image"] img').first();
		await sentImage.waitFor({ state: 'visible' });
		assert.equal(await sentImage.getAttribute('alt'), alt);
		assert.match(await sentImage.getAttribute('src'), /^data:image\/png;base64,/);
		assert.equal(await page.locator('main [data-kind="image"]').count(), 2, '识别文字的图片也应是图片缩略块');
		assert.equal(await page.locator('main [data-kind="image"] [role="img"]').getAttribute('aria-label'), alt);
		await page.getByText('季度报告', { exact: false }).first().waitFor({ state: 'visible' });
		// 输入框：新附加的图片同样只显示缩略图，保留删除按钮；文档仍显示文件名。
		const fileInput = page.locator('#tour-chat-input input[type="file"]');
		await page.waitForFunction(() => document.querySelector('#tour-chat-input input[type="file"]')?.accept.includes('image/*'));
		await page.waitForFunction(() => document.querySelector('#tour-llm-select')?.textContent?.includes('deepseek-flash'));
		await fileInput.setInputFiles([
			{ name: 'new-sunset.png', mimeType: 'image/png', buffer: png },
			{ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# notes') },
		]);
		await page.locator('#tour-chat-input [data-kind="image"][data-state="done"] img').waitFor({ state: 'visible' });
		await page.getByText('notes', { exact: false }).first().waitFor({ state: 'visible' });
		assert.equal(await page.locator('#tour-chat-input [data-kind="image"] img').getAttribute('alt'), alt);
		assert.ok(await page.getByRole('button', { name: remove }).isVisible(), '图片缩略图应保留删除按钮');
		const html = await page.locator('body').evaluate(element => element.outerHTML + element.innerText);
		for (const name of ['holiday-photo', 'scan-receipt', 'new-sunset']) assert.ok(!html.includes(name), `不应显示图片文件名 ${name}`);
		const tag = language === 'zh-CN' ? 'zh' : 'en';
		if (shotDir) await page.screenshot({ path: join(shotDir, `thumbs-${tag}-light.png`) });
		await page.evaluate(() => document.documentElement.classList.add('dark'));
		await page.waitForTimeout(250);
		if (shotDir) await page.screenshot({ path: join(shotDir, `thumbs-${tag}-dark.png`) });
		// 删除按钮能移除图片。
		await page.getByRole('button', { name: remove }).click();
		await page.locator('#tour-chat-input [data-kind="image"]').waitFor({ state: 'detached' });
		await page.close();
	}
	assert.deepEqual(errors, [], `浏览器脚本错误：${errors.join(' | ')}`);
	console.log('上传图片只显示缩略图（中英、明暗、删除按钮、文档仍显示文件名）：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
