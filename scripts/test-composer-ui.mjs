// 独立临时 ASAPI：验证新输入卡片的真实控件、项目状态条与响应式布局。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');

function contrastRatio(foreground, background) {
	const rgb = value => value.startsWith('#')
		? (value.length === 4 ? [...value.slice(1)].map(part => part + part) : value.slice(1).match(/.{2}/g)).map(part => parseInt(part, 16))
		: value.match(/[\d.]+/g).slice(0, 3).map(Number);
	const luminance = value => rgb(value).map(channel => {
		const normalized = channel / 255;
		return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
	}).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
	const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
	return (values[0] + 0.05) / (values[1] + 0.05);
}

const testHome = mkdtempSync(join(tmpdir(), 'tora-composer-ui-'));
const project = join(testHome, 'Covey');
mkdirSync(project);
execFileSync('git', ['init', '-b', 'main', project], { stdio: 'ignore' });
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg } = await import('../packages/core/src/asapi/protocol.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

try {
	const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, locale: 'zh-CN' });
	// Never reach the production account service: anything the test does not mock gets a local 404.
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(folder => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN',
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => folder, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, project);
	await page.goto(base + '/', { waitUntil: 'commit' });
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/auth/me', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'composer-test', username: 'composer-test' }) }));
	// New chats no longer pick a model and the composer hides its input until one is chosen,
	// so the account starts with one custom model that the test picks below.
	let cloudModels = [{ id: 'composer-model', provider: 'custom', label: 'Composer', model: 'composer-model', baseURL: 'http://composer-model.invalid/v1', apiKey: 'test', enabled: true, vision: null }];
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/billing/subscription', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false }) }));
await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/tochat/quota', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: {planId:'plus',name:'Covey Plus',expiresAt:'2099-01-01T00:00:00Z'}, windows: [{key:'fiveHour',remainingPercent:100,resetAt:null}], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 }) }));
await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: cloudModels }) }));
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/polls/config', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true, entryVisible: true }) }));
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/account/messages', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [], unread: 0 }) }));
	await page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com/account/events-ticket', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ticket: 'composer-test-ticket' }) }));
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.evaluate(serverUrl => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'composer-test-token');
		localStorage.setItem('username', 'composer-test');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora:first-run:tour:v1', '1');
	}, base);
	await page.reload({ waitUntil: 'domcontentloaded' });
	const card = page.locator('#tour-chat-input').first();
	await card.waitFor({ state: 'visible' });
	await page.locator('#tour-workspace-picker').first().click();
	await page.locator('[data-slot="popover-content"]').getByRole('button', { name: '选择文件夹', exact: true }).click();
	await page.locator('#tour-workspace-picker').first().getByText('Covey').waitFor({ state: 'visible' });
	await page.locator('#tour-permission-mode').first().click();
	await page.getByRole('menuitemradio', { name: /完全访问/ }).click();
	await page.keyboard.press('Escape');
	await page.getByRole('menu').waitFor({ state: 'hidden' });
	await page.locator('#tour-llm-select').first().click();
	await page.locator('[data-slot="popover-content"]').getByRole('button', { name: 'composer-model', exact: true }).click();
	await page.locator('[data-slot="popover-content"]').waitFor({ state: 'hidden' });
	assert.equal(await page.getByText('本地', { exact: true }).count(), 0, '新聊天项目条不应再显示本地标签');
	assert.equal(await page.locator('.composer-context svg.lucide-git-branch').count(), 0, '新聊天项目条不应再显示 Git 按钮');
	await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-chat-greeting]')).opacity === '1');
	await page.mouse.move(100, 50);
	await page.locator('#tour-chat-textarea').first().focus();
	await page.waitForTimeout(250);
	assert.equal(await page.locator('#tour-chat-textarea').first().getAttribute('placeholder'), '随心输入');
	const colors = await page.evaluate(() => {
		const root = getComputedStyle(document.documentElement);
		const textarea = document.querySelector('#tour-chat-textarea');
		return {
			tertiary: root.getPropertyValue('--text-tertiary').trim(),
			sidebar: root.getPropertyValue('--sidebar').trim(),
			background: root.getPropertyValue('--background').trim(),
			placeholder: getComputedStyle(textarea, '::placeholder').color,
		};
	});
	assert.ok(contrastRatio(colors.tertiary, colors.sidebar) >= 4.5, '侧栏时间的对比度应至少达到 4.5:1');
	assert.ok(contrastRatio(colors.placeholder, colors.background) >= 4.5, `输入占位文字的对比度应至少达到 4.5:1（${JSON.stringify(colors)}）`);
	const greeting = page.getByRole('heading', { level: 1 }).first();
	const greetingFont = await greeting.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
	// v1.1.3 greeting: clamp(1.5rem, 2.1vw, 1.875rem).
	assert.ok(greetingFont >= 24 && greetingFont <= 30, '欢迎标题应使用克制的响应式字号');
	const meta = page.locator('.composer-meta').first();
	assert.ok(await meta.getByRole('button', { name: /完全访问/ }).count(), '权限控件应在卡片下方的选项行');
	assert.ok(await meta.locator('#tour-llm-select').count(), '模型控件应在卡片下方的选项行');
	assert.ok(await card.locator('#tour-send-button').count(), '发送控件应在卡片底部');
	const sendButtonBox = await card.locator('#tour-send-button').boundingBox();
	assert.equal(sendButtonBox?.width, 32, '发送按钮应为 32px 的紧凑方形');
	assert.equal(sendButtonBox?.height, 32, '发送按钮应为 32px 的紧凑方形');
	assert.ok(await card.locator('svg.lucide-mic').count(), '语音控件应保留');
	const contextBox = await page.locator('.composer-context').first().boundingBox();
	const cardBox = await card.boundingBox();
	assert.ok(contextBox && cardBox && contextBox.y > cardBox.y + cardBox.height && cardBox.height >= 40 && cardBox.height <= 64
		&& cardBox.width >= 700 && cardBox.width <= 750,
		'项目入口应位于约 736px 宽、单行高度（v1.1.3 约 44px）的输入卡片下方');
	const textarea = page.locator('#tour-chat-textarea').first();
	const initialTextHeight = (await textarea.boundingBox()).height;
	await textarea.fill('第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行');
	await page.waitForFunction(before => document.querySelector('#tour-chat-textarea')?.getBoundingClientRect().height > before, initialTextHeight);
	assert.ok((await textarea.boundingBox()).height <= 170, '多行输入应增高，但不能无限挤占聊天内容');
	await textarea.fill('');
	await page.waitForFunction(before => document.querySelector('#tour-chat-textarea')?.getBoundingClientRect().height <= before, initialTextHeight);
	await page.screenshot({ path: '/tmp/tora-composer-light.png' });
	await page.evaluate(() => document.documentElement.classList.add('dark'));
	await page.waitForTimeout(250);
	if (process.env.TORA_DEBUG_COMPOSER) console.log('composer colors', await page.evaluate(() => ['#tour-workspace-picker', '#tour-llm-select', '#tour-permission-mode', '.composer-context', '#tour-chat-input'].map(selector => { const element = document.querySelector(selector); const style = element ? getComputedStyle(element) : null; return { selector, color: style?.color, background: style?.backgroundColor }; })));
	await page.screenshot({ path: '/tmp/tora-composer-dark.png' });
	await page.setViewportSize({ width: 960, height: 700 });
	await page.waitForFunction(() => {
		const card = document.querySelector('#tour-chat-input');
		const send = document.querySelector('#tour-send-button');
		if (!card || !send) return false;
		const a = card.getBoundingClientRect(); const b = send.getBoundingClientRect();
		return b.left >= a.left && b.right <= a.right && b.bottom <= a.bottom;
	});
	await page.screenshot({ path: '/tmp/tora-composer-narrow.png' });
	await page.evaluate(folder => {
		localStorage.setItem('tora-project-names-v1', JSON.stringify({ [folder]: '超长项目名称用于验证标题可以自动换行而不会超出窗口' }));
		window.dispatchEvent(new Event('tora-project-names-changed'));
	}, project);
	await page.getByRole('heading', { level: 1, name: /超长项目名称/ }).waitFor({ state: 'visible' });
	await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-chat-greeting]')).opacity === '1');
	const longGreetingBox = await page.getByRole('heading', { level: 1 }).first().boundingBox();
	// Wrapped means at least two lines of the heading's own line height (the font is smaller since v1.1.3).
	const greetingLine = await page.getByRole('heading', { level: 1 }).first().evaluate(element => parseFloat(getComputedStyle(element).lineHeight));
	assert.ok(longGreetingBox && longGreetingBox.x >= 0 && longGreetingBox.x + longGreetingBox.width <= 960 && longGreetingBox.height >= greetingLine * 1.9,
		'长项目名在窄窗口应换行且不超出视口');
	await page.screenshot({ path: '/tmp/tora-composer-long-project.png' });
	await page.evaluate(() => {
		localStorage.removeItem('tora-project-names-v1');
		window.dispatchEvent(new Event('tora-project-names-changed'));
	});
	const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
	const { session_id: sessionId } = await (await fetch(`${base}/sessions/`, {
		method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ agent_id: agentId, cwd: project }),
	})).json();
	await page.setViewportSize({ width: 1360, height: 850 });
	await page.goto(`${base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });
	await page.locator('#tour-chat-input').first().waitFor({ state: 'visible' });
	await page.locator('.composer-context').waitFor({ state: 'visible' });
	await page.locator('#tour-workspace-picker').waitFor({ state: 'visible' });
	assert.equal(await page.locator('#tour-workspace-picker').count(), 1, '已有 ID 但尚无消息的欢迎页仍应显示项目状态栏');
	await page.screenshot({ path: '/tmp/tora-composer-empty-session.png' });
	const record = loadSessionRecord(sessionId);
	record.display = [userMsg('已有消息测试')];
	saveSessionRecord(record);
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.getByText('已有消息测试', { exact: true }).first().waitFor({ state: 'visible' });
	assert.equal(await page.locator('.composer-context').count(), 0, '真正进入有消息的会话后应隐藏整条项目状态栏');
	assert.equal(await page.locator('#tour-workspace-picker').count(), 0, '有消息的会话不应残留文件夹按钮');
	const existingCard = await page.locator('#tour-chat-input').first().boundingBox();
	assert.ok(existingCard && existingCard.height >= 40 && existingCard.height <= 64, '隐藏状态栏后输入卡片不能出现负边距或异常高度');
	assert.equal(await page.locator('#tour-llm-select').first().count(), 1);
	assert.equal(await page.locator('#tour-permission-mode').first().count(), 1);
	await page.screenshot({ path: '/tmp/tora-composer-existing.png' });
	// 图像附件必须转为 data URL，不能把本机路径送给模型。
	cloudModels = [{ id: 'deepseek-ui-test', provider: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash', baseURL: 'https://api.deepseek.com/v1', apiKey: 'test', enabled: true, vision: null }];
	const { saveConfig } = await import('../packages/core/src/config.js');
	saveConfig({ modelList: cloudModels });
	record.config.chat_model_config = { type: 'openai_compatible', credential_id: 'cocode-models', model: 'deepseek-flash', parameters: {} };
	saveSessionRecord(record);
	await page.reload({ waitUntil: 'domcontentloaded' });
	const fileInput = page.locator('#tour-chat-input input[type="file"]');
	await page.waitForFunction(() => document.querySelector('#tour-chat-input input[type="file"]')?.accept.includes('image/*'));
	// 附件按钮对所有模型开放；看图模型的卡片加载后图片才按图片发送。
	await page.waitForFunction(() => document.querySelector('#tour-llm-select')?.textContent?.includes('deepseek-flash'));
	await fileInput.setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9W4YtuwAAAAASUVORK5CYII=', 'base64') });
	// 图片只显示缩略图，不显示文件名（见 test-image-thumbnails-ui.mjs）。
	const image = page.locator('#tour-chat-input [data-kind="image"][data-state="done"] img');
	await image.waitFor({ state: 'visible' });
	// 缩略图用本地 blob 预览（12-18 起），发送时仍内联为 data URL；任何时候都不能是 file://。
	assert.match(await image.getAttribute('src'), /^(blob:|data:image\/png;base64,)/, '图片附件应内联，不得传 file://');
	const previousFetch = globalThis.fetch;
	let modelRequest = null;
	globalThis.fetch = async (_url, init) => {
		const body = JSON.parse(init?.body || '{}');
		if (body.messages?.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'))) modelRequest = body;
		return new Response('data: {"choices":[{"delta":{"content":"图片已收到"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
	};
	try {
		await page.locator('#tour-chat-textarea').first().fill('描述图片');
		// 刷新页面后模型列表还在加载时不能发送，Enter 也不会发送；等按钮可用再按 Enter。
		await page.waitForFunction(() => document.querySelector('#tour-send-button')?.disabled === false);
		await page.locator('#tour-chat-textarea').first().press('Enter');
		for (let attempt = 0; attempt < 400 && !modelRequest; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
		const user = modelRequest?.messages.find(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'));
		assert.match(user?.content.find(part => part.type === 'image_url')?.image_url?.url || '', /^data:image\/png;base64,/, '发往模型的图片必须是 data URL');
	} finally { globalThis.fetch = previousFetch; }
	// 文档附件（任何模型都可用）：本机提取为文字，带“文件 N”标注发给模型；拖入时整窗提示；只发附件也能发送。
	await page.getByText('图片已收到').first().waitFor({ state: 'visible' });
	await fileInput.setInputFiles([
		{ name: '预算.csv', mimeType: 'text/csv', buffer: Buffer.from('项目,金额\n差旅,1200\n') },
		{ name: '说明.md', mimeType: 'text/markdown', buffer: Buffer.from('# 说明\n差旅上限 1000 元') },
	]);
	await page.getByText('预算.csv', { exact: true }).first().waitFor({ state: 'visible' });
	await page.getByText('说明.md', { exact: true }).first().waitFor({ state: 'visible' });
	await page.screenshot({ path: '/tmp/tora-composer-documents.png' });
	await page.evaluate(() => {
		const transfer = new DataTransfer();
		transfer.items.add(new File(['drag'], 'drag.txt', { type: 'text/plain' }));
		window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: transfer, bubbles: true, cancelable: true }));
	});
	await page.getByTestId('attachment-drop-overlay').waitFor({ state: 'visible' });
	await page.screenshot({ path: '/tmp/tora-composer-drop.png' });
	await page.evaluate(() => {
		const transfer = new DataTransfer();
		transfer.items.add(new File(['拖入的内容'], '拖入.txt', { type: 'text/plain' }));
		window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
	});
	await page.getByTestId('attachment-drop-overlay').waitFor({ state: 'hidden' });
	await page.getByText('拖入.txt', { exact: true }).first().waitFor({ state: 'visible' });
	await fileInput.setInputFiles({ name: '旧表.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('x') });
	await page.getByText(/无法添加“旧表.xls”/).first().waitFor({ state: 'visible' });
	let documentRequest = null;
	globalThis.fetch = async (_url, init) => {
		const body = JSON.parse(init?.body || '{}');
		if (JSON.stringify(body.messages || []).includes('<file index=')) documentRequest = body;
		return new Response('data: {"choices":[{"delta":{"content":"差旅超出上限"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
	};
	try {
		await page.locator('#tour-send-button').first().click();
		for (let attempt = 0; attempt < 100 && !documentRequest; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
		const sent = JSON.stringify(documentRequest?.messages || []);
		assert.match(sent, /用户附加了 3 个文件/, '三个文档都应随消息发送');
		assert.match(sent, /name=\\"预算.csv\\"/);
		assert.match(sent, /差旅上限 1000 元/);
		assert.match(sent, /拖入的内容/);
		assert.doesNotMatch(sent, /旧表/, '读取失败的文件不应发出');
		await page.getByText('差旅超出上限').first().waitFor({ state: 'visible' });
		await page.screenshot({ path: '/tmp/tora-chat-documents-sent.png' });
	} finally { globalThis.fetch = previousFetch; }
	// Inside a conversation the composer is the one-line capsule. It switches rows for manual newlines
	// and wrapping, then shrinks. (The Covey Chat page, its Doubao free model and the official/custom
	// source switch were removed in v1.1.3.)
	const capsule = page.locator('.composer-shell[data-composer-variant="capsule"]');
	const composer = capsule.locator('textarea');
	await capsule.waitFor({state:'visible'});
	const expectRows = async expanded => {
		await page.waitForFunction(expected => {
			const shell = document.querySelector('.composer-shell[data-composer-variant="capsule"]');
			if (!shell || shell.dataset.multiline !== String(expected)) return false;
			const editor = shell.querySelector('.composer-editor').getBoundingClientRect();
			const button = shell.querySelector('#tour-send-button').getBoundingClientRect();
			return expected ? button.top >= editor.bottom : button.top < editor.bottom;
		}, expanded);
	};
	await composer.fill('第一行'); await expectRows(false);
	await composer.press('Shift+Enter'); await expectRows(true);
	await composer.fill('自动换行测试'.repeat(30)); await expectRows(true);
	await page.waitForTimeout(200); await expectRows(true); // no expand/collapse oscillation
	await page.setViewportSize({width:960,height:700}); await expectRows(true);
	await page.screenshot({path:'/tmp/tora-chat-composer-multiline.png'});
	await composer.fill('你好'); await expectRows(false);
	// The IME guard: confirming a candidate with Enter must neither clear the text nor send it.
	const before = page.url();
	await composer.fill('你好');
	await composer.evaluate(element => {
		element.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
		element.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true,data:'你好'}));
		element.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,cancelable:true,key:'Enter',isComposing:false}));
		element.dispatchEvent(new KeyboardEvent('keyup', {bubbles:true,key:'Enter'}));
	});
	await page.waitForTimeout(200);
	assert.equal(await composer.inputValue(), '你好', '候选字确认不能清空输入或发送');
	assert.equal(page.url(), before, '候选字确认不能发送或切换会话');
	await composer.fill('');
	assert.deepEqual(errors, [], `浏览器脚本错误：${errors.join(' | ')}`);
	console.log('紧凑输入卡片与 DeepSeek 图片附件前端到模型请求全链路：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
