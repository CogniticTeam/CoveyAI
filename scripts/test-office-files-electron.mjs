// The real desktop app makes Word, Excel and PowerPoint files with a stand-in model: approval card, file card, preview,
// open / show in folder / save as, a changed copy of the person's own file, light and dark, three languages.
// Isolated data folder, invisible window, no real model and no account request leaves the app.
// Usage: node scripts/test-office-files-electron.mjs   (needs packages/desktop/frontend/dist)
// COVEY_OFFICE_OUT keeps the files it made; TORA_SCREENSHOT_DIR keeps screenshots.
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as samples from '../packages/core/test/fixtures/office-samples.mjs';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const home = realpathSync(mkdtempSync(join(tmpdir(), 'covey-office-'))), shots = process.env.TORA_SCREENSHOT_DIR || '', out = process.env.COVEY_OFFICE_OUT || '';
for (const folder of [shots, out]) if (folder) mkdirSync(folder, { recursive: true });
const work = join(home, 'work');
mkdirSync(work);
copyFileSync(fileURLToPath(new URL('../packages/desktop/assets/icon.png', import.meta.url)), join(work, 'logo.png'));
// The person's own contract, written by another program as far as Covey can tell.
process.env.TORA_HOME = join(home, 'other');
const { wordTool } = await import('../packages/core/src/tools/office.js');
await wordTool.execute({ action: 'create', path: '合作协议.docx', title: '合作协议', style: 'formal', content: '# 一、合作内容\n\n甲乙双方就产品推广事宜达成合作，乙方应在三十日内完成首批推广方案。\n\n# 二、费用\n\n| 项目 | 金额（元） |\n|---|---:|\n| 推广服务 | 80,000 |\n| 物料制作 | 12,000 |' }, { cwd: work });
const contract = readFileSync(join(work, '合作协议.docx'));

