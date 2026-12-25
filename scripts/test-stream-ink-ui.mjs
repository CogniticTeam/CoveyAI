// 流式回复分批淡入的无头验证：用真实 Markdown 组件播放模拟回答（中英混排、
// 列表、代码块、表格），检查只有不透明度在变、标记收干净、减少动态效果、设置开关，
// 并和旧的逐字模糊做一次长回答的帧间隔对比。不调用模型，不打开 Electron 窗口。
// 需要在沙箱外运行（本地端口）：node scripts/test-stream-ink-ui.mjs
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

const out = mkdtempSync(join(tmpdir(), 'covey-stream-ink-'));
await build({
	configFile: join(frontend, 'vite.config.ts'),
	root: frontend,
	logLevel: 'silent',
	build: { outDir: out, emptyOutDir: true, rollupOptions: { input: join(frontend, 'test-harness/stream-ink.html') } },
});

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
	const path = join(out, decodeURIComponent(new URL(req.url, 'http://x').pathname));
	if (!path.startsWith(out) || !existsSync(path)) { res.writeHead(404).end(); return; }
	res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }).end(readFileSync(path));
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/test-harness/stream-ink.html`;

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });

const SAMPLE = `### 为什么流式输出会“跳”

模型的回答是一小段一小段到达的，网络每次可能送来 3 个字，也可能一次送来 40 个字。Covey 在前端用 \`requestAnimationFrame\` 匀速放字，积压多了自动加速，所以 **smooth pacing** 不会让回答变慢。

- 缓冲上限约 250 ms
- 代码块和表格先占好位置
- 结束时尾迹在 0.7 秒内收拢

\`\`\`ts
function release(now: number) {
  const rate = Math.max(BASE_CPS, backlog / TARGET_LAG);
  return rate * (now - last) / 1000;
}
\`\`\`

| 方案 | 动画节点 | 长回答 |
| --- | --- | --- |
| 逐字模糊 | 随字数增长 | 容易掉帧 |
| 墨迹尾迹 | 十几个以内 | 稳定 |

Streaming feels calm when text arrives at a steady pace, not in bursts. 最后一句收尾。
`;
const LONG = Array.from({ length: 12 }, (_, i) => SAMPLE.replace('### 为什么', `### 第 ${i + 1} 节：为什么`)).join('\n');

async function play(page, run, timeout = 60000) {
	await page.evaluate(run => window.__run(run), run);
	await page.waitForFunction(() => window.__stats?.done, null, { timeout, polling: 100 });
	return page.evaluate(() => {
		const { frames, heights, start, doneAt, fadesMax, moved, spansMax, progress, streamEnd, fullAt } = window.__stats;
		// 每 250ms 的上屏速度（字/秒）：流式过程中不应停住，也不应忽快忽慢。
		const rates = [];
		let i0 = progress.findIndex(([, n]) => n > 0);
		for (let i = i0 + 1; i0 >= 0 && i < progress.length && progress[i][0] < streamEnd; i++) {
			if (progress[i][0] - progress[i0][0] >= 250) { rates.push(Math.round((progress[i][1] - progress[i0][1]) / (progress[i][0] - progress[i0][0]) * 1000)); i0 = i; }
		}
		const jumps = rates.slice(1).map((r, i) => Math.abs(r - rates[i]) / Math.max(1, rates[i]));
		const sorted = [...frames.slice(1)].sort((a, b) => a - b);
		const pct = p => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0;
		let shrinks = 0;
		const drops = [];
		for (let i = 1; i < heights.length; i++) if (heights[i] < heights[i - 1] - 2) { shrinks++; drops.push(heights[i - 1] - heights[i]); }
		return { ms: Math.round(doneAt - start), afterArrival: Math.round(doneAt - streamEnd), fullAfterArrival: fullAt ? Math.round(fullAt - streamEnd) : null, frames: frames.length, p50: +pct(0.5).toFixed(1), p95: +pct(0.95).toFixed(1), max: +pct(1).toFixed(1), janky: sorted.filter(f => f > 50).length, stalls: rates.slice(2).filter(r => r === 0).length, maxRateJump: +Math.max(0, ...jumps.slice(2)).toFixed(2), rates: rates.slice(0, 16).join(','), shrinks, drops: window.__stats.drops, fadesMax, moved, spansMax, text: document.getElementById('content').innerText };
	});
}

async function open({ reduced = false, storage = {} } = {}) {
	const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1, reducedMotion: reduced ? 'reduce' : 'no-preference' });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(storage => { for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v); localStorage.setItem('tora_language_preference', 'zh'); }, storage);
	await page.goto(url);
	await page.waitForFunction(() => typeof window.__run === 'function');
	return { page, errors };
}

