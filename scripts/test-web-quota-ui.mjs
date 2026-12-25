// 网页版 Covey Chat：DeepSeek 与 Claude 共用额度。有额度时可以发送；用完后普通聊天也停止，
// 输入框说明何时恢复；一次回复结束后会重新读取额度。旧服务端（没有 sharedPool）聊天不受影响。
// 需要已构建的网页版（TOCHAT_DIST，默认 website/dist/tochat，缺失时跳过）。接口全部在本地模拟。
// 可选 TORA_SCREENSHOT_DIR=目录 输出截图。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const dist = resolve(process.env.TOCHAT_DIST || join(fileURLToPath(new URL('..', import.meta.url)), 'website/dist/tochat'));
if (!existsSync(join(dist, 'index.html'))) { console.log(`跳过：没有 ${dist}/index.html（先构建网页版）`); process.exit(0); }
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((request, response) => {
	const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
	let file = path.startsWith('/tochat/') ? join(dist, path.slice('/tochat/'.length)) : '';
	if (!file || !file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = path.startsWith('/tochat') && !extname(path) ? join(dist, 'index.html') : '';
	if (!file) { response.writeHead(404).end(); return; }
	response.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
const NOTICE = { 'zh-CN': /额度已用完，将从 .+ 起逐步恢复/, 'zh-TW': /額度已用完，將從 .+ 起逐步恢復/, 'en-US': /Allowance used up\. It starts to come back on/ };

async function run(locale, scheme, shared) {
	const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale, colorScheme: scheme, deviceScaleFactor: 2 });
	const errors = []; let left = shared ? 5 : 0, sent = 0;
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(lang => {
		for (const [key, value] of Object.entries({ tora_language_preference: lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-TW' : 'en', tora_web_auth_token: 'web-test-token', tora_web_auth_email: 'web-test@example.com', tora_web_auth_username: 'web-test' })) localStorage.setItem(key, value);
	}, locale);
	await page.route('**/tochat/api/**', async route => {
		const path = new URL(route.request().url()).pathname.replace('/tochat/api/', '');
		const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
		if (path === 'auth/me') return json({ id: 'web-test', username: 'web-test', email: 'web-test@example.com' });
		if (path === 'quota') return json({ enabled: true, ...(shared ? { sharedPool: true } : {}), canUseAgent: left > 0, remainingPercent: left, windows: shared ? [{ key: 'fiveHour', remainingPercent: left, resetAt: '2099-01-02T03:04:00Z' }, { key: 'week', remainingPercent: 60, resetAt: '2099-01-05T03:04:00Z' }] : [], models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', enabled: true, allowed: true, workAllowed: shared, modes: ['chat', 'work'], input_modalities: ['text'] }] });
		if (path === 'models') return json({ models: [] });
		if (path === 'completions') { sent++; left = 0; return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"好的"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' }); }
		return json({}, 404);
	});
	await page.goto(`${base}/tochat/`, { waitUntil: 'domcontentloaded' });
	const box = page.locator('textarea').first();
	await box.waitFor({ state: 'visible', timeout: 20000 });
	await page.waitForFunction(() => !document.querySelector('textarea').disabled);
	assert.equal(await page.getByText(NOTICE[locale]).count(), 0);
	await box.fill('hello'); await box.press('Enter');
	await page.getByText('好的').first().waitFor();
	if (shared) {
		await page.getByText(NOTICE[locale]).waitFor();
		assert.equal(await box.isDisabled(), true);
		await page.waitForTimeout(300);
		if (process.env.TORA_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.TORA_SCREENSHOT_DIR, `web-quota-usedup-${locale}-${scheme}.png`) });
	} else { await page.waitForTimeout(400); assert.equal(await box.isDisabled(), false); }
	assert.equal(sent, 1); assert.deepEqual(errors, []);
	await page.close();
}
try {
	for (const [locale, scheme] of [['zh-CN', 'light'], ['zh-CN', 'dark'], ['zh-TW', 'light'], ['en-US', 'light']]) await run(locale, scheme, true);
	await run('zh-CN', 'light', false);
	console.log('web shared allowance UI: ok');
} finally { await browser.close(); server.close(); }
