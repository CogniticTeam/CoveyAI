// 隔离本地会话验证「深度思考」展开后的排版：没有外框、左缘与标题对齐、标题与正文和下方内容的间距，
// 覆盖进行中、已完成、收起、很长、含代码和列表、与工具调用交替、Covey / Corvo、深浅色、三种语言和窄窗口。
// 不调用真实模型，不访问外部网络。THINKING_BASELINE=1 时只截图不断言，用来拍改动前的对比图。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium');
const baseline = process.env.THINKING_BASELINE === '1';
const shots = process.env.THINKING_SHOTS || join(tmpdir(), 'covey-thinking-shots');
mkdirSync(shots, { recursive: true });
const testHome = mkdtempSync(join(tmpdir(), 'tora-thinking-layout-'));
process.env.TORA_HOME = testHome;
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');

// 账号服务和模型都在本地应答。进行中的思考由模拟模型逐段流出，历史记录里的未完成内容会被核心收尾，量不到。
const cloudBase = 'https://thinking-cloud.fixture.invalid';
const models = [{ id: 'thinking-live', provider: 'custom', label: 'Thinking fixture', model: 'thinking-live', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true }];
const cloud = path => ({ '/auth/me': { id: 'thinking-test', username: 'demo' }, '/models': { models }, '/polls/config': { enabled: true, entryVisible: true }, '/account/messages': { messages: [], unread: 0 }, '/account/events-ticket': { ticket: 'thinking-ticket' }, '/tochat/quota': { enabled: false, models: [] } })[path] ?? {};
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, init) => String(url).startsWith(cloudBase) ? Promise.resolve(Response.json(cloud(new URL(url).pathname))) : originalFetch(url, init);
const liveThinking = '如果下雨，先看降雨时间，再决定是否改走平路。\n\n- 小雨：照常出发，带上雨衣\n- 大雨：改到第二天，或者换成室内活动';
const liveAnswer = '小雨可以照常走，大雨建议改期。以上是下雨时的安排。';
setModelFetcher(async () => {
	const pieces = [];
	for (let i = 0; i < liveThinking.length; i += 4) pieces.push([{ reasoning_content: liveThinking.slice(i, i + 4) }, 60]);
	pieces.push([{ reasoning_content: '。' }, 2500]);
	for (let i = 0; i < liveAnswer.length; i += 4) pieces.push([{ content: liveAnswer.slice(i, i + 4) }, 40]);
	const encoder = new TextEncoder();
	return new Response(new ReadableStream({
		async start(controller) {
			for (const [delta, delay] of pieces) {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`));
				await new Promise(resolve => setTimeout(resolve, delay));
			}
			controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`));
			controller.close();
		},
	}), { headers: { 'content-type': 'text/event-stream' } });
});
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

const start = '2026-12-21T12:00:00.000Z';
const end = '2026-12-21T12:00:04.000Z';
const text = (id, value) => ({ id, type: 'text', text: value, created_at: start, finished_at: end });
const thinking = (id, value) => ({ id, type: 'thinking', thinking: value, created_at: start, finished_at: end });
const call = (id, name, input) => ({ id, type: 'tool_call', name, input: JSON.stringify(input), state: 'finished', created_at: start, finished_at: end });
const result = (id, name, output) => ({ id, type: 'tool_result', name, output: [text(`${id}-out`, output)], state: 'success', created_at: start, finished_at: end });
const reply = (id, content) => Object.assign(assistantMsgShell(id), { created_at: start, finished_at: end, content });

