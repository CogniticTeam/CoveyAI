// The review panel in the real desktop app with a stand-in model: a reply changes files, the changes are read
// file by file, comments are written on lines, follow the code or become outdated, and go out as one message.
// Also a folder without Git, a very large file, dark, English and Traditional Chinese.
// Isolated data folder, invisible window, no real model and no account request leaves the app.
// Usage: node scripts/test-review-panel-electron.mjs   (needs packages/desktop/frontend/dist)
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-review-ui-'))), shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const CART = `import { formatPrice } from './price.js';\n\nexport function total(items) {\n  let sum = 0;\n  for (const item of items) {\n    sum += item.price;\n  }\n  return sum;\n}\n\nexport function describe(items) {\n  return items.map(item => item.name).join(', ');\n}\n\nexport function receipt(items) {\n  const lines = items.map(item => item.name + ' ' + formatPrice(item.price));\n  lines.push(formatPrice(total(items)));\n  return lines.join('\\n');\n}\n`;
function project(name) {
	const cwd = join(home, name);
	mkdirSync(join(cwd, 'src/assets'), { recursive: true });
	writeFileSync(join(cwd, 'src/cart.js'), CART);
	writeFileSync(join(cwd, 'src/price.js'), "export const formatPrice = value => '¥' + value.toFixed(2);\n");
	writeFileSync(join(cwd, 'src/legacy.js'), 'export const old = true;\n');
	writeFileSync(join(cwd, 'README.md'), '# 购物车\n\n一个小示例。\n');
	return cwd;
}
const gitProject = project('shop'), plainProject = project('notes');
const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t.invalid', '-c', 'user.name=t', ...args], { cwd: gitProject, encoding: 'utf8' });
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'first');

