// 网页版 Covey Chat：访客聊天失败时显示真实原因。
// 需要已构建的 website/dist/tochat（不在仓库里，缺失时跳过）。接口全部在本地模拟。
// 可选 WEB_GUEST_SHOTS=目录 输出截图。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(process.env.TOCHAT_DIST || join(root, 'website/dist/tochat'));
if (!existsSync(join(dist, 'index.html'))) { console.log(`跳过：没有 ${dist}/index.html（先构建网页版）`); process.exit(0); }
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const shots = process.env.WEB_GUEST_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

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

// 访客聊天服务不可用时（服务器返回 503 和原因），回复下方的红色提示要写出这个原因，
// 而不是“回复因未知错误失败”，原因也不重复出现在回复正文里。
async function run({ locale, scheme }) {
	const zh = locale.startsWith('zh');
	const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale, colorScheme: scheme });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(([lang]) => { localStorage.clear(); localStorage.setItem('tora_language_preference', lang.startsWith('zh') ? 'zh' : 'en'); }, [locale]);
	await page.route('**/tochat/api/**', async route => {
		const path = new URL(route.request().url()).pathname.replace('/tochat/api/', '');
		if (path === 'guest/chat') return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: '访客聊天暂时不可用，请稍后重试。' }) });
		return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
	});
	await page.goto(`${base}/tochat/`, { waitUntil: 'domcontentloaded' });
	const input = page.locator('textarea').first();
	await input.waitFor({ state: 'visible', timeout: 20000 });
	await input.fill(zh ? '你好' : 'Hello');
	await input.press('Enter');
	const reason = zh ? '访客聊天暂时不可用，请稍后重试。' : 'Guest chat is temporarily unavailable. Please try again later.';
	const alert = page.getByRole('alert').filter({ hasText: zh ? '回复失败' : /failed/i }).last();
	await alert.waitFor({ state: 'visible', timeout: 20000 });
	const text = await alert.textContent();
	assert.ok(!/未知错误|unknown error/i.test(text), `提示仍是未知错误：${text}`);
	console.log(`${locale} ${scheme}: ${text}`);
	assert.ok(text.includes(reason), text);
	if (shots) await page.screenshot({ path: join(shots, `web-guest-error-${locale}-${scheme}.png`) });
	assert.deepEqual(errors, []);
	await page.close();
}

try {
	for (const locale of ['zh-CN', 'en-US']) for (const scheme of ['light', 'dark']) await run({ locale, scheme });
	console.log('web guest chat error UI: ok');
} finally {
	await browser.close();
	server.close();
}
