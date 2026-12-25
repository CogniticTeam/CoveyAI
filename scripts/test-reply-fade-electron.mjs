// The real desktop app writes replies from a stand-in model: the text fades in and settles, the view follows,
// Stop keeps what has arrived, a chat goes on while another one is open, light and dark, and reduced motion.
// Isolated data folder, invisible window, no real model and no account request leaves the app.
// Usage: node scripts/test-reply-fade-electron.mjs   (needs packages/desktop/frontend/dist)
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const home = mkdtempSync(join(tmpdir(), 'covey-fade-')), shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const hook = join(home, 'hook.cjs');
writeFileSync(hook, `const { app, net } = require('electron');
app.on('browser-window-created', (_event, window) => { window.setOpacity(0); window.setFocusable(false); window.show = window.showInactive; });
app.dock?.hide?.();
const model = { id: 'fade', provider: 'custom', label: 'Fade fixture', model: 'fade-model', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true };
globalThis.__cloud = path => path === '/auth/me' ? { id: 7, username: 'fade', email: 'fade@fixture.invalid' } : path === '/models' ? { models: [model] } : path === '/account/messages' ? { messages: [], unread: 0 }
  : path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 } : path === '/billing/subscription' ? { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false } : path === '/polls/config' ? { enabled: false, entryVisible: false } : null;
const section = (name, i) => '### ' + name + ' 第 ' + i + ' 节\\n\\n回答一小段一小段到达，**重点**会加粗，This line mixes English words.\\n\\n- 第一项\\n- 第二项稍微长一点，让列表换行\\n\\n\`\`\`ts\\nconst answer = ' + i + ';\\n\`\`\`\\n\\n| 场景 | 期望 |\\n| --- | --- |\\n| 贴底 | 跟随 |\\n\\n';
globalThis.__stopped = 0;
function reply(init) {
  const user = [...JSON.parse(String(init.body)).messages].reverse().find(m => m.role === 'user'), said = JSON.stringify(user.content), name = (said.match(/[甲乙丙](?=：)/g) || ['甲']).at(-1);
  const text = Array.from({ length: 5 }, (_, i) => section(name, i + 1)).join('') + name + '结束标记。', encoder = new TextEncoder();
  return new Response(new ReadableStream({ async start(controller) {
    let open = true; init.signal?.addEventListener('abort', () => { if (open) { open = false; if (name === '丙') globalThis.__stopped++; try { controller.error(new DOMException('aborted', 'AbortError')); } catch {} } });
    const send = value => open && controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\\n\\n'));
    for (let i = 0; i < text.length && open; i += 9) { send({ choices: [{ index: 0, delta: { content: text.slice(i, i + 9) } }] }); await new Promise(r => setTimeout(r, 45)); }
    if (!open) return; send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }); controller.enqueue(encoder.encode('data: [DONE]\\n\\n')); open = false; controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}
const answer = (url, init) => { const u = new URL(String(url?.url || url)); if (u.hostname === 'model.fixture.invalid') return Promise.resolve(reply(init)); if (/(^|\\.)cogniticteam\\.com$/.test(u.hostname)) return Promise.resolve(Response.json(globalThis.__cloud(u.pathname) || { detail: 'not in this test' }, { status: globalThis.__cloud(u.pathname) ? 200 : 404 })); return null; };
const own = net.fetch.bind(net), plain = globalThis.fetch;
net.fetch = (url, init) => answer(url, init) || (/^https?:..127\\.0\\.0\\.1/.test(String(url)) ? own(url, init) : Promise.reject(Error('no outside request in this test')));
globalThis.fetch = (url, init) => answer(url, init) || plain(url, init);`);
const env = { ...process.env, TORA_HOME: join(home, 'tora') };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath: require('electron'), env, timeout: 60000,
	args: ['-r', hook, fileURLToPath(new URL('../packages/desktop', import.meta.url)), `--user-data-dir=${join(home, 'user-data')}`, '--use-mock-keychain'] });
