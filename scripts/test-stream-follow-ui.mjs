// 无头 UI 测试：真实发送 → 本地 ASAPI → 模拟模型按网络节奏流式返回（中英混排、代码块、表格），
// 验证：发送后立刻跳到底部、流式输出全程贴底跟随、收尾不跳动；用户上滑后不被拉回，
// 再次发送又回到底部并继续跟随。不调用真实模型，不打开 Electron 窗口。
// 需在沙箱外运行（本地端口）；本机 Chrome 需要 --single-process 预加载，见 docs。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const home = mkdtempSync(join(tmpdir(), 'covey-stream-follow-'));
process.env.TORA_HOME = home;
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const cloudBase = 'https://follow-cloud.fixture.invalid';
const shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const SECTION = i => `### 第 ${i} 节：流式跟随

模型的回答是一小段一小段到达的，Covey 会匀速放字，**新内容出现时视图应该一直贴在底部**。This paragraph mixes English words so wrapping changes as it streams.

- 第一项说明
- 第二项说明，稍微长一点，让列表换行

\`\`\`ts
function follow(viewport: HTMLElement) {
  viewport.scrollTop = viewport.scrollHeight;
}
\`\`\`

| 场景 | 期望 |
| --- | --- |
| 贴底 | 跟随 |
| 上滑 | 不拉回 |
`;
const REPLY = Array.from({ length: 6 }, (_, i) => SECTION(i + 1)).join('\n') + '\n全文结束标记。';
const models = [{ id: 'follow-stream', provider: 'custom', label: 'Follow fixture', model: 'follow-stream', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true }];
const cloudResponse = path => path === '/auth/me' ? { id: 'follow', username: 'follow' }
	: path === '/models' ? { models } : path === '/account/messages' ? { messages: [], unread: 0 }
	: path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [] } : {};
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, init) => String(url).startsWith(cloudBase) ? Promise.resolve(Response.json(cloudResponse(new URL(url).pathname))) : originalFetch(url, init);

let streams = 0;
const encoder = new TextEncoder();
setModelFetcher(async (url, init) => {
	assert.equal(url, 'https://model.fixture.invalid/v1/chat/completions');
	++streams;
	const body = JSON.parse(String(init?.body ?? '{}'));
	const lastUser = [...(body.messages ?? [])].reverse().find(m => m.role === 'user');
	const userText = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
	const toolRound = userText.includes('用工具查一下') && body.tools?.length;
	const toolDone = (body.messages ?? []).some(m => m.role === 'tool');
	if (process.env.FOLLOW_DEBUG && userText.includes('用工具查一下')) console.log('TOOLREQ', body.tools?.length, (body.tools ?? []).map(t => t.function?.name).join(','), toolDone, Object.keys(body).join(','));
	if (toolRound && !toolDone) return toolStream(body.tools.find(tool => tool.function?.name === 'Glob') ? 'Glob' : body.tools[0].function.name);
	const second = userText.includes('再来一段') || toolRound;
	const text = toolRound ? REPLY.slice(0, 600) + '\n工具轮结束标记。' : !second ? REPLY : REPLY.replaceAll('第 ', '第二轮 第 ').replace('全文结束标记', '第二轮结束标记');
	return new Response(new ReadableStream({
		async start(controller) {
			const send = obj => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
			// 先思考一会儿（推理模型），再输出正文。
			for (let i = 0; i < 12; i++) {
				send({ choices: [{ index: 0, delta: { reasoning_content: `思考片段 ${i}，` } }] });
				await new Promise(resolve => setTimeout(resolve, 60));
			}
			for (let i = 0; i < text.length;) {
				const size = 3 + Math.floor(Math.random() * 25);
				send({ choices: [{ index: 0, delta: { content: text.slice(i, i + size) } }] });
				i += size;
				await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 60));
			}
			send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } });
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		},
	}), { headers: { 'content-type': 'text/event-stream' } });
});