const hook = join(home, 'hook.cjs');
writeFileSync(hook, `const { app, net } = require('electron');
app.on('browser-window-created', (_event, window) => { window.setOpacity(0); window.setFocusable(false); window.show = window.showInactive; });
app.dock?.hide?.();
const model = { id: 'review', provider: 'custom', label: 'Review fixture', model: 'review-model', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true };
globalThis.__cloud = path => path === '/auth/me' ? { id: 7, username: 'review', email: 'review@fixture.invalid' } : path === '/models' ? { models: [model] } : path === '/account/messages' ? { messages: [], unread: 0 }
  : path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 } : path === '/billing/subscription' ? { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false } : path === '/polls/config' ? { enabled: false, entryVisible: false } : null;
globalThis.__asked = []; globalThis.__refuse = false;
const edit = (path, old_string, new_string) => ['Edit', { path, old_string, new_string }];
const first = [
  edit('src/cart.js', "  let sum = 0;\\n  for (const item of items) {\\n    sum += item.price;\\n  }\\n  return sum;", "  const amounts = items.map(item => item.price * item.count);\\n  return amounts.reduce((a, b) => a + b, 0);"),
  edit('src/cart.js', "join(', ')", "join('、')"),
  ['Write', { path: 'src/discount.js', content: "const API_TOKEN = '${'ghp_' + '16C7e42F292c6912E7710c838347Ae178B4a'}';\\n\\nexport function discount(total, member) {\\n  if (member) return total * 0.9;\\n  return total;\\n}\\n" }],
];
const second = [edit('src/cart.js', "  return amounts.reduce((a, b) => a + b, 0);", "  return amounts.reduce((sum, amount) => sum + amount, 0);")];
function reply(init) {
  const body = JSON.parse(String(init.body)), messages = body.messages, at = messages.findLastIndex(m => m.role === 'user'), words = JSON.stringify(messages[at].content);
  const work = body.tools?.length > 3 && /审阅意见修改文件/.test(words) ? second : body.tools?.length > 3 && /改一下购物车/.test(words) ? first : [];
  const done = messages.slice(at).filter(m => m.role === 'tool').length;
  if (body.tools?.length > 3 && !done) globalThis.__asked.push(messages[at].content);
  const delta = done < work.length ? { tool_calls: [{ index: 0, id: 'call_' + at + '_' + done, type: 'function', function: { name: work[done][0], arguments: JSON.stringify(work[done][1]) } }] } : { content: work.length ? '改好了。' : '好的。' };
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({ async start(controller) {
    await new Promise(r => setTimeout(r, 150));
    for (const value of [{ choices: [{ index: 0, delta }] }, { choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }]) controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\\n\\n'));
    controller.enqueue(encoder.encode('data: [DONE]\\n\\n')); controller.close();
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
let page;
const shot = async name => { if (!shots) return; await page.mouse.move(5, 400); await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${name}.png`) }); };
try {
	for (let i = 0; i < 160 && !page; i += 1) { page = app.windows().find(item => /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url())); if (!page) await new Promise(r => setTimeout(r, 250)); }
	assert.ok(page, 'the app window opened');
	page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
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
	const open = async cwd => {
		const path = await page.evaluate(async cwd => {
			const agent = (await (await fetch('/agent/')).json()).agents[0].id;
			const made = await (await fetch('/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent, cwd, permission_mode: 'bypass' }) })).json();
			return `/chat/${agent}/${made.session_id}`;
		}, cwd);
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
	const input = page.locator('#tour-chat-textarea'), panel = page.locator('[data-review]'), lines = page.getByTestId('review-lines'), files = page.getByTestId('review-files');
	const asked = () => app.evaluate(() => globalThis.__asked);
	const row = text => lines.locator('[data-line]').filter({ hasText: text }).first();
	const comment = async (text, words) => {
		await row(text).hover(); await row(text).getByRole('button').click();
		const field = lines.getByRole('textbox'); await field.waitFor(); assert.ok(await field.evaluate(el => el === document.activeElement), 'the editor has the keyboard');
		await field.fill(words); await field.press('Enter'); await lines.getByText(words).waitFor();
	};

	// A reply changes files; its card opens the panel with exactly those.
	const chat = await open(gitProject);
	await input.fill('改一下购物车'); await input.press('Enter');
	await page.getByText('改好了。').first().waitFor({ timeout: 40000 });
	await page.getByRole('button', { name: '在面板中查看全部改动' }).first().click();
	await files.getByText('discount.js').waitFor();
	assert.equal(await files.getByRole('listitem').count(), 2); await panel.getByText('仅显示这次回复改动的文件').waitFor();
	// More kinds of change, as if made outside or by a command.
	renameSync(join(gitProject, 'src/price.js'), join(gitProject, 'src/format-price.js')); unlinkSync(join(gitProject, 'src/legacy.js'));
	writeFileSync(join(gitProject, 'src/assets/logo.png'), Buffer.from([137, 80, 78, 71, 0, 1, 2])); writeFileSync(join(gitProject, 'data.csv'), Array.from({ length: 120000 }, (_, i) => `${i},商品 ${i},${(i * 7) % 100}`).join('\n') + '\n');
	await panel.getByRole('button', { name: '查看全部' }).click(); await panel.getByRole('button', { name: '刷新' }).click(); await files.getByText('logo.png').waitFor();
	assert.equal(await files.getByRole('listitem').count(), 6); const listed = await files.innerText();
	for (const word of ['新增', '删除', '重命名', '二进制', '原名 src/price.js', '+120,000']) assert.ok(listed.includes(word), `the list says ${word}: ${listed}`);
	await shot('01-files');

	// A hundred thousand lines: only what is visible is in the page.
	await files.getByText('data.csv').click(); await lines.waitFor();
	assert.ok(await lines.locator('[data-line]').count() < 200, 'a long file is drawn in part');
	const slowest = await lines.evaluate(el => new Promise(resolve => { let last = performance.now(), worst = 0, n = 0; const tick = now => { worst = Math.max(worst, now - last); last = now; el.scrollTop += 9000; if (++n < 90) requestAnimationFrame(tick); else resolve(Math.round(worst)); }; requestAnimationFrame(tick); }));
	await lines.evaluate(el => { el.scrollTop = el.scrollHeight; }); await page.waitForTimeout(300); const end = await lines.innerText();
	console.log('longest frame while scrolling', slowest, 'ms; ends with', JSON.stringify(end.slice(-40)));
	await shot('02-large-file');
	await panel.getByRole('button', { name: '返回文件列表' }).click();

	// Comments on an added and on a removed line; a credential stays hidden.
	await files.getByText('cart.js').click(); await lines.waitFor();
	await row('amounts.reduce').hover(); if (shots) await page.screenshot({ path: join(shots, '03-hover.png') });
	await comment('amounts.reduce', '参数名 a、b 看不出含义，换成更清楚的名字。'); await comment('sum += item.price', '原来没有乘数量，确认一下旧数据是否都有 count。');
	await shot('04-comments');
	await panel.getByRole('button', { name: '返回文件列表' }).click(); await files.getByText('discount.js').click(); await lines.waitFor();
	assert.ok(!(await lines.innerText()).includes('292c6912E7710c838347'), 'the credential is masked'); await comment('total * 0.9', '折扣写成常量，别直接写 0.9。');
	await lines.evaluate(el => el.focus()); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); const typed = lines.getByRole('textbox'); await typed.waitFor(); await typed.press('Escape'); assert.equal(await lines.getByRole('textbox').count(), 0, 'Escape closes an empty editor');

	// The code moves on: one comment follows its line, one is outdated.
	const cart = join(gitProject, 'src/cart.js'), discount = join(gitProject, 'src/discount.js'), original = readFileSync(discount, 'utf8');
	writeFileSync(cart, `// 购物车\n// 金额单位：元\n${readFileSync(cart, 'utf8')}`); writeFileSync(discount, original.replace('return total * 0.9', 'return total * RATE'));
	await panel.getByRole('button', { name: '返回文件列表' }).click(); await panel.getByRole('button', { name: '刷新' }).click(); await panel.getByText('1 条已过期').waitFor();
	await files.getByText('discount.js').click(); await panel.getByText('这些意见对应的代码已经改动').waitFor(); await shot('05-outdated');
	await page.reload(); await page.waitForFunction(() => document.querySelector('#tour-chat-textarea')); await page.waitForTimeout(800); if (!await panel.count()) await page.getByRole('button', { name: '切换右侧栏' }).click();
	await panel.getByRole('button', { name: '检查并发送' }).click(); const summary = page.getByTestId('review-summary'); await summary.waitFor();
	assert.ok((await summary.innerText()).includes('第 7 行'), 'the comment moved with its line: ' + await summary.innerText()); await shot('06-summary');
	assert.equal((await asked()).length, 1);
	await summary.getByRole('textbox', { name: '补充说明（可选）' }).fill('改完后保持现有的导出不变。');
	await summary.getByRole('button', { name: '发送 3 条意见' }).click();
	await page.waitForFunction(() => document.body.innerText.split('改好了。').length > 2, null, { timeout: 40000 });
	const message = JSON.stringify((await asked())[1]).replace(/\\n/g, '\n'); await shot('07-sent');
	for (const part of ['请根据以下审阅意见修改文件', '`src/cart.js` 第 7 行', '> 7 |   return amounts.reduce', '参数名 a、b', '改动前的行号', '`src/discount.js` 原第 4 行', '折扣写成常量', '保持现有的导出不变']) assert.ok(message.includes(part), `the AI is told: ${part}`);
	assert.equal(await panel.getByText('条意见待发送').count(), 0, 'nothing is left to send');
	await files.getByText('cart.js').click(); await row('sum + amount').waitFor(); await shot('07-after');
	assert.equal(git('log', '--oneline').trim().split('\n').length, 1, 'nothing was committed'); assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'nothing was staged');

	// Committed since: the reply's card still shows what it recorded, for reading.
	git('add', '.'); git('commit', '-qm', 'second');
	await panel.getByRole('button', { name: '返回文件列表' }).click(); await panel.getByRole('button', { name: '刷新' }).click(); await panel.getByText('没有改动', { exact: true }).waitFor(); await shot('08-clean');
	await page.getByRole('button', { name: '在面板中查看全部改动' }).first().click(); await panel.getByText('已提交或撤销。').waitFor();

	// Without Git, against the conversation's first snapshot. Wide, dark.
	await settings({ 'tora.theme': 'dark' }); await open(plainProject);
	await input.fill('改一下购物车'); await input.press('Enter'); await page.getByText('改好了。').first().waitFor({ timeout: 40000 });
	await page.getByRole('button', { name: '在面板中查看全部改动' }).first().click(); await panel.getByRole('button', { name: '查看全部' }).click(); await panel.getByText('的快照相比').waitFor();
	assert.equal(await files.getByRole('listitem').count(), 2); await shot('09-plain-dark');
	await files.getByText('cart.js').click(); await comment('amounts.reduce', '换成更清楚的名字。'); await shot('10-plain-dark-lines');
	await size(1900, 1000); const handle = page.locator('[data-slot="resizable-handle"]').last(), at = await handle.boundingBox();
	await page.mouse.move(at.x + 3, at.y + 300); await page.mouse.down(); await page.mouse.move(at.x - 420, at.y + 300, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(400); await shot('11-wide-dark');
	// A review the app could not hand over comes back.
	await page.route(url => url.pathname === '/chat/', route => (route.request().method() === 'POST' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"fixture refusal"}' }) : route.fallback()));
	await panel.getByRole('button', { name: '检查并发送' }).click(); await panel.getByRole('button', { name: '发送 1 条意见' }).click(); await page.getByText('fixture refusal').first().waitFor(); await panel.getByText('1 条意见待发送').waitFor();
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	for (const [language, theme] of [['en-US', 'light'], ['zh-TW', 'dark']]) {
		await settings({ tora_language_preference: language, 'tora.theme': theme }); await page.reload(); await page.waitForTimeout(2500); if (!await panel.count()) await page.getByRole('button', { name: /^(Toggle side panels|切換右側欄)$/ }).click();
		await panel.waitFor(); await page.waitForTimeout(600); await shot(`12-${language}`); await panel.getByRole('button', { name: /Check and send|檢查並傳送/ }).click(); await shot(`13-${language}-summary`);
		assert.ok(!/review\.[a-z]/.test(await panel.innerText()), 'every text is translated');
	}
	assert.ok(chat); assert.deepEqual(errors, []);
	console.log('review panel in the real app: ok');
} catch (error) {
	if (shots) for (const window of app.windows()) await window.screenshot({ path: join(shots, 'failed.png'), timeout: 8000 }).catch(() => {});
	console.log('page errors', errors.slice(0, 5)); throw error;
} finally {
	await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
