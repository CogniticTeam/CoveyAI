// 无头 UI 测试：真实发送 → 本地 ASAPI → 模拟模型流式发起一次网页搜索（本地应答），再流式写结语。
// 验证：进行中的一轮工具调用默认展开、图标转圈；这条回复结束后整组自动收起。不调用真实模型。
// 需在沙箱外运行（本地端口）；本机 Chrome 需要 --single-process 预加载，见 docs。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const home = mkdtempSync(join(tmpdir(), 'covey-tool-live-'));
process.env.TORA_HOME = home;
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { setWebFetcher } = await import('../packages/core/src/tools/web.js');
// 网页搜索真实执行，但请求在本地应答：等 2.5 秒再返回两条结果，好看清进行中的状态。
setWebFetcher(async () => {
	await new Promise(resolve => setTimeout(resolve, 2500));
	const hit = (url, title) => `<div class="result"><a class="result__a" href="${url}">${title}</a><a class="result__snippet">示例摘要</a></div></div></div>`;
	return new Response(hit('https://example.com/', 'Example Domains') + hit('https://github.com/octocat/Hello-World', 'GitHub - octocat/Hello-World'), { status: 200, headers: { 'content-type': 'text/html' } });
});
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const cloudBase = 'https://tool-live-cloud.fixture.invalid';
const shots = process.env.TOOL_SHOTS || '';
if (shots) mkdirSync(shots, { recursive: true });

const models = [{ id: 'tool-live', provider: 'custom', label: 'Tool live fixture', model: 'tool-live', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true }];
const cloudResponse = path => path === '/auth/me' ? { id: 'follow', username: 'follow' }
	: path === '/models' ? { models } : path === '/account/messages' ? { messages: [], unread: 0 }
	: path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [] } : {};
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, init) => String(url).startsWith(cloudBase) ? Promise.resolve(Response.json(cloudResponse(new URL(url).pathname))) : originalFetch(url, init);

const encoder = new TextEncoder();
const sse = (chunks, delay) => new Response(new ReadableStream({
	async start(controller) {
		for (const obj of chunks) {
			controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
			await new Promise(resolve => setTimeout(resolve, delay));
		}
		controller.enqueue(encoder.encode('data: [DONE]\n\n'));
		controller.close();
	},
}), { headers: { 'content-type': 'text/event-stream' } });
setModelFetcher(async (url, init) => {
	const body = JSON.parse(String(init?.body ?? '{}'));
	const toolDone = (body.messages ?? []).some(m => m.role === 'tool');
	if (!toolDone && body.tools?.some(tool => tool.function?.name === 'WebSearch')) {
		const args = JSON.stringify({ query: 'octocat Hello-World example' });
		const pieces = [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_live', type: 'function', function: { name: 'WebSearch', arguments: '' } }] } }] }];
		for (let i = 0; i < args.length; i += 3) pieces.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 3) } }] } }] });
		pieces.push({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
		return sse(pieces, 90);
	}
	const text = '查找完成，没有匹配的文档。这是一段慢慢写出来的结语，用来确认回复结束后工具组自动收起。工具实时结束标记。';
	const pieces = [];
	for (let i = 0; i < text.length; i += 4) pieces.push({ choices: [{ index: 0, delta: { content: text.slice(i, i + 4) } }] });
	pieces.push({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } });
	return sse(pieces, 70);
});

let server, browser;
try {
	server = await startASAPIServer({ port: 0 });
	const base = `http://127.0.0.1:${server.address().port}`;
	const executablePath = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
	browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
	for (const theme of ['light', 'dark']) {
		const page = await browser.newPage({ viewport: { width: 1100, height: 720 }, locale: 'zh-CN', deviceScaleFactor: 2 });
		page.setDefaultTimeout(20000);
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.route(`${cloudBase}/**`, route => route.fulfill({
			status: route.request().method() === 'OPTIONS' ? 204 : 200, contentType: 'application/json',
			headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' },
			...(route.request().method() === 'OPTIONS' ? {} : { body: JSON.stringify(cloudResponse(new URL(route.request().url()).pathname)) }),
		}));
		await page.routeWebSocket(/tool-live-cloud\.fixture\.invalid/, socket => { socket.send(JSON.stringify({ type: 'ready' })); socket.onMessage(v => { if (v === 'ping') socket.send('pong'); }); });
		await page.addInitScript(({ base, cloudBase, theme }) => {
			for (const [key, value] of Object.entries({ server_url: base, username: 'follow', tora_auth_token: 'fixture-token', tora_auth_api: cloudBase, tora_language_preference: 'zh', 'tora.theme': theme, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
		}, { base, cloudBase, theme });
		await page.goto(base + '/chat?new=1', { waitUntil: 'domcontentloaded' });
		const trigger = page.locator('#tour-llm-select, #tour-model-selector').first();
		await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select, #tour-model-selector'); return b && !b.disabled; });
		if (!(await trigger.innerText()).includes('tool-live')) {
			await trigger.click();
			const picker = page.getByTestId('model-picker');
			await picker.waitFor();
			await picker.getByRole('button', { name: 'tool-live', exact: true }).click();
			await page.keyboard.press('Escape');
		}
		const input = page.locator('#tour-chat-textarea');
		await input.fill('搜索一下示例仓库');
		await input.press('Enter');
		const group = page.locator('[data-tool-call-group]').last();
		await group.waitFor({ state: 'visible' });
		assert.equal(await group.getAttribute('data-state'), 'open', '进行中的一轮工具调用默认展开');
		await page.locator('[data-tool-call-group] .animate-spin').first().waitFor({ state: 'visible' });
		assert.match((await group.locator('> button').innerText()).replace(/\s+/g, ' '), /正在搜索网页/);
		assert.match((await group.locator('[data-tool-call-id="call_live"]').innerText()).replace(/\s+/g, ' '), /正在搜索网页：\s*octocat/);
		if (shots) await page.screenshot({ path: join(shots, `tool-calls-live-running-${theme}.png`) });
		await page.getByText('工具实时结束标记').waitFor({ state: 'visible', timeout: 30000 });
		await page.waitForTimeout(1200);
		const finished = page.locator('[data-role="assistant"]').last();
		assert.equal(await finished.locator('[data-tool-call-group][data-state="open"]').count(), 0, '回复结束后工具组自动收起');
		await finished.locator('[data-task-process] > button').first().click();
		const closed = finished.locator('[data-tool-call-group]');
		await closed.waitFor({ state: 'visible' });
		assert.equal(await closed.getAttribute('data-state'), 'closed');
		await closed.locator('> button').getByText('搜索了 1 次网页').waitFor({ state: 'visible' });
		if (shots) await page.screenshot({ path: join(shots, `tool-calls-live-finished-${theme}.png`) });
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('实时工具调用：进行中默认展开并转圈、回复结束自动收起：通过');
} finally {
	await browser?.close();
	server?.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server?.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(home, { recursive: true, force: true });
}
