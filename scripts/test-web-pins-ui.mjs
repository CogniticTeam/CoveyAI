// 网页版 Covey Chat：侧栏置顶（置顶、刷新后保留、取消置顶），并确认文件夹功能已移除：
// 以前放进文件夹的对话照常出现在列表里，侧栏和菜单里没有任何文件夹入口。
// 需要已构建的 website/dist/tochat（不在仓库里，缺失时跳过）。账号接口全部在本地模拟。
// 可选 WEB_PINS_SHOTS=目录 输出截图。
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
const shots = process.env.WEB_PINS_SHOTS;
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
const OWNER = 'web-test@example.com';

const seed = [
	{ id: 'conv-a', title: '旅行计划', updated: 3000 },
	{ id: 'conv-b', title: '周报草稿', updated: 2000, folderId: 'wfld_0123456789abcdef' },
	{ id: 'conv-c', title: '读书笔记', updated: 1000 },
];

async function run({ locale, scheme }) {
	const zh = locale.startsWith('zh');
	const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale, colorScheme: scheme });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(([lang]) => {
		if (sessionStorage.getItem('seeded')) return;
		sessionStorage.setItem('seeded', '1');
		localStorage.clear();
		localStorage.setItem('tora_language_preference', lang.startsWith('zh') ? 'zh' : 'en');
		localStorage.setItem('tora_web_auth_token', 'web-test-token');
		localStorage.setItem('tora_web_auth_email', 'web-test@example.com');
		localStorage.setItem('tora_web_auth_username', 'web-test');
		// 旧版本留下的文件夹数据：不应再显示，也不影响列表。
		localStorage.setItem('covey:web-folders:v1:web-test@example.com', JSON.stringify([{ id: 'wfld_0123456789abcdef', name: '工作', created: 1 }]));
		localStorage.setItem('covey:web-folder-filter:v1:web-test@example.com', 'wfld_0123456789abcdef');
	}, [locale]);
	await page.route('**/tochat/api/**', async route => {
		const path = new URL(route.request().url()).pathname.replace('/tochat/api/', '');
		const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
		if (path === 'auth/me') return json({ id: 'web-test', username: 'web-test', email: OWNER });
		if (path === 'quota') return json({ enabled: true, canUseAgent: true, chatRemaining: 150, windows: [], models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', enabled: true, allowed: true, workAllowed: true, modes: ['chat', 'work'], input_modalities: ['text'] }] });
		if (path === 'models') return json({ models: [] });
		return json({}, 404);
	});
	await page.goto(`${base}/tochat/`, { waitUntil: 'domcontentloaded' });
	await page.locator('textarea').first().waitFor({ state: 'visible', timeout: 20000 });
	await page.evaluate(async ([items, owner]) => {
		const db = await new Promise((done, fail) => { const req = indexedDB.open('tora-tochat-web', 1); req.onupgradeneeded = () => req.result.createObjectStore('conversations', { keyPath: 'id' }).createIndex('owner', 'owner'); req.onsuccess = () => done(req.result); req.onerror = () => fail(req.error); });
		await new Promise((done, fail) => { const tx = db.transaction('conversations', 'readwrite'); for (const item of items) tx.objectStore('conversations').put({ ...item, owner, mode: 'chat', messages: [], wire: [] }); tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
		db.close();
	}, [seed, OWNER]);
	await page.reload({ waitUntil: 'domcontentloaded' });
	const rows = page.locator('[data-web-conversation]');
	const order = async () => rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-web-conversation')));
	await rows.first().waitFor({ state: 'visible', timeout: 20000 });
	assert.deepEqual(await order(), ['conv-a', 'conv-b', 'conv-c']);
	const menuOf = async id => { const row = page.locator(`[data-web-conversation="${id}"]`); await row.hover(); await row.locator('[data-sidebar="menu-action"]').click(); };

	// 置顶：排到最前，有置顶标记，不改动最后活动时间。
	await menuOf('conv-c');
	await page.getByRole('menuitem', { name: zh ? '置顶' : 'Pin', exact: true }).click();
	await page.waitForFunction(() => document.querySelector('[data-web-conversation]')?.getAttribute('data-web-conversation') === 'conv-c');
	assert.deepEqual(await order(), ['conv-c', 'conv-a', 'conv-b']);
	assert.equal(await page.locator('[data-web-conversation="conv-c"] [data-testid="session-pin-mark"]').count(), 1);

	// 文件夹已移除：没有新建按钮、筛选条、拖放，菜单里也没有“移到文件夹”。
	assert.equal(await page.getByTestId('new-folder').count(), 0);
	assert.equal(await page.getByTestId('folder-filter').count(), 0);
	assert.equal(await page.locator('[data-folder-chip], [data-web-conversation][data-folder], [data-web-conversation][draggable="true"]').count(), 0);
	await menuOf('conv-b');
	const items = await page.getByRole('menuitem').allTextContents();
	assert.deepEqual(items, zh ? ['置顶', '重命名', '删除'] : ['Pin', 'Rename', 'Delete']);
	await page.waitForTimeout(400);
	if (shots) await page.screenshot({ path: join(shots, `web-pins-${locale}-${scheme}.png`) });
	await page.keyboard.press('Escape');

	// 刷新后置顶还在。
	await page.reload({ waitUntil: 'domcontentloaded' });
	await rows.first().waitFor({ state: 'visible', timeout: 20000 });
	assert.deepEqual(await order(), ['conv-c', 'conv-a', 'conv-b']);

	// 置顶不算活动。
	const updated = await page.evaluate(async () => {
		const db = await new Promise(done => { const req = indexedDB.open('tora-tochat-web', 1); req.onsuccess = () => done(req.result); });
		const all = await new Promise(done => { const req = db.transaction('conversations').objectStore('conversations').getAll(); req.onsuccess = () => done(req.result); });
		db.close();
		return Object.fromEntries(all.map(item => [item.id, item.updated]));
	});
	assert.deepEqual(updated, { 'conv-a': 3000, 'conv-b': 2000, 'conv-c': 1000 });

	// 取消置顶。
	await menuOf('conv-c');
	await page.getByRole('menuitem', { name: zh ? '取消置顶' : 'Unpin', exact: true }).click();
	await page.waitForFunction(() => document.querySelector('[data-web-conversation]')?.getAttribute('data-web-conversation') === 'conv-a');
	assert.deepEqual(errors, []);
	await page.close();
}

try {
	for (const locale of ['zh-CN', 'en-US']) for (const scheme of ['light', 'dark']) await run({ locale, scheme });
	console.log('web pins UI (folders removed): ok');
} finally {
	await browser.close();
	server.close();
}
