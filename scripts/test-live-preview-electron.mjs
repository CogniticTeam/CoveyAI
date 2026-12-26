// Live preview in the real desktop app with a stand-in model: a page appears while it is being written, runs when
// it is complete, is replaced by its next version, and cannot reach anything outside its own isolated page. Also
// charts, a site saved as files, code with mistakes, Covey mode, dark, English and Traditional Chinese.
// Isolated data folder, hidden window, no real model and no account request leaves the app.
// Usage: node scripts/test-live-preview-electron.mjs   (needs packages/desktop/frontend/dist)
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-live-preview-'))), shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const cwd = join(home, 'shop'); mkdirSync(cwd);

const BARS = [['一月', 42], ['二月', 58], ['三月', 51], ['四月', 76], ['五月', 88], ['六月', 97]];
const page1 = (accent, total) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>上半年销售</title>
<style>
  body { margin: 0; font: 15px/1.6 system-ui, sans-serif; color: #1d1d1f; background: #fafaf8; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 24px 80px; }
  h1 { font-size: 26px; margin: 0 0 4px; }
  p { color: #6b6b70; margin: 0 0 24px; }
  .bars { display: flex; align-items: flex-end; gap: 14px; height: 220px; }
  .bar { flex: 1; background: ${accent}; border-radius: 6px 6px 0 0; }
  .names { display: flex; gap: 14px; margin-top: 8px; color: #6b6b70; font-size: 13px; }
  .names span { flex: 1; text-align: center; }
  button { margin-top: 28px; padding: 9px 16px; border: 1px solid #d5d5d0; border-radius: 8px; background: #fff; font: inherit; }
</style>
</head>
<body>
<main>
  <h1>上半年销售</h1>
  <p>单位：万元。${total}</p>
  <div class="bars">
${BARS.map(([, v]) => `    <div class="bar" style="height:${v * 2}px"></div>`).join('\n')}
  </div>
  <div class="names">${BARS.map(([n]) => `<span>${n}</span>`).join('')}</div>
  <button id="add">点了 0 次</button>
  <p style="margin-top:28px"><a id="out" href="https://example.com/report">查看完整报告</a></p>
  <div style="height:700px"></div>
</main>
<script>
  let n = 0;
  document.getElementById('add').onclick = event => { n += 1; event.target.textContent = '点了 ' + n + ' 次'; };
  window.ran = '${accent}';
</script>
</body>
</html>`;
const MERMAID = 'flowchart LR\n  A[下单] --> B{有库存?}\n  B -- 有 --> C[发货]\n  B -- 没有 --> D[补货]\n  D --> C\n  C --> E[签收]';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><title>季度占比</title><circle cx="130" cy="130" r="90" fill="#dfe7f5"/><path d="M130 130V40a90 90 0 0 1 78 135z" fill="#3b6fd4"/><text x="250" y="120" font-size="18">第二季度 38%</text><text x="250" y="150" font-size="14" fill="#666">其余 62%</text></svg>';
const site = heading => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>小店</title><link rel="stylesheet" href="style.css"></head><body><h1>${heading}</h1><script src="app.js"></script></body></html>`;
const files = [['Write', { path: 'index.html', content: site('小店') }], ['Write', { path: 'style.css', content: 'body{font-family:system-ui;padding:40px;background:#f3f6f1}h1{color:#2c6e49}' }], ['Write', { path: 'app.js', content: "document.body.append('脚本已运行')" }]];
const replies = {
	'写一个销售页面': { text: `好的，这是页面：\n\n\`\`\`html\n${page1('#3b6fd4', '合计 412')}\n\`\`\`\n\n点按钮可以计数。`, slow: true },
	'换成绿色': { text: `已换成绿色：\n\n\`\`\`html\n${page1('#2c8f5b', '合计 412，同比增长 18%')}\n\`\`\`\n` },
	'画两张图': { text: `流程如下：\n\n\`\`\`mermaid\n${MERMAID}\n\`\`\`\n\n占比如下：\n\n\`\`\`svg\n${SVG}\n\`\`\`\n` },
	'写一个有错的页面': { text: "```html\n<!DOCTYPE html><html><head><title>抽奖</title></head><body><h1>抽奖</h1><img src=\"http://192.168.1.1/a.png\"><script>startDraw(3)</script></body></html>\n```" },
	'画一张有错的图': { text: '```mermaid\nflowchart LR\n  A[开始 --> B{结束\n```' },
	'分开写': { text: '```html\n<!DOCTYPE html><html><head><title>分开写</title><link rel="stylesheet" href="style.css"></head><body><h1>标题</h1><script src="app.js"></script></body></html>\n```\n\n```css\nh1{color:rgb(200, 30, 30)}\n```\n\n```js\nwindow.parts = 3;\n```' },
	'写一个停不下来的页面': { text: '```html\n<!DOCTYPE html><html><head><title>循环</title></head><body><h1>循环</h1><script>while(true){}</script></body></html>\n```' },
	'建一个小店网站': { work: files, text: '网站建好了。' },
	'改一下标题': { work: [['Edit', { path: 'index.html', old_string: '<h1>小店</h1>', new_string: '<h1>街角小店</h1>' }]], text: '标题改好了。' },
};

const hook = join(home, 'hook.cjs');
writeFileSync(hook, `const { app, net } = require('electron');
// Someone may be working on this computer. A window that is only transparent still covers their apps and takes their clicks,
// so it is never shown, takes no input, and the app never comes to the front.
app.setActivationPolicy?.('prohibited'); app.dock?.hide?.(); app.focus = () => {};
app.on('browser-window-created', (_event, window) => {
  window.show = window.showInactive = window.focus = window.moveTop = () => {};
  window.setIgnoreMouseEvents(true); window.setFocusable(false); window.setOpacity(0); window.hide();
  window.on('show', () => window.hide());
});
globalThis.__opened = []; const { shell } = require('electron'); shell.openExternal = async url => { globalThis.__opened.push(url); };
const replies = ${JSON.stringify(replies)};
const model = { id: 'review', provider: 'custom', label: 'Preview fixture', model: 'review-model', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true };
globalThis.__cloud = path => path === '/auth/me' ? { id: 7, username: 'review', email: 'review@fixture.invalid' } : path === '/models' ? { models: [model] } : path === '/account/messages' ? { messages: [], unread: 0 }
  : path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 } : path === '/billing/subscription' ? { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false } : path === '/polls/config' ? { enabled: false, entryVisible: false } : null;
globalThis.__system = '';
function reply(init) {
  const body = JSON.parse(String(init.body)), messages = body.messages, at = messages.findLastIndex(m => m.role === 'user'), words = JSON.stringify(messages[at].content), asked = words.split('[本轮工作环境')[0];
  const main = body.tools?.length > 3, key = main && Object.keys(replies).filter(k => asked.includes(k)).sort((a, b) => asked.lastIndexOf(b) - asked.lastIndexOf(a))[0], found = key ? replies[key] : { text: '好的。' };
  if (main) { globalThis.__system = String(messages[0].content); globalThis.__words = asked; }
  const work = found.work || [], done = messages.slice(at).filter(m => m.role === 'tool').length;
  const encoder = new TextEncoder(), size = found.slow ? 45 : 400;
  const parts = done < work.length ? [{ tool_calls: [{ index: 0, id: 'call_' + at + '_' + done, type: 'function', function: { name: work[done][0], arguments: JSON.stringify(work[done][1]) } }] }] : Array.from({ length: Math.ceil(found.text.length / size) }, (_, i) => ({ content: found.text.slice(i * size, (i + 1) * size) }));
  return new Response(new ReadableStream({ async start(controller) {
    const send = value => controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\\n\\n'));
    try {
      for (const delta of parts) { await new Promise(r => setTimeout(r, found.slow ? 110 : 40)); send({ choices: [{ index: 0, delta }] }); }
      send({ choices: [{ index: 0, delta: {}, finish_reason: done < work.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } });
      controller.enqueue(encoder.encode('data: [DONE]\\n\\n')); controller.close();
    } catch {}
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
const errors = [];
// Electron reports this whenever a <webview> is taken out of the page, the built-in browser's tabs included.
const GUEST_GONE = /Invalid guestInstanceId/;
let page;
// Never leaves the app running behind an invisible window.
setTimeout(() => { console.log('took too long'); app.process().kill('SIGKILL'); process.exit(1); }, 170000).unref();
// Taken by the app: a screenshot through the page would resize the isolated page to the window for a moment.
const shot = async name => {
	console.log(name);
	if (!shots) return;
	await page.mouse.move(5, 400); await page.waitForTimeout(350);
	const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127')).webContents.capturePage()).toPNG().toString('base64'));
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
};
try {
	for (let i = 0; i < 160 && !page; i += 1) { page = app.windows().find(item => /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url())); if (!page) await new Promise(r => setTimeout(r, 250)); }
	assert.ok(page, 'the app window opened');
	page.setDefaultTimeout(15000); page.on('pageerror', error => { if (!GUEST_GONE.test(error.message)) errors.push(error.stack || error.message); });
	const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => { for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('http://127')) window.setContentSize(w, h); }, [width, height]);
	await size(1360, 860);
	await app.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), async route => {
		const body = await app.evaluate((_e, path) => globalThis.__cloud(path), new URL(route.request().url()).pathname);
		await route.fulfill({ status: body || route.request().method() === 'OPTIONS' ? 200 : 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-headers': route.request().headers()['access-control-request-headers'] || 'authorization,content-type' }, body: JSON.stringify(body || { detail: 'not in this test' }) });
	});
	await app.context().routeWebSocket(/cogniticteam\.com/, socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.waitForLoadState('load');
	const base = new URL(page.url()).origin;
	const settings = values => page.evaluate(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); }, values);
	await page.evaluate(async () => {
		const bridge = Object.values(window).find(value => value && typeof value === 'object' && typeof value.setToken === 'function');
		await bridge.setToken('fixture-token'); await bridge.setUsername('review');
	});
	await settings({ server_url: base, username: 'review', tora_language_preference: 'zh', 'tora.theme': 'light', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done',
		'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) });
	const open = async (cwd, mode) => {
		const path = await page.evaluate(async ({ cwd, mode }) => {
			const agent = (await (await fetch('/agent/')).json()).agents[0].id;
			const made = await (await fetch('/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent, cwd, permission_mode: 'bypass', ...(mode ? { workspace_mode: mode } : {}) }) })).json();
			return `/chat/${agent}/${made.session_id}`;
		}, { cwd, mode });
		await page.goto(base + path);
		const trigger = page.locator('#tour-llm-select, #tour-model-selector').first();
		await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select, #tour-model-selector'); return b && !b.disabled; });
		if (!(await trigger.innerText()).includes('review-model')) {
			await trigger.click(); const picker = page.getByTestId('model-picker'); await picker.waitFor();
			await picker.getByRole('button', { name: 'review-model', exact: true }).click(); await page.keyboard.press('Escape');
		}
		await page.waitForTimeout(800);
		return base + path;
	};
	const input = page.locator('#tour-chat-textarea'), panel = page.locator('[data-live-preview-panel]'), stage = panel.locator('[data-preview-stage]');
	const say = async words => { await input.fill(words); await input.press('Enter'); };
	const idle = () => page.waitForFunction(() => !document.querySelector('.cn-markdown-live') && !document.querySelector('[data-live-preview] .animate-spin'), null, { timeout: 40000 });
	/** Runs code in the page that can be seen; asks the app itself, as the window has no way in. */
	const inside = code => app.evaluate(async ({ webContents }, code) => {
		const guests = webContents.getAllWebContents().filter(item => item.getType() === 'webview' && item.getURL().startsWith('covey-preview:'));
		// A page that is still loading answers late or never.
		return guests.length ? Promise.race([guests.sort((a, b) => a.id - b.id).at(-1).executeJavaScript(code, true), new Promise(r => setTimeout(r, 5000, null))]) : null;
	}, code);
	const until = async (code, what, tries = 60) => { for (let i = 0; i < tries; i += 1) { if (await inside(code).catch(() => null)) return; await page.waitForTimeout(200); } throw Error('never: ' + what); };

	// Written, run, changed.
	await open(cwd);
	await say('写一个销售页面');
	await panel.waitFor({ timeout: 20000 });
	await until("document.querySelectorAll('.bar').length > 1", 'the unfinished page is shown');
	assert.equal(await inside('typeof window.ran'), 'undefined', 'unfinished scripts do not run'); await shot('01-writing');
	await until("window.ran === '#3b6fd4'", 'the finished page runs'); await idle(); await page.waitForTimeout(500);
	await inside("document.getElementById('add').click()"); assert.equal(await inside("document.getElementById('add').textContent"), '点了 1 次');
	assert.equal(await page.locator('[data-preview-stage] webview').count(), 1, 'only the page in use is kept');
	assert.equal(await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(item => item.getType() === 'webview').length), 1, 'earlier pages have ended'); await shot('02-page');

	// It has no way out.
	const reach = await inside(`(async () => {
		const tried = async action => { try { return 'reached ' + await action(); } catch (error) { return 'blocked'; } };
		const image = src => new Promise((done, fail) => { const i = new Image(); i.onload = () => done('image'); i.onerror = () => fail(Error()); i.src = src; });
		return {
			node: typeof require + typeof process + typeof module, bridges: Object.keys(window).filter(key => /^tora|covey|electron/i.test(key)), cookie: document.cookie, parent: window.parent === window && !window.opener,
			app: await tried(() => fetch('${base}/agent/').then(r => r.status)), appImage: await tried(() => image('${base}/favicon.ico')),
			account: await tried(() => fetch('https://api.cogniticteam.com/auth/me').then(r => r.status)), other: await tried(() => fetch('https://example.com/').then(r => r.status)),
			file: await tried(() => fetch('file:///etc/hosts').then(r => r.text())), fileImage: await tried(() => image('file:///System/Library/CoreServices/DefaultDesktop.heic')),
			socket: await tried(() => new Promise((done, fail) => { const s = new WebSocket('ws://127.0.0.1:${new URL(base).port}/'); s.onopen = done; s.onerror = fail; })),
			frame: await tried(() => new Promise((done, fail) => { const f = document.createElement('iframe'); f.src = '${base}/'; f.onload = () => { try { f.contentDocument ? fail() : fail(); } catch { fail(); } }; document.body.append(f); setTimeout(fail, 800); })),
			clipboard: await tried(() => navigator.clipboard.readText()), place: await tried(() => new Promise((done, fail) => navigator.geolocation.getCurrentPosition(done, fail))), camera: await tried(() => navigator.mediaDevices.getUserMedia({ video: true })),
			storage: (localStorage.setItem('a', '1'), localStorage.getItem('a')), secure: isSecureContext,
		};
	})()`);
	
	assert.equal(reach.node, 'undefinedundefinedundefined'); assert.deepEqual(reach.bridges, []); assert.equal(reach.cookie, ''); assert.ok(reach.parent);
	for (const key of ['app', 'appImage', 'account', 'other', 'file', 'fileImage', 'socket', 'frame', 'clipboard', 'place', 'camera']) assert.equal(reach[key], 'blocked', key);
	assert.equal(reach.storage, '1');
	await panel.getByRole('button', { name: '重新运行' }).click(); await until("document.getElementById('add')?.textContent === '点了 0 次'", 'it runs again'); await page.waitForTimeout(500);
	await inside("location.href = 'https://example.com/?secret=1'"); await panel.getByText('页面想打开 example.com').waitFor(); assert.deepEqual(await app.evaluate(() => globalThis.__opened), [], 'a page opens nothing by itself'); await shot('03-link');
	await panel.getByRole('button', { name: '在浏览器中打开' }).click(); await page.waitForTimeout(300); assert.equal((await app.evaluate(() => globalThis.__opened)).length, 1);

	await inside('document.documentElement.scrollTop = 120');
	await say('换成绿色'); await until("window.ran === '#2c8f5b'", 'the next version takes its place'); await idle(); await page.waitForTimeout(500);
	await panel.getByText('2/2').waitFor(); await shot('04-next-version');
	await panel.getByRole('button', { name: '上一个' }).click(); await until("window.ran === '#3b6fd4'", 'the version before'); await panel.getByRole('button', { name: '按电脑宽度显示' }).click(); await page.waitForTimeout(500);
	assert.ok(await inside('innerWidth') >= 1270, 'computer width'); await shot('05-computer-width'); await panel.getByRole('button', { name: '按面板宽度显示' }).click();

	// Charts.
	await say('画两张图'); await until("document.querySelector('svg title')?.textContent === '季度占比'", 'the drawing'); await idle(); await page.waitForTimeout(500); await shot('06-svg');
	assert.equal(await inside("(() => { const s = document.createElement('script'); s.textContent = 'window.bad = 1'; document.body.append(s); return typeof window.bad; })()"), 'undefined', 'a drawing has no scripts');
	await page.getByRole('button', { name: '打开预览' }).nth(2).click(); await until("/补货/.test(document.body.innerText)", 'the diagram'); await page.waitForTimeout(500); await shot('07-mermaid');

	// Mistakes.
	await say('写一个有错的页面'); await panel.getByText('页面运行时出错').waitFor({ timeout: 20000 }); await idle(); await page.waitForTimeout(400); await shot('08-script-error');
	await panel.getByRole('button', { name: '让 AI 修复' }).click(); assert.match(await input.inputValue(), /「抽奖」运行出错：\nReferenceError: startDraw/); await input.fill('');
	await say('画一张有错的图'); await panel.getByText('图表代码有误').waitFor({ timeout: 20000 }); await idle(); await shot('09-chart-error');
	await say('分开写'); await until("window.parts === 3 && getComputedStyle(document.querySelector('h1')).color === 'rgb(200, 30, 30)'", 'the three parts work as one page'); await idle();
	await say('写一个停不下来的页面'); await panel.getByText('页面一直没有载入完').waitFor({ timeout: 30000 }); await shot('10-endless');

	// A site in files: opened from its card, refreshed when a file changes.
	await say('建一个小店网站'); await page.getByText('网站建好了。').first().waitFor({ timeout: 40000 });
	await page.locator('[data-live-preview=site]').getByRole('button', { name: '打开预览' }).click();
	await until("/小店\\s*脚本已运行/.test(document.body.innerText)", 'the site with its files'); await page.waitForTimeout(400); await shot('11-site');
	assert.equal(await inside("fetch('/package.json').then(r => r.status)"), 404);
	await say('改一下标题'); await until("document.querySelector('h1')?.textContent === '街角小店'", 'the file change shows'); await page.getByText('标题改好了。').first().waitFor(); await page.waitForTimeout(500); await shot('12-site-changed');
	assert.match(await app.evaluate(() => globalThis.__system), /对话旁的实时预览/);

	// Closed by the user it stays closed; Covey mode, dark, other languages, a small window.
	await settings({ 'tora.theme': 'dark', 'covey:workspace-mode:v1': 'covey' }); await open(cwd, 'covey');
	if (await panel.count()) await page.getByRole('button', { name: '关闭' }).first().click().catch(() => {});
	await say('画两张图'); await page.locator('[data-live-preview=svg]').waitFor({ timeout: 20000 }); await idle();
	await page.locator('[data-live-preview=mermaid]').getByRole('button').click(); await until("/补货/.test(document.body.innerText)", 'the diagram in Covey mode'); await page.waitForTimeout(700); await shot('13-dark-mermaid');
	await say('写一个有错的页面'); await panel.getByText('页面运行时出错').waitFor({ timeout: 20000 }); await idle(); await page.waitForTimeout(400); await shot('14-dark-error');
	await size(960, 640); await page.waitForTimeout(600); await shot('15-narrow'); await size(1360, 860);
	for (const [language, theme] of [['en-US', 'light'], ['zh-TW', 'dark']]) {
		await settings({ tora_language_preference: language, 'tora.theme': theme }); await page.reload(); await page.waitForTimeout(2500);
		if (!await panel.count()) await page.locator('[data-live-preview=html]').first().getByRole('button').last().click();
		await panel.waitFor(); await page.waitForTimeout(1500); await shot(`16-${language}`);
		assert.ok(!/livePreview\./.test(await page.locator('body').innerText()), 'every text is translated');
	}
	await open(cwd, 'covey'); if (!await page.getByText(/還沒有可以預覽的內容/).count()) await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-panel', { detail: 'preview' })));
	await page.getByText('還沒有可以預覽的內容').waitFor(); await shot('17-empty');
	assert.deepEqual(errors, []);
	console.log('live preview in the real app: ok');
} catch (error) {
	await shot('failed').catch(() => {});
	console.log('page errors', errors.slice(0, 5), 'last asked', (await app.evaluate(() => globalThis.__words).catch(() => ''))?.slice(-300)); throw error;
} finally {
	await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