const plain = '用户想要一份周末徒步的准备清单。先确认路线长度和天气，再按必带、建议带两类整理，这样最容易照着收拾。\n\n回答保持简短，提醒带够水，并说明下雨时可以改走平路。';
const rich = '## 先列出要点\n\n- 路线约 12 公里，爬升 400 米\n- 每人至少 1.5 升水\n\n1. 估算用时\n2. 留出休息时间\n\n用 `distance / speed` 估算：\n\n```js\nconst hours = 12 / 4 + 400 / 600;\nconsole.log(hours.toFixed(1));\n```\n\n结果约 3.7 小时，加上休息按 5 小时安排。';
const long = Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 步：核对这一段路线的距离、坡度和补给点，确认没有遗漏之后再看下一段。`).join('\n\n');
const conversation = [
	userMsg('帮我准备周末徒步的清单'),
	reply('plain', [thinking('plain-t', plain), text('plain-a', '**必带**：水、午餐、雨衣和急救包。\n\n**建议带**：登山杖、备用袜子和充电宝。')]),
	userMsg('大概要走多久？'),
	reply('mixed', [
		thinking('mixed-1', rich),
		call('read', 'Read', { path: 'route.md' }), result('read', 'Read', '     1\t# 路线'),
		text('mixed-note', '我先看一下路线文件，再核对时间。'),
		thinking('mixed-2', '路线文件里的距离和估算一致，可以直接给出结论。'),
		text('mixed-a', '全程大约需要 5 小时，建议早上 8 点出发。'),
	]),
	userMsg('把每一段都检查一遍'),
	reply('long', [thinking('long-t', long), text('long-a', '每一段都检查过了，没有遗漏。')]),
];

async function seed(mode) {
	const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
	const { session_id: sessionId } = await (await fetch(`${base}/sessions/`, {
		method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agentId }),
	})).json();
	const record = loadSessionRecord(sessionId);
	record.config.workspace_mode = mode;
	record.display = conversation;
	saveSessionRecord(record);
	return `${base}/chat/${agentId}/${sessionId}`;
}

/** 量出思考块的外框样式和它与标题、下一段内容之间的可见距离。 */
const measure = async block => baseline ? null : block.evaluate(element => {
	const trigger = element.querySelector('[data-slot="collapsible-trigger"]');
	const content = element.querySelector('[data-slot="collapsible-content"]');
	const markdown = content.querySelector('.cn-markdown') ?? content;
	const textBox = root => {
		const range = document.createRange();
		range.selectNodeContents(root);
		const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
		return { left: Math.min(...rects.map(rect => rect.left)), top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom)) };
	};
	const frames = [content, markdown].map(node => {
		const style = getComputedStyle(node);
		return { background: style.backgroundColor, border: style.borderTopWidth, radius: style.borderTopLeftRadius, inset: style.paddingLeft, overflowY: style.overflowY, clipped: node.scrollHeight - node.clientHeight };
	});
	const row = trigger.getBoundingClientRect();
	const title = textBox(trigger.querySelector('span'));
	const body = textBox(markdown);
	const bubble = element.closest('[data-slot="bubble"]');
	const next = bubble.nextElementSibling ?? bubble.closest('[data-task-process]')?.nextElementSibling;
	const nextTop = next && next.dataset.slot === 'bubble' ? next.getBoundingClientRect().top : null;
	return { frames, align: body.left - title.left, above: content.getBoundingClientRect().top + parseFloat(getComputedStyle(content).paddingTop) - (row.top + row.height / 2 + parseFloat(getComputedStyle(trigger).lineHeight) / 2), row: row.height, below: nextTop === null ? null : nextTop - markdown.getBoundingClientRect().bottom, fontSize: getComputedStyle(markdown).fontSize, color: getComputedStyle(markdown).color, headings: [...markdown.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(node => getComputedStyle(node).fontSize), wide: markdown.scrollWidth - markdown.clientWidth };
});

async function open({ url, mode, theme, language, width = 1180 }) {
	const context = await browser.newContext({ viewport: { width, height: 1100 }, locale: language, deviceScaleFactor: 2 });
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await context.route(target => !/^(127\.0\.0\.1|localhost)$/.test(target.hostname) && !/^(data|blob):/.test(target.protocol), route => route.fulfill({
		status: 200, contentType: 'application/json',
		headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' },
		body: JSON.stringify(route.request().url().startsWith(cloudBase) ? cloud(new URL(route.request().url()).pathname) : {}),
	}));
	await page.routeWebSocket(/thinking-cloud\.fixture\.invalid/, socket => { socket.send(JSON.stringify({ type: 'ready' })); socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.addInitScript(({ serverUrl, cloudBase, theme, language, mode }) => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => language,
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		for (const [key, value] of Object.entries({
			server_url: serverUrl, tora_auth_token: 'thinking-token', tora_auth_api: cloudBase, 'covey:permission-onboarding:v1': 'done', username: 'demo', 'tora.theme': theme, tora_language_preference: language,
			'covey:workspace-mode:v1': mode, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1',
			'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }),
		})) localStorage.setItem(key, value);
	}, { serverUrl: base, cloudBase, theme, language, mode });
	await page.goto(url, { waitUntil: 'domcontentloaded' });
	const replies = page.locator('[data-role="assistant"]');
	return { page, replies, errors, close: () => context.close() };
}

/** 历史回复默认收起：先确认收起，再展开过程和其中每一段思考。 */
async function expand(target) {
	await target.locator('[data-task-process] > button').first().click();
	const triggers = target.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /深度思考|Thinking/ });
	const count = await triggers.count();
	assert.ok(count > 0, '过程里有思考块');
	for (let index = 0; index < count; index += 1) {
		assert.equal(await triggers.nth(index).getAttribute('data-state'), 'closed', '已完成的思考默认收起');
		await triggers.nth(index).click();
	}
	await target.locator('.cn-markdown').first().waitFor({ state: 'visible' });
	return triggers.locator('xpath=..');
}

function check(size, label) {
	if (baseline) return;
	for (const frame of size.frames) {
		assert.equal(frame.background, 'rgba(0, 0, 0, 0)', `${label}：没有底色`);
		assert.equal(frame.border, '0px', `${label}：没有边框`);
		assert.equal(frame.radius, '0px', `${label}：没有圆角`);
		assert.equal(frame.inset, '0px', `${label}：没有为框留的内边距`);
		assert.ok(frame.clipped <= 1, `${label}：内容没有被截断`);
	}
	assert.ok(Math.abs(size.align) <= 1.5, `${label}：正文与标题左缘对齐（差 ${size.align}px）`);
	assert.ok(size.above >= 8 && size.above <= 12, `${label}：标题与正文间距 ${size.above}px`);
	assert.equal(size.row, 32, `${label}：标题行与工具行同高`);
	if (size.below !== null) assert.ok(size.below > size.above && size.below <= 24, `${label}：正文与下方内容间距 ${size.below}px`);
	assert.equal(size.fontSize, '13px', `${label}：比正式回答小一号`);
	for (const heading of size.headings) assert.equal(heading, '13px', `${label}：思考里的标题不放大`);
	assert.ok(size.wide <= 1, `${label}：没有横向溢出`);
}

try {
	const urls = { covey: await seed('covey'), corvo: await seed('corvo') };
	const runs = [
		{ mode: 'covey', theme: 'light', language: 'zh-CN' },
		{ mode: 'corvo', theme: 'dark', language: 'zh-CN' },
		{ mode: 'corvo', theme: 'light', language: 'en-US' },
		{ mode: 'covey', theme: 'dark', language: 'zh-TW' },
		{ mode: 'covey', theme: 'light', language: 'zh-CN', width: 480 },
	];
	for (const run of runs) {
		const name = `${run.mode}-${run.theme}-${run.language}${run.width ? '-narrow' : ''}`;
		const { page, replies, errors, close } = await open({ ...run, url: urls[run.mode] });

		await replies.nth(2).waitFor({ state: 'visible', timeout: 20000 });

		for (const [index, key] of [[0, 'plain'], [1, 'mixed'], [2, 'long']]) {
			const target = replies.nth(index);
			await target.scrollIntoViewIfNeeded();
			const blocks = await expand(target);
			await page.waitForTimeout(250);
			for (let order = 0; order < await blocks.count(); order += 1) {
				const size = await measure(blocks.nth(order));
				if (order === 0 && run === runs[0]) console.log(key, JSON.stringify(size));
				check(size, `${name} ${key} ${order + 1}`);
			}
			if (key !== 'long') await target.screenshot({ path: join(shots, `${name}-${key}.png`) });
			else {
				// 很长的思考随页面滚动，最后一段能滚到并看见。
				const last = target.getByText('第 40 步', { exact: false });
				await last.scrollIntoViewIfNeeded();
				assert.equal(await last.isVisible(), true);
				await page.waitForTimeout(200);
				await page.screenshot({ path: join(shots, `${name}-long.png`) });
			}
			// 再点一次能收起，且不留空白。
			const trigger = blocks.first().locator('> [data-slot="collapsible-trigger"]');
			await trigger.click();
			assert.equal(await trigger.getAttribute('data-state'), 'closed');
			const box = await blocks.first().boundingBox();
			const head = await trigger.boundingBox();
			assert.ok(box.height - head.height <= 1, '收起后不留多余空白');
		}
		assert.deepEqual(errors, []);
		await close();
	}
	// 进行中：自动展开；回复结束后自动收起，再展开时排版不变。
	for (const theme of ['light', 'dark']) {
		const { page, replies, errors, close } = await open({ url: `${base}/chat?new=1`, mode: theme === 'light' ? 'covey' : 'corvo', theme, language: 'zh-CN' });
		page.setDefaultTimeout(20000);
		const picker = page.locator('#tour-llm-select, #tour-model-selector').first();
		await page.waitForFunction(() => { const button = document.querySelector('#tour-llm-select, #tour-model-selector'); return button && !button.disabled; });
		if (!(await picker.innerText()).includes('thinking-live')) {
			await picker.click();
			await page.getByTestId('model-picker').getByRole('button', { name: 'thinking-live', exact: true }).click();
			await page.keyboard.press('Escape');
		}
		const input = page.locator('#tour-chat-textarea');
		await input.fill('再想想下雨怎么办');
		await input.press('Enter');
		const live = replies.last();
		await live.getByText('换成室内活动').waitFor({ state: 'visible' });
		const block = live.locator('[data-slot="collapsible-trigger"][data-state="open"]').filter({ hasText: '深度思考' }).locator('xpath=..');
		check(await measure(block), `${theme} 进行中`);
		await page.waitForTimeout(500);
		await page.screenshot({ path: join(shots, `live-running-${theme}.png`) });
		await live.getByText('以上是下雨时的安排').waitFor({ state: 'visible' });
		await live.locator('[data-task-process][data-state="closed"]').waitFor({ state: 'visible' });
		const done = await expand(live);
		await page.waitForTimeout(250);
		check(await measure(done.first()), `${theme} 刚结束`);
		await page.screenshot({ path: join(shots, `live-finished-${theme}.png`) });
		assert.deepEqual(errors, []);
		await close();
	}
	console.log(`思考排版：无外框、左缘对齐、间距、代码列表、长内容、进行中与收起、双模式、深浅色、三语、窄窗口：${baseline ? '仅截图' : '通过'}\n截图：${shots}`);
} finally {
	// 单进程无头 Chrome 偶尔关不干净，最多等 5 秒。
	await Promise.race([browser.close(), new Promise(resolve => setTimeout(resolve, 5000))]);
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
// 走到这里说明断言都已通过（失败会在上面直接抛出），不等残留句柄。
process.exit(0);
