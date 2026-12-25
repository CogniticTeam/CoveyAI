// 网页版 Covey Chat：设置里的“开源许可”，以及去掉 GPL 语法文件后的代码显示。接口全部在本地模拟。
// 需要已构建的网页版（TOCHAT_DIST，默认 website/dist/tochat，缺失时跳过）。可选 TORA_SCREENSHOT_DIR=目录 输出截图。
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
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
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
const REPLY = 'nginx:\n\n```nginx\nserver { listen 80; }\n```\n\nts:\n\n```ts\nconst answer: number = 42;\n```\n';

async function run(locale, scheme, title, settings) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale, colorScheme: scheme, deviceScaleFactor: 2 });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.on('console', message => { if (/Failed to highlight/.test(message.text())) errors.push(message.text()); });
	await page.addInitScript(lang => {
		for (const [key, value] of Object.entries({ tora_language_preference: lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-TW' : 'en', tora_web_auth_token: 'web-test-token', tora_web_auth_email: 'web-test@example.com', tora_web_auth_username: 'web-test' })) localStorage.setItem(key, value);
	}, locale);
	await page.route('**/tochat/api/**', async route => {
		const path = new URL(route.request().url()).pathname.replace('/tochat/api/', '');
		const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
		if (path === 'auth/me') return json({ id: 'web-test', username: 'web-test', email: 'web-test@example.com' });
		if (path === 'quota') return json({ enabled: true, canUseAgent: true, remainingPercent: 90, windows: [], models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', enabled: true, allowed: true, workAllowed: false, modes: ['chat'], input_modalities: ['text'] }] });
		if (path === 'models') return json({ models: [] });
		if (path === 'completions') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ delta: { content: REPLY }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n` });
		return json({}, 404);
	});
	await page.goto(`${base}/tochat/`, { waitUntil: 'domcontentloaded' });
	const box = page.locator('textarea').first();
	await box.waitFor({ state: 'visible', timeout: 20000 });
	await page.waitForFunction(() => !document.querySelector('textarea').disabled);

	// 去掉 GPL 语法后，Nginx 代码仍完整显示，只是没有颜色；其他语言照常高亮。
	await box.fill('code'); await box.press('Enter');
	const code = text => page.locator('pre', { hasText: text });
	const colours = text => code(text).evaluate(element => new Set([...element.querySelectorAll('span')].map(span => getComputedStyle(span).color)).size);
	await page.waitForFunction(() => {
		const block = [...document.querySelectorAll('pre')].find(element => element.textContent.includes('const answer'));
		return block && new Set([...block.querySelectorAll('span')].map(span => getComputedStyle(span).color)).size > 2;
	});
	await page.waitForTimeout(500);
	assert.equal(await colours('listen 80'), 1, 'Nginx 显示为纯文本');
	assert.match(await code('listen 80').innerText(), /server \{ listen 80; \}/);
	if (process.env.TORA_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.TORA_SCREENSHOT_DIR, `web-code-${locale}-${scheme}.png`) });

	await page.getByText('web-test', { exact: false }).last().click();
	await page.getByText(settings, { exact: true }).last().click();
	await page.getByTestId('open-licenses').click();
	const dialog = page.getByTestId('licenses-dialog');
	const rows = dialog.locator('button[aria-expanded]');
	await rows.first().waitFor();
	const { components } = JSON.parse(readFileSync(join(dist, 'licenses/third-party.json'), 'utf8'));
	assert.equal(await rows.count(), components.length);
	assert.match(await dialog.innerText(), new RegExp(title));
	for (const name of ['AgentScope web UI', 'pdfjs-dist', 'tesseract.js', '@tesseract.js-data/chi_sim', 'Leptonica']) assert.ok(components.some(item => item.name === name), name);
	if (process.env.TORA_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.TORA_SCREENSHOT_DIR, `web-licenses-${locale}-${scheme}.png`) });
	await page.keyboard.press('Escape');
	await dialog.waitFor({ state: 'hidden' });
	assert.equal(await page.locator('[data-settings-panel]').isVisible(), true);
	assert.deepEqual(errors, []);
	await page.close();
}
try {
	await run('zh-CN', 'light', '开源许可', '设置');
	await run('zh-TW', 'dark', '開源授權', '設定');
	await run('en-US', 'light', 'Open-source licenses', 'Settings');
	console.log('web licenses UI: ok');
} finally { await browser.close(); server.close(); }
