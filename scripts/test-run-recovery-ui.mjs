// 无头 UI 测试：任务中途服务出错 → 显示“继续” → 点击后从已完成的步骤接着做；服务繁忙时等待较久会提示。不调用真实模型。
// 需在沙箱外运行（本地端口）；本机 Chrome 需要 --single-process 预加载，见 docs。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const home = mkdtempSync(join(tmpdir(), 'covey-run-recovery-'));
process.env.TORA_HOME = home;
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const cloudBase = 'https://tool-live-cloud.fixture.invalid';
const shots = process.env.RECOVERY_SHOTS || '';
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
let failed = false, busy = 0;
const toolCall = (id, args) => sse([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'WebSearch', arguments: JSON.stringify(args) } }] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }], 5);
setModelFetcher(async (url, init) => {
	const body = JSON.parse(String(init?.body ?? '{}'));
	const text = JSON.stringify(body.messages), tools = (body.messages ?? []).filter(m => m.role === 'tool').length;
	if (!body.tools) return Response.json({ choices: [{ message: { role: 'assistant', content: '标题' } }] });
	if (text.includes('只聊天')) return Response.json({ error: { message: '服务内部错误' } }, { status: 500 });
	if (!tools) return toolCall('call_first', { query: '' });
	if (!failed) { failed = true; return Response.json({ error: { message: '服务内部错误' } }, { status: 500 }); }
	if (busy < 3) { busy++; return Response.json({ error: { message: 'overloaded' } }, { status: 503 }); }
	return sse([{ choices: [{ index: 0, delta: { content: '已接着完成剩余步骤。恢复结束标记。' } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }], 5);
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
		failed = false; busy = 0;
		const input = page.locator('#tour-chat-textarea');
		await input.fill('完成两步任务');
		await input.press('Enter');
		const resume = page.getByTestId('resume-task');
		await resume.waitFor({ state: 'visible' });
		assert.equal(await page.getByRole('alert').count(), 1, '只有一张错误卡片');
		assert.equal(await page.getByRole('alert').getByTestId('resume-task').count(), 1, '“继续”在错误卡片里');
		if (shots) await page.screenshot({ path: join(shots, `run-failed-${theme}.png`) });
		await resume.click();
		await page.getByText(/模型服务繁忙，\d+ 秒后自动重试/).waitFor({ state: 'visible', timeout: 15000 });
		if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: join(shots, `run-retry-${theme}.png`) }); }
		await page.getByText('恢复结束标记').waitFor({ state: 'visible', timeout: 20000 });
		assert.equal(await resume.count(), 0, '完成后不再显示继续');
		// 没有做过任何步骤的普通聊天出错，只显示原来的错误提示。
		await page.goto(base + '/chat?new=1', { waitUntil: 'domcontentloaded' });
		await input.fill('只聊天');
		await input.press('Enter');
		await page.getByText('服务内部错误').first().waitFor({ state: 'visible' });
		await page.waitForTimeout(300);
		assert.equal(await resume.count(), 0);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('出错后继续任务与繁忙提示：通过');
} finally {
	await browser?.close();
	server?.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server?.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(home, { recursive: true, force: true });
}