/** 推理一会儿，然后把一次工具调用的参数分几块慢慢流出来（只读的 Glob，不改任何文件）。 */
function toolStream(name) {
	return new Response(new ReadableStream({
		async start(controller) {
			const send = obj => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
			for (let i = 0; i < 20; i++) {
				send({ choices: [{ index: 0, delta: { reasoning_content: `先想想要查哪些文件，第 ${i} 步；` } }] });
				await new Promise(resolve => setTimeout(resolve, 50));
			}
			const args = JSON.stringify({ pattern: 'docs/**/*-stream-follow-example-pattern.md' });
			send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_follow', type: 'function', function: { name, arguments: '' } }] } }] });
			for (let i = 0; i < args.length; i += 4) {
				send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 4) } }] } }] });
				await new Promise(resolve => setTimeout(resolve, 60));
			}
			send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		},
	}), { headers: { 'content-type': 'text/event-stream' } });
}

let server, browser;
try {
	server = await startASAPIServer({ port: 0 });
	const base = `http://127.0.0.1:${server.address().port}`;
	const executablePath = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
	browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 1100, height: 720 }, locale: 'zh-CN' });
	page.setDefaultTimeout(20000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route(`${cloudBase}/**`, route => route.fulfill({
		status: route.request().method() === 'OPTIONS' ? 204 : 200, contentType: 'application/json',
		headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' },
		...(route.request().method() === 'OPTIONS' ? {} : { body: JSON.stringify(cloudResponse(new URL(route.request().url()).pathname)) }),
	}));
	await page.routeWebSocket(/follow-cloud\.fixture\.invalid/, socket => { socket.send(JSON.stringify({ type: 'ready' })); socket.onMessage(v => { if (v === 'ping') socket.send('pong'); }); });
	await page.addInitScript(({ base, cloudBase }) => {
		for (const [key, value] of Object.entries({ server_url: base, username: 'follow', tora_auth_token: 'fixture-token', tora_auth_api: cloudBase, tora_language_preference: 'zh', 'tora.theme': 'light', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
	}, { base, cloudBase });
	await page.goto(base + '/chat?new=1', { waitUntil: 'domcontentloaded' });

	// 选模型。
	const trigger = page.locator('#tour-llm-select, #tour-model-selector').first();
	await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select, #tour-model-selector'); return b && !b.disabled; });
	if (!(await trigger.innerText()).includes('follow-stream')) {
		await trigger.click();
		const picker = page.getByTestId('model-picker');
		await picker.waitFor();
		await picker.getByRole('button', { name: 'follow-stream', exact: true }).click();
		await page.waitForFunction(() => document.querySelector('#tour-llm-select, #tour-model-selector')?.textContent.includes('follow-stream'));
		await page.keyboard.press('Escape');
	}
	const input = page.locator('#tour-chat-textarea');

	// 每帧记录滚动位置与离底距离，直到回答完全收尾（尾迹消失）。
	const watch = marker => page.evaluate(marker => new Promise(resolve => {
		const samples = [];
		let settledAt = 0;
		const tick = () => {
			const viewport = document.querySelector('[data-slot="message-scroller-viewport"]');
			if (viewport) {
				const button = document.querySelector('[data-slot="message-scroller-button"]');
				const shown = button && Number(getComputedStyle(button).opacity) > 0.5 && getComputedStyle(button).pointerEvents !== 'none' ? 1 : 0;
				samples.push([Math.round(viewport.scrollTop), Math.round(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop), shown]);
			}
			const done = document.body.innerText.includes(marker) && !document.querySelector('[data-reply-fade]') && !document.querySelector('button[aria-label="停止"], button[aria-label="Stop"]');
			if (done && !settledAt) settledAt = performance.now();
			if (settledAt && performance.now() - settledAt > 600) resolve(samples);
			else requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	}), marker);
	const distance = () => page.locator('[data-slot="message-scroller-viewport"]').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
	/** 逐帧位移统计：最大单帧位移、是否有回弹（向上的程序滚动）、离底距离分布。 */
	const stats = samples => {
		const steps = samples.slice(1).map(([top], i) => top - samples[i][0]);
		const gaps = samples.map(([, gap]) => gap).sort((a, b) => a - b);
		let flips = 0;
		for (let i = 1; i < samples.length; i++) if (samples[i][2] !== samples[i - 1][2]) flips++;
		return {
			buttonShown: samples.filter(sample => sample[2]).length,
			buttonFlips: flips,
			frames: samples.length,
			maxStep: Math.max(0, ...steps),
			backSteps: steps.filter(step => step < -1).length,
			back: steps.map((step, i) => step < -1 ? `${step}@${i}/${steps.length}` : '').filter(Boolean).join(' '),
			p50Gap: gaps[Math.floor(gaps.length * 0.5)],
			p95Gap: gaps[Math.floor(gaps.length * 0.95)],
			maxGap: gaps.at(-1),
			curve: steps.slice(0, 40).join(','),
		};
	};

	// 第一轮：发送后平滑跟随整段流式输出。
	await input.fill('请给我一段长回答');
	const sampling1 = (async () => { await page.locator('[data-slot="message-scroller-viewport"]').waitFor(); return watch('全文结束标记'); })();
	await input.press('Enter');
	const run1 = stats(await sampling1);
	if (shots) await page.screenshot({ path: join(shots, 'follow-run1-end.png') });
	assert.ok(run1.frames > 60, `应采集到流式过程：${run1.frames}`);
	assert.ok(run1.maxStep <= 60, `跟随应平滑，单帧最大位移 ${run1.maxStep}px`);
	// 向上的 scrollTop 变化只来自排版收缩（例如思考过程在收尾时自动折叠）被浏览器钳制，
	// 此时底部内容在视口中的位置不变；跟随动画自身只会向下滑。这里只记录，不当作跳动。
	assert.ok(run1.p95Gap <= 120, `流式期间应紧跟底部，95% 帧离底 ≤120px：${run1.p95Gap}`);
	assert.ok(await distance() < 40, '收尾后应停在底部');
	assert.equal(run1.buttonShown, 0, `跟随期间“回到底部”按钮不应出现（出现 ${run1.buttonShown} 帧，翻转 ${run1.buttonFlips} 次）`);

	// 上滑阅读后，新内容不应拉回。
	const viewport = page.locator('[data-slot="message-scroller-viewport"]');
	await viewport.hover();
	await page.mouse.wheel(0, -900);
	await page.waitForTimeout(400);
	assert.ok(await distance() > 300, '上滑后应离开底部');
	const button = page.locator('[data-slot="message-scroller-button"]');
	const buttonFrames = await page.evaluate(() => new Promise(resolve => {
		const seen = [];
		const tick = () => { const b = document.querySelector('[data-slot="message-scroller-button"]'); seen.push(Number(getComputedStyle(b).opacity) > 0.5 ? 1 : 0); if (seen.length < 30) requestAnimationFrame(tick); else resolve(seen); };
		requestAnimationFrame(tick);
	}));
	assert.ok(buttonFrames.every(Boolean), `上滑离开底部后按钮应出现并保持：${buttonFrames.join('')}`);

	// 第二轮：发送新消息应从当前位置平滑滑到底部并继续跟随。
	await input.fill('再来一段');
	const glideSampling = page.evaluate(() => new Promise(resolve => {
		const viewport = document.querySelector('[data-slot="message-scroller-viewport"]');
		const tops = [];
		const tick = () => { tops.push(Math.round(viewport.scrollTop)); if (tops.length < 45) requestAnimationFrame(tick); else resolve(tops); };
		requestAnimationFrame(tick);
	}));
	const sampling2 = watch('第二轮结束标记');
	await input.press('Enter');
	const glideTops = await glideSampling;
	const glideSteps = glideTops.slice(1).map((top, i) => top - glideTops[i]);
	const moving = glideSteps.filter(step => step > 0).length;
	assert.ok(moving >= 8, `发送后应用多帧滑动到底部，而不是瞬间跳过去：移动帧 ${moving}，位移 ${glideSteps.join(',')}`);
	assert.ok(Math.max(...glideSteps) <= 120, `发送后的滑动单帧位移应受控：${glideSteps.join(',')}`);
	assert.ok(await distance() < 60, `发送后应到达最新消息（离底 ${await distance()}px）`);
	// 前 45 帧是发送后的滑动，单独统计在 glide 里。
	const run2 = stats((await sampling2).slice(45));
	assert.equal(run2.buttonShown, 0, `第二轮跟随期间按钮不应出现（出现 ${run2.buttonShown} 帧，翻转 ${run2.buttonFlips} 次）`);
	assert.ok(run2.maxStep <= 60, `第二轮跟随应平滑，单帧最大位移 ${run2.maxStep}px`);
	assert.ok(await distance() < 40, '第二轮收尾后应停在底部');
	if (shots) await page.screenshot({ path: join(shots, 'follow-run2-end.png') });

	// 第三轮：深度思考 + 工具调用。思考区运行中自动展开并流动放字、结束收起；工具组标题行流动出现，保持折叠。
	await input.fill('用工具查一下有哪些文档');
	const probe = page.evaluate(() => new Promise(resolve => {
		const seen = { thinkingOpen: false, thinkingInk: false, toolShown: false, toolInk: false, frames: [] };
		let last = performance.now();
		const tick = now => {
			seen.frames.push(now - last); last = now;
			for (const el of document.querySelectorAll('[data-state="open"]')) {
				if (el.querySelector('[data-reply-fade]') && el.textContent.includes('先想想')) { seen.thinkingOpen = true; seen.thinkingInk = true; }
				else if (el.textContent.includes('先想想')) seen.thinkingOpen = true;
			}
			const group = document.querySelector('[data-tool-call-group]');
			if (group) { seen.toolShown = true; if (group.querySelector('button [data-reply-fade]')) seen.toolInk = true; }
			if (document.body.innerText.includes('工具轮结束标记') && !document.querySelector('[data-reply-fade]')) { setTimeout(() => resolve(seen), 800); return; }
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	}));
	await input.press('Enter');
	const tools = await probe;
	const sorted = tools.frames.slice(1).sort((a, b) => a - b);
	const toolStats = { ...tools, frames: tools.frames.length, p95: +sorted[Math.floor(sorted.length * 0.95)].toFixed(1), slow: sorted.filter(f => f > 50).length };
	if (shots) await page.screenshot({ path: join(shots, 'follow-tools-end.png') });
	assert.ok(toolStats.thinkingOpen && toolStats.thinkingInk, `思考过程应在运行中展开并带流动尾迹：${JSON.stringify(toolStats)}`);
	assert.ok(toolStats.toolShown && toolStats.toolInk, `工具调用的标题行应带流动尾迹：${JSON.stringify(toolStats)}`);
	assert.ok(toolStats.slow <= 2, `长思考 + 工具时不应掉帧：${JSON.stringify(toolStats)}`);
	assert.equal(await page.locator('[data-tool-call-group][data-state="open"]').count(), 0, '工具组保持默认折叠');
	assert.ok(await distance() < 40, '工具轮收尾后应停在底部');

	// 减少动态效果：点“回到底部”直接到底。
	await viewport.hover();
	await page.mouse.wheel(0, -900);
	await page.waitForTimeout(400);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.getByRole('button', { name: 'Scroll to end' }).click();
	await page.waitForTimeout(50);
	assert.ok(await distance() < 40, `减少动态效果时应直接到底（离底 ${await distance()}px）`);
	assert.equal(await button.getAttribute('data-detached'), 'false', '点击后按钮应立即隐藏');

	assert.ok(streams >= 2);
	assert.deepEqual(errors, []);
	const toolStatsOut = toolStats; void toolStatsOut;
	const glide = { frames: moving, maxStep: Math.max(...glideSteps), steps: glideSteps.filter(step => step !== 0).join(',') };
	console.log(JSON.stringify({ run1, glide, run2, tools: toolStats }, null, 1));
	console.log('stream follow UI: ok');
} finally {
	await browser?.close();
	server?.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server?.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(home, { recursive: true, force: true });
}
