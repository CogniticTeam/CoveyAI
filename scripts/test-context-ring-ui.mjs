// 输入框下方“上下文窗口”圆环的悬停展开：悬停约 180ms 后展开、划过不展开、移出后稍等再收起、
// 移进面板不收起、点击固定/再点收起、键盘聚焦展开 + Esc 收起、触屏只认点击、减少动态效果时无动画，
// 面板不被输入框或窗口边缘裁切，没有蓝色外框，深浅色截图。不调用模型，不打开 Electron 窗口。
// 需要在沙箱外运行（本地端口）：node scripts/test-context-ring-ui.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const frontend = resolve(import.meta.dirname, '../packages/desktop/frontend');
const { build } = await import(join(frontend, 'node_modules/vite/dist/node/index.js'));
const { chromium } = require('playwright-core');
const shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const out = mkdtempSync(join(tmpdir(), 'covey-context-ring-'));
await build({
	configFile: join(frontend, 'vite.config.ts'),
	root: frontend,
	logLevel: 'silent',
	build: { outDir: out, emptyOutDir: true, rollupOptions: { input: join(frontend, 'test-harness/context-ring.html') } },
});

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
	const path = join(out, decodeURIComponent(new URL(req.url, 'http://x').pathname));
	if (!path.startsWith(out) || !existsSync(path)) { res.writeHead(404).end(); return; }
	res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }).end(readFileSync(path));
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}/test-harness/context-ring.html`;

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });

async function open({ theme = 'light', lang = 'zh', reduced = false, viewport = { width: 1000, height: 640 }, touch = false } = {}) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: shots ? 2 : 1, reducedMotion: reduced ? 'reduce' : 'no-preference', hasTouch: touch, isMobile: touch });
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(value => localStorage.setItem('tora_language_preference', value), lang);
	await page.goto(`${base}?theme=${theme}`);
	await page.waitForFunction(() => window.__ready);
	return { page, errors, context };
}

const ring = page => page.getByTestId('context-ring');
const panel = page => page.getByTestId('context-ring-panel');
const isOpen = page => panel(page).count().then(count => count > 0);
const center = async locator => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const away = page => page.mouse.move(5, 5);

const results = [];
async function check(name, fn) {
	try { await fn(); results.push(['✓', name]); }
	catch (error) { results.push(['✗', name, error.message]); }
}

try {
	await check('悬停约 180ms 后展开，内容和比例正确', async () => {
		const { page, errors, context } = await open();
		const at = await center(ring(page));
		await page.mouse.move(at.x, at.y);
		await page.waitForTimeout(90);
		assert.equal(await isOpen(page), false, '90ms 时不应已展开');
		await page.waitForTimeout(200);
		assert.equal(await isOpen(page), true, '悬停后应展开');
		const text = await panel(page).innerText();
		assert.equal(text.trim(), '上下文窗口：\n38% 已用（剩余 62%）\n已用 48k tokens，共 128k');
		// 参考样式：气泡在圆环正上方水平居中，文字居中，没有进度条。
		const bubble = await panel(page).boundingBox();
		const ringBox = await ring(page).boundingBox();
		assert.ok(Math.abs(bubble.x + bubble.width / 2 - (ringBox.x + ringBox.width / 2)) < 2, '气泡应和圆环水平居中');
		assert.ok(bubble.y + bubble.height <= ringBox.y, '气泡应在圆环上方');
		assert.equal(await panel(page).evaluate(el => getComputedStyle(el).textAlign), 'center');
		assert.equal(await panel(page).locator('[class*="rounded-full"]').count(), 0, '不应有进度条');
		assert.deepEqual(errors, []);
		await context.close();
	});

	await check('快速划过不展开', async () => {
		const { page, context } = await open();
		const at = await center(ring(page));
		await page.mouse.move(at.x, at.y);
		await page.waitForTimeout(60);
		await away(page);
		await page.waitForTimeout(350);
		assert.equal(await isOpen(page), false);
		await context.close();
	});

	await check('移出后稍等再收起；移进面板不收起', async () => {
		const { page, context } = await open();
		const at = await center(ring(page));
		await page.mouse.move(at.x, at.y);
		await page.waitForTimeout(260);
		assert.equal(await isOpen(page), true);
		// 从圆环移到面板里（经过 8px 间隙），停留远超收起延迟。
		const inside = await center(panel(page));
		await page.mouse.move(at.x, at.y - 14, { steps: 3 });
		await page.mouse.move(inside.x, inside.y, { steps: 5 });
		await page.waitForTimeout(600);
		assert.equal(await isOpen(page), true, '鼠标在面板里时不应收起');
		// 离开面板：短时间内仍在，稍后收起。
		await away(page);
		await page.waitForTimeout(80);
		assert.equal(await isOpen(page), true, '刚移出时应短暂保留');
		await page.waitForTimeout(450);
		assert.equal(await isOpen(page), false, '移出后应收起');
		await context.close();
	});

	await check('点击固定展开，移出不收起，再点收起；点外面也收起', async () => {
		const { page, context } = await open();
		await ring(page).click();
		assert.equal(await isOpen(page), true);
		await away(page);
		await page.waitForTimeout(500);
		assert.equal(await isOpen(page), true, '固定后移出不应收起');
		await ring(page).click();
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), false, '再点应收起');
		// 悬停展开后点击 = 固定。
		const at = await center(ring(page));
		await page.mouse.move(at.x, at.y);
		await page.waitForTimeout(260);
		await page.mouse.down(); await page.mouse.up();
		await away(page);
		await page.waitForTimeout(500);
		assert.equal(await isOpen(page), true, '悬停展开后点击应固定');
		await page.mouse.click(500, 100);
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), false, '点外面应收起');
		await context.close();
	});

	await check('键盘聚焦展开、Esc 收起、Tab 离开收起，无蓝色外框', async () => {
		const { page, context } = await open();
		await page.getByTestId('before').focus();
		await page.keyboard.press('Tab');
		assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), 'context-ring');
		await page.waitForTimeout(50);
		assert.equal(await isOpen(page), true, '键盘聚焦应展开');
		// 焦点提示沿用全应用的中性灰描边，不能是蓝色。
		const colors = await ring(page).evaluate(el => {
			const s = getComputedStyle(el);
			const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
			const ctx = canvas.getContext('2d', { willReadFrequently: true });
			const rgba = color => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data]; };
			return [s.outlineStyle !== 'none' ? rgba(s.outlineColor) : null, ...(s.boxShadow.match(/(?:rgba?|oklab|oklch|lab|color)\([^()]*\)/g) || []).map(rgba)].filter(Boolean);
		});
		const blue = colors.filter(([r, g, b, a]) => a > 12 && b - Math.max(r, g) > 28);
		assert.deepEqual(blue, [], `焦点外框不能是蓝色：${JSON.stringify(colors)}`);
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), false, 'Esc 应收起');
		assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), 'context-ring', 'Esc 后焦点留在圆环');
		await page.keyboard.press('Enter');
		assert.equal(await isOpen(page), true, 'Enter 应打开');
		await page.keyboard.press('Enter');
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), false, '再按 Enter 应收起');
		await page.keyboard.press('Shift+Tab');
		await page.keyboard.press('Tab');
		await page.waitForTimeout(50);
		assert.equal(await isOpen(page), true);
		await page.keyboard.press('Shift+Tab');
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), false, '焦点离开应收起');
		await context.close();
	});

	await check('触屏：不靠悬停，点按切换', async () => {
		const { page, context } = await open({ touch: true });
		const at = await center(ring(page));
		await page.touchscreen.tap(at.x, at.y);
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), true, '点按应展开');
		await page.waitForTimeout(400);
		assert.equal(await isOpen(page), true, '点按后不会因“移出”收起');
		await page.touchscreen.tap(at.x, at.y);
		await page.waitForTimeout(300);
		assert.equal(await isOpen(page), false, '再点按应收起');
		await context.close();
	});

	await check('默认淡入淡出、不缩放；减少动态效果时无动画', async () => {
		const { page, context } = await open();
		await ring(page).click();
		const motion = await panel(page).evaluate(el => { const s = getComputedStyle(el); return { name: s.animationName, duration: s.animationDuration, scale: s.getPropertyValue('--tw-enter-scale').trim() }; });
		assert.notEqual(motion.name, 'none', '应有淡入动画');
		assert.ok(!motion.scale || motion.scale === '1' || motion.scale === 'initial', `不应缩放：${motion.scale}`);
		await context.close();
		const reduced = await open({ reduced: true });
		await ring(reduced.page).click();
		const name = await panel(reduced.page).evaluate(el => getComputedStyle(el).animationName);
		assert.equal(name, 'none', '减少动态效果时不应有动画');
		await ring(reduced.page).click();
		assert.equal(await isOpen(reduced.page), false, '减少动态效果时应立即隐藏');
		await reduced.context.close();
	});

	await check('窄窗口和贴边：气泡完整可见、不被输入框裁切', async () => {
		for (const viewport of [{ width: 320, height: 480 }, { width: 1000, height: 640 }]) {
			const { page, context } = await open({ viewport });
			await ring(page).click();
			await page.waitForTimeout(200);
			const box = await panel(page).boundingBox();
			const composer = await page.getByTestId('composer').boundingBox();
			assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, `${viewport.width}px：面板超出窗口 ${JSON.stringify(box)}`);
			const ringBox = await ring(page).boundingBox();
			assert.ok(box.y + box.height <= ringBox.y, `${viewport.width}px：面板应在圆环上方`);
			assert.ok(box.y < composer.y, `${viewport.width}px：面板应伸出输入框上沿（不被输入框裁切）`);
			// 四角都能点到面板本身：没有被输入框或别的东西盖住、裁掉。
			const corners = await panel(page).evaluate(el => { const r = el.getBoundingClientRect(); return [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4]].map(([x, y]) => el.contains(document.elementFromPoint(x, y))); });
			assert.deepEqual(corners, [true, true, true, true], `${viewport.width}px：面板四角应可见`);
			const portal = await panel(page).evaluate(el => !document.querySelector('[data-testid=composer]').contains(el));
			assert.ok(portal, '面板应渲染在输入框之外');
			await context.close();
		}
	});

	await check('空状态、无上限、接近上限的配色', async () => {
		const { page, context } = await open({ lang: 'en' });
		await page.evaluate(() => window.__setUsage({ used: null, total: 128000 }));
		await ring(page).click();
		assert.match(await panel(page).innerText(), /Context window:[\s\S]*appears after the first reply/);
		await page.evaluate(() => window.__setUsage({ used: 12000, total: null }));
		await page.waitForFunction(() => /12k tokens used/.test(document.querySelector('[data-testid=context-ring-panel]')?.innerText || ''));
		await page.evaluate(() => window.__setUsage({ used: 120000, total: 128000 }));
		await page.waitForFunction(() => /94%/.test(document.querySelector('[data-testid=context-ring-panel]')?.innerText || ''));
		assert.equal((await panel(page).innerText()).trim(), 'Context window:\n94% used (6% left)\n120k of 128k tokens used');
		assert.equal(await panel(page).locator('.text-destructive').count(), 1, '90% 以上百分比应为警示色');
		await context.close();
	});

	if (shots) {
		for (const theme of ['light', 'dark']) {
			for (const lang of ['zh', 'en']) {
				const { page, context } = await open({ theme, lang, viewport: { width: 900, height: 420 } });
				const at = await center(ring(page));
				await page.mouse.move(at.x, at.y);
				await page.waitForTimeout(450);
				await page.screenshot({ path: join(shots, `context-ring-${theme}-${lang}.png`), clip: { x: 380, y: 230, width: 520, height: 190 } });
				await context.close();
			}
		}
	}
} finally {
	await browser.close();
	server.close();
	rmSync(out, { recursive: true, force: true });
}

for (const [mark, name, detail] of results) console.log(`${mark} ${name}${detail ? `\n    ${detail}` : ''}`);
if (results.some(([mark]) => mark === '✗')) process.exit(1);
console.log(`\n全部 ${results.length} 项通过`);
