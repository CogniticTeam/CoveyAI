// The real desktop app with a stand-in model: rewriting a question, answering again, moving between answers,
// branching, attachments, a turn that wrote a file, a reply in progress, old and very long conversations,
// keyboard only, light and dark, three languages. Isolated data folder, invisible window, no outside request.
// Usage: node scripts/test-message-branch-electron.mjs   (needs packages/desktop/frontend/dist)
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
const home = mkdtempSync(join(tmpdir(), 'covey-branch-')), shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const hook = join(home, 'hook.cjs');
writeFileSync(hook, `const { app, net } = require('electron');
app.on('browser-window-created', (_event, window) => { window.setOpacity(0); window.setFocusable(false); window.show = window.showInactive; });
app.dock?.hide?.();
const model = { id: 'fade', provider: 'custom', label: 'Fade fixture', model: 'fade-model', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true };
globalThis.__cloud = path => path === '/auth/me' ? { id: 7, username: 'fade', email: 'fade@fixture.invalid' } : path === '/models' ? { models: [model] } : path === '/account/messages' ? { messages: [], unread: 0 }
  : path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 } : path === '/billing/subscription' ? { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false } : path === '/polls/config' ? { enabled: false, entryVisible: false } : null;
let count = 0; globalThis.__asked = []; globalThis.__slow = 0;
function reply(init) {
  const body = JSON.parse(String(init.body)), encoder = new TextEncoder();
  const user = [...body.messages].reverse().find(m => m.role === 'user'), said = JSON.stringify(user.content);
  if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: '周末计划' }, finish_reason: 'stop' }] });
  if (!body.tools) return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '周末计划' }, finish_reason: 'stop' }] }) + '\\n\\ndata: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } });
  globalThis.__asked.push(body.messages);
  const chunks = said.includes('写进文件') && body.messages.at(-1).role !== 'tool'
    ? [{ tool_calls: [{ index: 0, id: 'call_' + (++count), type: 'function', function: { name: 'Write', arguments: JSON.stringify({ path: 'plan.md', content: '# 周末计划\\n\\n爬山' }) } }] }, null]
    : [...('这是第 ' + (++count) + ' 次生成的回答：可以去湖边散步，带上水和帽子，下午再找一家咖啡馆坐坐。').match(/.{1,6}/g).map(content => ({ content }))];
  const reason = chunks.at(-1) === null ? 'tool_calls' : 'stop'; if (chunks.at(-1) === null) chunks.pop();
  return new Response(new ReadableStream({ async start(controller) {
    let open = true; init.signal?.addEventListener('abort', () => { if (open) { open = false; try { controller.error(new DOMException('aborted', 'AbortError')); } catch {} } });
    const send = value => open && controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\\n\\n'));
    for (const delta of chunks) { if (!open) return; send({ choices: [{ index: 0, delta }] }); await new Promise(r => setTimeout(r, globalThis.__slow || 10)); }
    if (!open) return; send({ choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { prompt_tokens: 2, completion_tokens: 3 } }); controller.enqueue(encoder.encode('data: [DONE]\\n\\n')); open = false; controller.close();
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
	page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message)); page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200)); });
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

	const trigger = page.locator('#tour-llm-select, #tour-model-selector').first();
	await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select, #tour-model-selector'); return b && !b.disabled; });
	if (!(await trigger.innerText()).includes('fade-model')) {
		await trigger.click(); const picker = page.getByTestId('model-picker'); await picker.waitFor();
		await picker.getByRole('button', { name: 'fade-model', exact: true }).click(); await page.keyboard.press('Escape');
	}
	const shot = name => shots && page.screenshot({ path: join(shots, name + '.png') });
	const messages = page.locator('[data-message-delete]'), marker = page.locator('[data-branch-marker]'), nav = page.locator('[data-answer-switcher]');
	const idle = async () => { await page.waitForFunction(() => !document.querySelector('button[aria-label^="停止生成"], button[aria-label^="停止中"]') && !document.querySelector('[data-reply-fade]')); await page.waitForTimeout(250); };
	const answered = async total => { await page.waitForFunction(n => document.querySelectorAll('[data-message-delete]').length === n, total); await idle(); };
	const say = async words => { await page.waitForTimeout(500); await input.fill(words); await input.press('Enter'); await page.waitForFunction(() => document.querySelector('#tour-chat-textarea').value === ''); };
	const openMore = async at => { const row = messages.nth(at); await row.hover(); await row.getByRole('button', { name: '更多操作' }).click(); };
	// A question has its actions beside it; a reply has them in the menu at the end of its row.
	const act = async (at, action) => { const row = messages.nth(at), own = row.locator(`[data-message-action="${action}"]`); await row.hover(); if (await own.count()) return own.click(); await openMore(at); await page.locator(`[role="menu"] [data-message-action="${action}"]`).click(); };
	const textAt = at => messages.nth(at).innerText();
	const api = (method, path, body) => page.evaluate(async ([method, path, body]) => { const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return r.json(); }, [method, path, body]);
	const asked = () => app.evaluate(() => JSON.stringify(globalThis.__asked.at(-1)));
	const moved = from => page.waitForFunction(url => location.href !== url, from);

	// Answer again, in place, and back.
	await say('周末去哪里玩？'); await answered(2); await say('要带什么？'); await answered(4);
	const original = page.url(), first = await textAt(3);
	await messages.nth(3).hover(); await shot('1-actions');
	await act(3, 'regenerate'); await nav.waitFor(); await idle();
	assert.equal(page.url(), original); assert.equal(await messages.count(), 4); assert.notEqual(await textAt(3), first); assert.match(await nav.innerText(), /2\/2/);
	await shot('2-second-answer');
	await nav.getByRole('button', { name: '上一个回答' }).click(); await page.waitForFunction(() => document.querySelector('[data-answer-switcher]')?.innerText.includes('1/2'));
	const number = /第 \d+ 次/; assert.equal((await textAt(3)).match(number)[0], first.match(number)[0], 'the first answer is back');
	await page.reload(); await nav.waitFor(); assert.match(await nav.innerText(), /1\/2/);

	// The conversation goes on from the chosen answer; the other one can still be looked at.
	await say('谢谢，还有吗？'); await answered(6); assert.ok((await asked()).includes(first.match(number)[0]));
	await nav.getByRole('button', { name: '下一个回答' }).click(); await page.getByText('后面的对话基于第 1 个回答').waitFor(); await shot('3-looking');
	await nav.getByRole('button', { name: '上一个回答' }).click();

	// Rewrite a question with the keyboard only.
	await messages.nth(2).locator('[data-message-action="edit"]').focus(); await page.keyboard.press('Enter');
	const editor = page.locator('[data-message-editor] textarea'); await editor.waitFor(); await page.waitForFunction(() => document.activeElement?.closest('[data-message-editor]')); await shot('4-editing');
	await page.keyboard.press('Escape'); await editor.waitFor({ state: 'detached' }); await page.waitForFunction(() => document.activeElement?.dataset.messageAction === 'edit');
	await page.keyboard.press('Enter'); await editor.waitFor(); await editor.fill('下雨的话要带什么？'); await page.keyboard.press('Enter');
	await moved(original); await answered(4); await marker.waitFor(); assert.ok((await asked()).includes('下雨的话要带什么') && !(await asked()).includes('还有吗')); await shot('5-edited');
	await marker.getByRole('button').click(); await page.waitForURL(original); await answered(6); assert.ok((await textAt(2)).includes('要带什么？'));

	// Branch from the right-click menu, then an earlier answer again in a new conversation.
	await messages.nth(1).click({ button: 'right', position: { x: 60, y: 12 } }); await page.getByRole('menuitem', { name: '从这里分支' }).waitFor(); await shot('6-menu');
	await page.getByRole('menuitem', { name: '从这里分支' }).click(); await moved(original); await answered(2); await marker.waitFor(); await shot('7-branched');
	await page.goto(original); await answered(6); await act(1, 'regenerate'); await moved(original); await answered(2);

	// While an answer is being written: finished messages can be branched, nothing else.
	await page.goto(original); await answered(6); await app.evaluate(() => { globalThis.__slow = 700; }); await say('慢慢写'); await page.waitForFunction(() => document.querySelector('button[aria-label^="停止生成"], button[aria-label^="停止中"]'));
	assert.ok(await messages.nth(0).locator('[data-message-action="edit"]').isDisabled()); await openMore(1); assert.equal(await page.locator('[role="menu"] [data-message-action="regenerate"]').getAttribute('aria-disabled'), 'true'); await page.keyboard.press('Escape');
	const live = page.url(); await act(1, 'branch'); await moved(live); await answered(2); await app.evaluate(() => { globalThis.__slow = 0; }); await page.goto(original); await answered(8);

	// A turn that wrote a file: say plainly that it stays.
	const agentId = original.match(/chat\/([^/]+)/)[1], folder = join(home, 'work'); mkdirSync(folder);
	const source = (await api('GET', '/sessions/?agent_id=' + agentId)).sessions.find(item => original.includes(item.session.id));
	const { session_id: files } = await api('POST', '/sessions/', { agent_id: agentId, cwd: folder, permission_mode: 'bypass', chat_model_config: source.session.config.chat_model_config });
	await page.goto(base + `/chat/${agentId}/${files}`); await say('把计划写进文件'); await answered(2); assert.ok(existsSync(join(folder, 'plan.md')), 'the file was written');
	await act(1, 'regenerate'); const dialog = page.getByTestId('regenerate-dialog'); await dialog.waitFor(); await page.waitForTimeout(300); await shot('8-files-stay'); await dialog.getByRole('button', { name: '重新生成' }).click();
	await nav.waitFor(); await answered(2); await act(0, 'edit'); await page.getByText('已改动的文件不会还原').waitFor(); await shot('9-edit-after-files');
	await editor.fill('计划改成去看展'); const before = page.url(); await page.locator('[data-message-editor]').getByRole('button', { name: '发送', exact: true }).click(); await moved(before); await answered(2); await marker.getByText('已改动的文件不会还原').waitFor(); await shot('10-marker-files');

	// Attachments travel with the rewritten question.
	await page.goto(base + '/chat?new=1'); await page.waitForTimeout(800);
	const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEBgIApD5fRAAAAABJRU5ErkJggg==';
	const { session_id: pictures } = await api('POST', '/sessions/', { agent_id: agentId, chat_model_config: source.session.config.chat_model_config });
	await api('POST', '/chat/', { agent_id: agentId, session_id: pictures, input: { content: [{ type: 'data', id: 'p', name: 'a.png', source: { type: 'url', url: pixel, media_type: 'image/png' } }, { type: 'text', text: '看看这张图' }, { type: 'data', id: 'd', name: '合同.pdf', source: { type: 'url', url: 'x', media_type: 'application/pdf' }, extracted: { kind: 'pdf', text: '合同正文', meta: { pages: 2 } } }] } });
	await page.goto(base + `/chat/${agentId}/${pictures}`); await answered(2); const firstSent = await asked(); await act(0, 'edit'); await editor.waitFor(); await shot('11-attachments'); await editor.fill('换个角度看这张图'); const from = page.url(); await page.keyboard.press('Enter'); await moved(from); await answered(2);
	const sent = await asked(); assert.ok(sent.includes('合同正文') && sent.includes(pixel.slice(30)) === firstSent.includes(pixel.slice(30)) && sent.includes('换个角度看'), JSON.stringify(JSON.parse(sent).at(-1)).slice(0, 900));

	console.log('the stand-in model takes images:', firstSent.includes(pixel.slice(30)));

	// A long conversation from an old version, with no saved context for any turn.
	const old = await api('POST', '/sessions/', { agent_id: agentId, chat_model_config: source.session.config.chat_model_config });
	const path = join(home, 'tora/asapi/sessions', old.session_id + '.json'), record = JSON.parse(readFileSync(path, 'utf8')), at = '2025-06-01T08:00:00.000Z';
	record.display = Array.from({ length: 600 }, (_, i) => ({ id: 'old-' + i, name: i % 2 ? 'assistant' : 'user', role: i % 2 ? 'assistant' : 'user', metadata: {}, created_at: at, finished_at: at, content: [{ type: 'text', id: 't' + i, text: (i % 2 ? '旧回答 ' : '旧问题 ') + i + '。' + '一段比较长的文字。'.repeat(12) }] }));
	record.config.name = '很长的旧对话'; writeFileSync(path, JSON.stringify(record));
	await page.goto(base + `/chat/${agentId}/${old.session_id}`); await answered(600); let began = Date.now(); await act(599, 'regenerate'); await nav.waitFor(); await answered(600); const again = Date.now() - began;
	assert.ok((await asked()).includes('旧问题 598')); began = Date.now(); const long = page.url(); await act(300, 'branch'); await moved(long); await answered(301); const branched = Date.now() - began;

	// Dark, Traditional Chinese and English.
	for (const [language, theme] of [['zh-TW', 'dark'], ['en', 'dark'], ['en', 'light']]) {
		await page.evaluate(([language, theme]) => { localStorage.setItem('tora_language_preference', language); localStorage.setItem('tora.theme', theme); }, [language, theme]);
		await page.goto(before); await nav.waitFor(); await act(0, 'edit'); await editor.waitFor(); await page.waitForTimeout(500); await shot(`12-${language}-${theme}-edit`);
		await page.keyboard.press('Escape'); await act(1, 'regenerate'); await dialog.waitFor(); await page.waitForTimeout(300); await shot(`13-${language}-${theme}-dialog`); await page.keyboard.press('Escape');
	}
	assert.deepEqual(errors, []);
	console.log('editing, answering again and branching in the real app: ok', JSON.stringify({ longRegenerateMs: again, longBranchMs: branched }));
} catch (error) {
	if (shots) for (const window of app.windows()) await window.screenshot({ path: join(shots, 'failed.png'), timeout: 8000 }).catch(() => {});
	console.log('page errors', errors.slice(0, 5), consoleErrors.slice(0, 6)); throw error;
} finally {
	await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