const report = {};
try {
	// 1. 默认：正文和代码都分批淡入，没有模糊和位移，文字完整，结束后不留标记。
	{
		const { page, errors } = await open();
		await page.evaluate(run => window.__run(run), { text: SAMPLE, burst: 30, interval: 70 });
		await page.waitForFunction(() => document.querySelector('[data-reply-fade]'), null, { timeout: 10000 });
		await page.waitForFunction(() => document.querySelector('[data-streamdown="code-block"] code [data-reply-fade]'), null, { timeout: 15000, polling: 'raf' });
		if (shots) await page.screenshot({ path: join(shots, 'stream-ink-mid.png') });
		await page.waitForFunction(() => window.__stats?.done, null, { timeout: 30000 });
		const done = await page.evaluate(() => ({ tails: document.querySelectorAll('[data-reply-fade]').length, text: document.getElementById('content').innerText, table: !!document.querySelector('#content table'), pre: !!document.querySelector('#content pre') }));
		assert.equal(done.tails, 0, '结束后不应残留标记');
		for (const piece of ['最后一句收尾。', 'Streaming feels calm', '墨迹尾迹', 'function release']) assert.ok(done.text.includes(piece), `缺少文字：${piece}`);
		assert.ok(done.table && done.pre, '表格和代码块应正常渲染');
		if (shots) await page.screenshot({ path: join(shots, 'stream-ink-done.png') });
		const stats = await page.evaluate(() => window.__stats);
		assert.ok(stats.fadesMax >= 1, '应出现淡入');
		assert.equal(stats.moved, 0, '淡入的文字不应有模糊或位移');
		assert.deepEqual(errors, []);
		report.sample = { fadesMax: stats.fadesMax };
		await page.close();
	}
	// 2. 减少动态效果：不画尾迹，到达即显示。
	{
		const { page, errors } = await open({ reduced: true });
		const stats = await play(page, { text: SAMPLE, burst: 30, interval: 40 });
		assert.equal(stats.fadesMax, 0, '减少动态效果时不应有淡入');
		assert.equal(stats.spansMax, 0);
		assert.deepEqual(errors, []);
		report.reduced = { fadesMax: stats.fadesMax };
		await page.close();
	}
	// 3. 设置里关闭“回复流动效果”。
	{
		const { page, errors } = await open({ storage: { 'tora.motion.stream': '0' } });
		const stats = await play(page, { text: SAMPLE, burst: 30, interval: 40 });
		assert.equal(stats.fadesMax, 0, '关闭后不应有淡入');
		assert.deepEqual(errors, []);
		report.settingOff = { fadesMax: stats.fadesMax };
		await page.close();
	}
	// 4. 短回答：一两句话很快到齐，应在约 0.5 秒内完全显示（含淡入），不能慢慢磨。
	for (const [name, text] of [['short_zh', '好的，已经帮你改好了。SHORTEND'], ['short_mixed', 'Done — 文件已保存到 docs 目录，可以直接打开。SHORTEND']]) {
		const { page, errors } = await open();
		const runs = [];
		for (let i = 0; i < 3; i++) {
			const stats = await play(page, { text, burst: 30, interval: 40, marker: 'SHORTEND' });
			runs.push({ afterArrival: stats.afterArrival, fullAfterArrival: stats.fullAfterArrival, total: stats.ms });
		}
		assert.deepEqual(errors, []);
		for (const run of runs) assert.ok(run.afterArrival <= 650, `短回答到齐后应很快完全显示：${JSON.stringify(runs)}`);
		report[name] = runs;
		await page.close();
	}

	// 5. 长回答性能：新方案对比旧的逐字模糊。
	for (const [name, legacy] of [['ink', false], ['legacy', true]]) {
		const { page, errors } = await open();
		const stats = await play(page, { text: LONG, burst: 40, interval: 45, legacy }, 120000);
		assert.deepEqual(errors, []);
		assert.ok(stats.text.includes('第 12 节'), '长回答应完整显示');
		delete stats.text;
		report[`long_${name}`] = { chars: LONG.length, ...stats };
		await page.close();
	}
	console.log(JSON.stringify(report, null, 2));
	assert.ok(report.long_ink.p95 <= report.long_legacy.p95 + 4, `新方案 p95 帧间隔不应明显差于旧方案：${report.long_ink.p95} vs ${report.long_legacy.p95}`);
	assert.equal(report.long_ink.stalls, 0, '流式过程中不应出现停顿');
	assert.equal(report.long_ink.shrinks, 0, '流式过程中正文高度不应回缩（跳行）');
	assert.ok(report.long_ink.fadesMax <= 80, `长回答里同时淡入的片段应保持很少：${report.long_ink.fadesMax}`);
	console.log('stream ink UI: ok');
} finally {
	await browser.close();
	server.close();
	rmSync(out, { recursive: true, force: true });
}