const call = (name, args) => ({ name, args });
const steps = {
  报告: [call('ToolSearch', { query: 'Word' }), call('Word', samples.report('logo.png')), '报告写好了：先给结论，再讲各区域情况和明年安排。'],
  表格: [call('ToolSearch', { query: 'Excel' }), call('Excel', samples.workbook), '表格做好了，毛利、毛利率和合计都是公式，改数字会自动更新。'],
  演示: [call('ToolSearch', { query: 'PowerPoint' }), call('PowerPoint', samples.deck('logo.png')), '演示文稿做好了，共 12 页。'],
  协议: [call('ToolSearch', { query: 'Word' }), call('Word', { action: 'read', path: '合作协议.docx' }), call('Word', { action: 'edit', path: '合作协议.docx', edits: [{ op: 'replace_text', find: '三十日', replace: '四十五日' }, { op: 'add_row', block: 5, values: ['培训支持', '6,000'] }] }), '改好了，另存为一份修改版，原协议没有动。'],
};
const hook = join(home, 'hook.cjs');
writeFileSync(hook, `const { app, net, shell, dialog } = require('electron');
app.on('browser-window-created', (_event, window) => { window.setOpacity(0); window.setFocusable(false); window.show = window.showInactive; });
app.dock?.hide?.();
globalThis.__system = []; globalThis.__saveTo = '';
shell.openPath = async path => { globalThis.__system.push(['open', path]); return ''; };
shell.showItemInFolder = path => { globalThis.__system.push(['reveal', path]); };
dialog.showSaveDialog = async () => ({ canceled: !globalThis.__saveTo, filePath: globalThis.__saveTo });
const model = { id: 'office', provider: 'custom', label: 'Office fixture', model: 'office-model', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true };
globalThis.__cloud = path => path === '/auth/me' ? { id: 7, username: 'office', email: 'office@fixture.invalid' } : path === '/models' ? { models: [model] } : path === '/account/messages' ? { messages: [], unread: 0 }
  : path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 } : path === '/billing/subscription' ? { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false } : path === '/polls/config' ? { enabled: false, entryVisible: false } : null;
const steps = ${JSON.stringify(steps)};
globalThis.__requests = [];
function reply(init) {
  const body = JSON.parse(String(init.body)), messages = body.messages;
  const at = messages.findLastIndex(m => m.role === 'user' && /【(报告|表格|演示|协议)】/.test(JSON.stringify(m.content)));
  const task = at >= 0 && body.tools ? /【(报告|表格|演示|协议)】/.exec(JSON.stringify(messages[at].content))[1] : '';
  const done = messages.slice(at + 1).filter(m => m.role === 'tool').length;
  const next = task ? steps[task][Math.min(done, steps[task].length - 1)] : '好的。';
  globalThis.__requests.push({ task, done, chars: String(init.body).length, tools: (body.tools || []).map(t => t.function.name), last: String(messages.at(-1).content).slice(0, 1500), args: next.args ? JSON.stringify(next.args).length : 0 });
  const delta = typeof next === 'string' ? { content: next } : { tool_calls: [{ index: 0, id: 'call_' + task.codePointAt(0) + '_' + done, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] };
  const lines = [{ choices: [{ index: 0, delta }] }, { choices: [{ index: 0, delta: {}, finish_reason: typeof next === 'string' ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }];
  return new Response(lines.map(line => 'data: ' + JSON.stringify(line) + '\\n\\n').join('') + 'data: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } });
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
		await bridge.setToken('fixture-token'); await bridge.setUsername('office');
		for (const [key, value] of Object.entries({ server_url: base, username: 'office', tora_language_preference: 'zh', 'tora.theme': 'light', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done',
			'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
	}, base);
	await page.goto(base + '/chat?new=1');
	const input = page.locator('#tour-chat-textarea');
	const trigger = page.locator('#tour-llm-select, #tour-model-selector').first();
	await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select, #tour-model-selector'); return b && !b.disabled; });
	if (!(await trigger.innerText()).includes('office-model')) {
		await trigger.click(); const picker = page.getByTestId('model-picker'); await picker.waitFor();
		await picker.getByRole('button', { name: 'office-model', exact: true }).click(); await page.keyboard.press('Escape');
	}
	const say = async words => {
		await page.waitForTimeout(1200); await input.fill(words); await page.waitForFunction(() => !document.querySelector('#tour-chat-textarea').disabled); await input.press('Enter');
		await page.waitForFunction(() => document.querySelector('#tour-chat-textarea').value === '');
	};
	await say('你好'); await page.waitForFunction(async () => (await (await fetch('/sessions/')).json()).sessions.length > 0);
	/** A conversation with the test folder, using the model chosen above. */
	const open = async mode => {
		const [agent, id] = await page.evaluate(async ({ cwd, mode }) => {
			const [first] = (await (await fetch('/sessions/')).json()).sessions;
			const made = await (await fetch('/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: first.session.agent_id ?? first.agent_id, chat_model_config: first.session.config.chat_model_config, model_source: 'custom', cwd, permission_mode: mode, workspace_mode: 'covey' }) })).json();
			return [first.session.agent_id ?? first.agent_id, made.session_id];
		}, { cwd: work, mode });
		await page.goto(`${base}/chat/${agent}/${id}`);
		return id;
	};
	const shot = (name, target = page) => (shots ? target.screenshot({ path: join(shots, `${name}.png`) }) : null);
	const card = kind => page.locator(`[data-office-file="${kind}"]`).last();
	const setting = async values => { await page.evaluate(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); }, values); await page.reload(); };
	const preview = async (kind, name, more) => {
		await card(kind).getByRole('button').first().click();
		const dialog = page.getByTestId('office-preview');
		await dialog.locator('[data-office-page], [data-office-slide], [role="tablist"]').first().waitFor();
		await page.waitForTimeout(400);
		await shot(name);
		await more?.(dialog);
		await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
	};

	// Word, asking first as in the manual mode.
	await open('default'); await say('【报告】写一份 2026 年度经营报告');
	const confirm = page.locator('[data-confirm-card]'); await confirm.waitFor();
	const asked = await confirm.innerText();
	assert.match(asked, /生成 Word 文档/); assert.match(asked, /2026年度经营报告\.docx/); assert.doesNotMatch(asked, /"action"/);
	assert.ok(!existsSync(join(work, '2026年度经营报告.docx')), 'nothing is saved before approval');
	await shot('1-word-approval');
	await confirm.getByText('仅允许一次').click();
	await card('docx').waitFor(); await page.waitForTimeout(500); await shot('2-word-card');
	assert.match(await card('docx').innerText(), /2026年度经营报告\.docx/);
	await preview('docx', '3-word-preview', async dialog => {
		assert.match(await dialog.innerText(), /华东/); assert.ok(await dialog.locator('svg[role="img"]').count() > 0, 'the chart is drawn');
		await dialog.locator('[data-office-page]').nth(2).evaluate(node => node.scrollIntoView()); await page.waitForTimeout(300); await shot('4-word-preview-body');
		await dialog.getByText('明年安排').last().evaluate(node => node.scrollIntoView()); await page.waitForTimeout(300); await shot('4b-word-preview-end');
	});
	const report = join(work, '2026年度经营报告.docx');
	await card('docx').getByRole('button', { name: '打开', exact: true }).click();
	await card('docx').getByRole('button', { name: '更多操作' }).click(); await page.waitForTimeout(250); await shot('5-card-menu');
	await page.getByRole('menuitem', { name: '在访达中显示' }).click(); await page.getByRole('menu').waitFor({ state: 'detached' }); await page.waitForTimeout(300);
	await app.evaluate((_e, path) => { globalThis.__saveTo = path; }, join(home, '另存'));
	await card('docx').getByRole('button', { name: '更多操作' }).click(); await page.waitForTimeout(400); await page.getByRole('menuitem', { name: '另存为…' }).press('Enter');
	await page.getByText('已保存“另存.docx”').waitFor();
	assert.deepEqual(await app.evaluate(() => globalThis.__system), [['open', report], ['reveal', report]]);
	assert.deepEqual(readFileSync(join(home, '另存.docx')), readFileSync(report));
	assert.deepEqual(await page.evaluate(path => window.toraWindow.officeFile('open', path), join(work, 'logo.png')), { status: 'denied' });

	await open('auto'); await say('【表格】做一份销售分析表');
	await card('xlsx').waitFor(); await page.waitForTimeout(500);
	await preview('xlsx', '6-excel-preview', async dialog => {
		await dialog.getByRole('cell', { name: '37.8%' }).click(); assert.equal(await dialog.locator('[data-office-formula]').innerText(), '=D2/B2');
		assert.match(await dialog.innerText(), /¥12,978,000\.00/);
		await dialog.locator('svg[role="img"]').first().scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('7-excel-charts');
		await dialog.getByRole('tab', { name: '测算' }).click(); await page.waitForTimeout(200); await shot('8-excel-model');
	});

	await setting({ 'tora.theme': 'dark' });
	await open('auto'); await say('【演示】做一份产品发布计划 PPT');
	await card('pptx').waitFor(); await page.waitForTimeout(500); await shot('9-ppt-card-dark');
	await preview('pptx', '10-ppt-preview-dark', async dialog => {
		assert.equal(await dialog.locator('[data-office-slide]').count(), 12);
		const over = await dialog.locator('[data-office-slide]').evaluateAll(slides => slides.flatMap((slide, i) => [...slide.firstElementChild.children].filter(node => node.scrollHeight > node.clientHeight + 3 && node.tagName === 'DIV' && node.innerText).map(node => `${i + 1}: ${node.innerText.slice(0, 20)} ${node.scrollHeight}>${node.clientHeight}`)));
		assert.deepEqual(over, [], 'no text runs out of its box when really laid out');
		if (shots) for (let i = 0; i < 12; i += 1) { const slide = dialog.locator('[data-office-slide]').nth(i); await slide.scrollIntoViewIfNeeded(); await page.waitForTimeout(60); await slide.screenshot({ path: join(shots, `slide-${String(i + 1).padStart(2, '0')}.png`) }); }
	});

	// The person's own file: read, changed, saved beside the original.
	await setting({ 'tora.theme': 'light', tora_language_preference: 'zh-TW' });
	await open('auto'); await say('【协议】把期限改成四十五日，并加一项培训费用');
	await card('docx').waitFor(); await page.waitForTimeout(500); await shot('11-edited-copy-tw');
	assert.match(await card('docx').innerText(), /合作协议（修改版）\.docx/); assert.match(await card('docx').innerText(), /預覽/);
	assert.deepEqual(readFileSync(join(work, '合作协议.docx')), contract, 'the original is untouched');
	await preview('docx', '12-edited-preview', async dialog => { assert.match(await dialog.innerText(), /四十五日/); assert.match(await dialog.innerText(), /培训支持/); });
	await setting({ tora_language_preference: 'en' }); await card('docx').waitFor(); await page.waitForTimeout(500); await shot('13-card-en');
	rmSync(join(work, '合作协议（修改版）.docx'));
	await card('docx').getByRole('button', { name: 'Open', exact: true }).click(); await page.getByText('The file was moved or deleted').waitFor();
	await card('docx').getByRole('button', { name: 'Preview', exact: true }).click(); await page.getByTestId('office-preview').getByRole('alert').waitFor(); await shot('14-missing-en');

	assert.deepEqual(readdirSync(work).filter(name => name.startsWith('.')), [], 'no temporary files are left');
	assert.deepEqual(errors, []);
	const requests = await app.evaluate(() => globalThis.__requests);
	if (out) { for (const name of ['2026年度经营报告.docx', '2026年销售分析.xlsx', '2027年产品发布计划.pptx']) copyFileSync(join(work, name), join(out, name)); writeFileSync(join(out, 'requests.json'), JSON.stringify(requests, null, 1)); }
	console.log('office files in the real app: ok', JSON.stringify(requests.filter(item => item.task).map(({ task, done, chars, args }) => [task, done, chars, args])));
} catch (error) {
	if (shots) for (const window of app.windows()) await window.screenshot({ path: join(shots, 'failed.png'), timeout: 8000 }).catch(() => {});
	console.log('page errors', errors.slice(0, 5), consoleErrors.slice(0, 6), JSON.stringify((await app.evaluate(() => globalThis.__requests).catch(() => [])).slice(-2)).slice(0, 2500)); throw error;
} finally {
	await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