const errors = [], consoleErrors = [];
try {
	let page;
	for (let i = 0; i < 160 && !page; i += 1) { page = app.windows().find(item => /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url())); if (!page) await new Promise(r => setTimeout(r, 250)); }
	assert.ok(page, 'the app window opened');
	page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message)); page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200)); });
	await app.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), async route => {
		const body = await app.evaluate((_e, path) => globalThis.__cloud(path), new URL(route.request().url()).pathname);
		await route.fulfill({ status: body || route.request().method() === 'OPTIONS' ? 200 : 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-headers': route.request().headers()['access-control-request-headers'] || 'authorization,content-type' }, body: JSON.stringify(body || { detail: 'not in this test' }) });
	});
	await app.context().routeWebSocket(/cogniticteam\.com/, socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.waitForLoadState('load');
	const base = new URL(page.url()).origin;
	await page.evaluate(async base => {
		const bridge = Object.values(window).find(value => value && typeof value === 'object' && typeof value.setToken === 'function');
		await bridge.setToken('fixture-token'); await bridge.setUsername('fade');
		for (const [key, value] of Object.entries({ server_url: base, username: 'fade', tora_language_preference: 'zh', 'tora.theme': 'light', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done',
			'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
	}, base);
	await page.goto(base + '/chat?new=1');
	const input = page.locator('#tour-chat-textarea'), view = page.locator('[data-slot="message-scroller-viewport"]');
	const gap = () => view.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
	const trigger = page.locator('#tour-llm-select, #tour-model-selector').first();
	await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select, #tour-model-selector'); return b && !b.disabled; });
	if (!(await trigger.innerText()).includes('fade-model')) {
		await trigger.click(); const picker = page.getByTestId('model-picker'); await picker.waitFor();
		await picker.getByRole('button', { name: 'fade-model', exact: true }).click(); await page.keyboard.press('Escape');
	}
	const settled = marker => page.waitForFunction(marker => document.body.innerText.includes(marker) && !document.querySelector('[data-reply-fade]') && !document.querySelector('button[aria-label="停止"]'), marker, { timeout: 40000 });
	const record = marker => page.evaluate(marker => new Promise(resolve => {
		const gaps = [], frames = [], seen = new Set(); let last = performance.now(), faded = 0;
		const tick = now => {
			frames.push(now - last); last = now;
			const el = document.querySelector('[data-slot="message-scroller-viewport"]'); if (el) gaps.push(el.scrollHeight - el.clientHeight - el.scrollTop);
			const pieces = document.querySelectorAll('[data-reply-fade]'); if (pieces.length) faded++;
			for (const piece of pieces) for (const n of [piece, ...piece.querySelectorAll('*')]) { const o = Number(getComputedStyle(n).opacity); if (o > 0.05 && o < 0.95) seen.add(Math.round(o * 10)); if (getComputedStyle(n).filter !== 'none') seen.add('blur'); }
			if (document.body.innerText.includes(marker) && !pieces.length) return resolve({ faded, opacities: [...seen], gap95: gaps.sort((a, b) => a - b)[Math.floor(gaps.length * 0.95)], slow: frames.filter(f => f > 100).length, frames: frames.length });
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	}), marker);

	await input.fill('甲：请写一段长回答'); let run = record('甲结束标记'); await input.press('Enter');
	await page.waitForFunction(() => document.body.innerText.includes('甲 第 3 节')); if (shots) await page.screenshot({ path: join(shots, 'light-writing.png') });
	const first = await run; await settled('甲结束标记');
	assert.ok(first.faded > 60 && first.opacities.length >= 3, 'the text really fades: ' + JSON.stringify(first));
	assert.ok(!first.opacities.includes('blur'), 'no blur'); assert.ok(first.gap95 <= 140, 'the view follows: ' + first.gap95); assert.ok(await gap() < 40, 'it ends at the latest text');
	const text = await view.innerText(); // the chat's title comes from the same stand-in model
	for (let i = 1; i <= 5; i += 1) assert.equal(text.split(`甲 第 ${i} 节`).length - 1, 1, `section ${i} once`);
	if (shots) await page.screenshot({ path: join(shots, 'light-done.png') });
	const chatA = page.url();
	const say = async words => { // the composer is set up again after a page load
		await page.waitForTimeout(1200); await input.fill(words); await page.waitForFunction(() => !document.querySelector('#tour-chat-textarea').disabled); await input.press('Enter');
		await page.waitForFunction(() => document.querySelector('#tour-chat-textarea').value === '');
	};

	await page.evaluate(() => localStorage.setItem('tora.theme', 'dark')); await page.reload(); await page.getByText('甲结束标记').waitFor();
	assert.equal(await page.locator('[data-reply-fade]').count(), 0, 'an old answer is not faded in again');
	await say('乙：再写一段');
	await page.waitForFunction(() => document.body.innerText.includes('乙 第 2 节')); if (shots) await page.screenshot({ path: join(shots, 'dark-writing.png') });
	await view.hover(); await page.mouse.wheel(0, -900); await page.waitForTimeout(500); assert.ok(await gap() > 250, 'reading above is left alone');
	await page.goto(base + '/chat?new=1'); await page.waitForTimeout(700); await page.goto(chatA);
	await settled('乙结束标记'); assert.equal((await view.innerText()).split('乙 第 4 节').length - 1, 1, 'the chat went on while another was open');

	await say('丙：写到一半我会停');
	await page.waitForFunction(() => document.body.innerText.includes('丙 第 2 节')); await page.getByRole('button', { name: '停止' }).first().click();
	await page.waitForFunction(() => !document.querySelector('[data-reply-fade]') && !document.querySelector('button[aria-label="停止"]'));
	const stopped = await view.innerText(); assert.ok(stopped.includes('丙 第 2 节') && !stopped.includes('丙结束标记'), 'Stop keeps what has arrived');
	assert.equal(await app.evaluate(() => globalThis.__stopped), 1, 'and ends the request');
	if (shots) await page.screenshot({ path: join(shots, 'dark-stopped.png') });

	await page.emulateMedia({ reducedMotion: 'reduce' }); await page.goto(base + '/chat?new=1'); await say('甲：减少动态效果');
	await page.waitForFunction(() => document.querySelector('[data-slot="message-scroller-viewport"]')?.innerText.includes('甲 第 2 节')); assert.equal(await page.locator('[data-reply-fade]').count(), 0, 'no fade with reduced motion'); await settled('甲结束标记');
	assert.deepEqual(errors, []);
	console.log('reply fade in the real app: ok', JSON.stringify(first));
} catch (error) {
	if (shots) for (const window of app.windows()) await window.screenshot({ path: join(shots, 'failed.png'), timeout: 8000 }).catch(() => {});
	console.log('page errors', errors.slice(0, 5), consoleErrors.slice(0, 6)); throw error;
} finally {
	await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
