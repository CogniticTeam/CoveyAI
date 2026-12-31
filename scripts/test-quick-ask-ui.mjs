// Headless check of the quick ask page: the real local service, a scripted model, a stand-in for the main process.
// No window, no network, no global shortcut; what only a real desktop can show is in docs/desktop-quick-ask.md.
// Needs local ports, so run it outside a sandbox. Build the frontend first.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startHarness, shots } from './lib/desktop-ui-harness.mjs';
import { NATIVE_LANGUAGES as SUPPORTED } from '../packages/desktop/native-i18n.js';

const h = await startHarness('quick-ask', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { loadSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
saveConfig({ hooksEnabled: false, injectProjectContext: false, persistentShell: false, mcpServers: {}, permissionRules: [] });
const post = (path, body) => fetch(h.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.json());
const made = await post('/credential/', { data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } });
const chosen = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model' };

const ANSWER = 'It means the server **understood** the request but will not carry it out.\n\n- `401` asks you to sign in first\n- `403` says signing in will not help\n\n```js\nif (response.status === 403) showNoAccess();\n```\n\nCheck the permissions of the account, not the password.';
const LONG = Array.from({ length: 30 }, (_, i) => `${i + 1}. Point number ${i + 1} of a long answer that has to scroll inside the window.`).join('\n');
const asked = [];
setModelFetcher(async (url, init) => {
	if (!/chat\/completions/.test(url)) return Response.json({}, { status: 404 });
	const body = JSON.parse(init.body), question = JSON.stringify(body.messages.findLast(message => message.role === 'user' && !/Covey Harness/.test(JSON.stringify(message.content)))?.content);
	if (question.includes('Are you there')) throw new TypeError('fetch failed');
	if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: 'A 403 answer' }, finish_reason: 'stop' }] });
	asked.push(body);
	const encoder = new TextEncoder(), text = question.includes('A long one') ? LONG : ANSWER;
	return new Response(new ReadableStream({ async start(controller) {
		const send = value => controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
		try {
			for (let i = 0; i < text.length; i += 8) { await new Promise(done => setTimeout(done, 4)); send({ choices: [{ index: 0, delta: { content: text.slice(i, i + 8) } }] }); }
			send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 5 } });
			controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close();
		} catch { /* the reply was stopped */ }
	} }), { headers: { 'content-type': 'text/event-stream' } });
});

const opened = [];
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
async function open({ lang = 'en-US', theme = 'light', status = { status: 'ready' }, model = chosen } = {}) {
	const page = await h.browser.newPage({ viewport: { width: 680, height: 96 }, locale: lang, deviceScaleFactor: 2 });
	page.setDefaultTimeout(12_000);
	const errors = [], heights = [];
	opened.push(page);
	page.on('pageerror', error => errors.push(error.message));
	await page.route(url => url.hostname !== '127.0.0.1', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
	// The main process keeps the window between 96 and 640 high.
	await page.exposeFunction('__resize', async height => { heights.push(height); await page.setViewportSize({ width: 680, height: Math.max(96, Math.min(640, Math.round(height))) }); });
	await page.addInitScript(({ base, lang, theme, status, model, pixel }) => {
		if (location.origin !== base) return;
		localStorage.setItem('server_url', base); localStorage.setItem('username', 'tora');
		localStorage.setItem('tora.theme', theme); localStorage.setItem('tora_language_preference', lang);
		if (model) localStorage.setItem('tora-last-model:code-model', JSON.stringify(model));
		window.__calls = [];
		const call = name => (...args) => { window.__calls.push([name, ...args]); };
		window.toraWindow = { platform: 'darwin', getSystemLocale: () => lang, getAccountService: () => null, reportTheme() {} };
		window.toraAuth = { getToken: () => status.status === 'signed-out' ? null : 'fixture', getEmail: () => null, getUsername: () => 'fixture' };
		window.coveyQuickAsk = {
			offers: { selection: true, screenshot: true }, ready: call('ready'), resize: height => { void window.__resize(height); }, hide: call('hide'), check: async () => status,
			report: call('report'), openCovey: call('openCovey'), openPermission: call('openPermission'),
			selection: async () => window.__selection ?? { status: 'permission' }, screenshot: async () => ({ status: 'ok', data: pixel, mediaType: 'image/png' }),
			onShown: cb => { window.__shown = cb; return () => {}; }, onNew: cb => { window.__new = cb; return () => {}; },
		};
	}, { base: h.base, lang, theme, status, model, pixel: PIXEL });
	await page.goto(`${h.base}/quick-ask.html`);
	const input = page.locator('[data-quick-ask-input]');
	await input.waitFor({ timeout: 15_000 });
	const calls = name => page.evaluate(name => window.__calls.filter(call => call[0] === name), name);
	const shot = async name => { await page.waitForTimeout(350); if (shots) await page.screenshot({ path: join(shots, `quick-ask-${name}.png`) }); };
	return { page, input, errors, heights, calls, shot };
}
const finished = page => page.locator('.reply-actions').waitFor({ state: 'attached', timeout: 20_000 });

async function asking() {
	// Ask, read, go on in Covey.
	const first = await open();
	assert.ok((await first.calls('ready')).length, 'the page says when it can be shown');
	assert.equal(await first.page.evaluate(() => document.activeElement?.hasAttribute('data-quick-ask-input')), true, 'typing works at once');
	await first.page.locator('[data-quick-ask-model]').waitFor();
	await first.shot('empty-light');
	await first.input.fill('What does HTTP 403 mean?');

	// Enter while an input method is composing picks a candidate; it neither sends nor closes.
	const key = (name, init) => first.input.evaluate((field, { name, init }) => field.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })), { name, init });
	await first.input.evaluate(field => field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
	await key('Enter', { isComposing: true, keyCode: 229 });
	await key('Escape', { isComposing: true, keyCode: 229 });
	await first.input.evaluate(field => field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
	await key('Enter', { keyCode: 13 });
	await first.page.waitForTimeout(200);
	assert.equal(asked.some(body => JSON.stringify(body.messages).includes('HTTP 403')), false, 'nothing was sent while composing');
	assert.equal((await first.calls('hide')).length, 0, 'and the window stayed');

	await first.input.press('Enter');
	await first.page.locator('.quick-ask-answer').getByText('What does HTTP 403 mean?').waitFor();
	await first.page.waitForFunction(() => document.querySelector('.quick-ask-answer')?.textContent.includes('understood'));
	await first.shot('streaming-light');
	await finished(first.page);
	await first.shot('answer-light');
	const [, reported] = (await first.calls('report')).at(-1);
	assert.equal(reported.busy, false);
	const record = loadSessionRecord(reported.sessionId);
	assert.equal(record.config.workspace_mode, 'covey');
	assert.equal(record.display.length, 2, 'an ordinary saved conversation');
	await first.input.fill('And 404?');
	await first.input.press('Enter');
	await first.page.locator('.quick-ask-answer').getByText('And 404?').waitFor();
	assert.equal(await first.page.locator('.quick-ask-answer').getByText('What does HTTP 403 mean?').count(), 0, 'only the latest question is shown');
	await finished(first.page);
	assert.equal(loadSessionRecord(reported.sessionId).display.length, 4, 'the follow-up went to the same conversation');
	await first.page.getByRole('button', { name: 'Continue in Covey' }).click();
	assert.deepEqual((await first.calls('openCovey')).at(-1)[1].sessionId, reported.sessionId);
	await first.input.focus();
	await first.input.press('Escape');
	assert.equal((await first.calls('hide')).length, 1);

	// A long answer stops growing the window and scrolls.
	await first.page.evaluate(() => window.__new());
	await first.page.waitForFunction(() => !document.querySelector('.quick-ask-answer'));
	await first.input.fill('A long one');
	await first.input.press('Enter');
	await finished(first.page);
	await first.shot('long-light');

	// The buttons fit in every language; the main window changes it while this one is open.
	const tight = await first.page.evaluate(async languages => {
		const out = [];
		for (const language of languages) {
			localStorage.setItem('tora_language_preference', language);
			window.dispatchEvent(new StorageEvent('storage', { key: 'tora_language_preference', newValue: language }));
			for (let i = 0; i < 100 && document.documentElement.lang !== language; i++) await new Promise(done => setTimeout(done, 20));
			await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
			const row = document.querySelector('[data-quick-ask-actions]');
			if (document.documentElement.lang !== language || row.scrollWidth > row.clientWidth) out.push(`${language} ${row.scrollWidth}/${row.clientWidth}`);
		}
		return out;
	}, SUPPORTED);
	assert.deepEqual(tight, []);
	assert.ok(Math.max(...first.heights) > 640, 'the content is taller than the window may be');
	assert.deepEqual(first.errors, []);
	await first.page.close();

}

// Selected text and a picture, dark, Chinese.
async function adding() {
	const second = await open({ lang: 'zh', theme: 'dark' });
	await second.page.getByRole('button', { name: '选中的文字' }).click();
	await second.page.getByText('辅助功能').waitFor();
	await second.shot('permission-dark-zh');
	await second.page.getByRole('button', { name: '去开启' }).click();
	assert.deepEqual((await second.calls('openPermission')).at(-1), ['openPermission', 'accessibility']);
	await second.page.evaluate(() => { window.__selection = { status: 'none' }; });
	await second.page.getByRole('button', { name: '选中的文字' }).click();
	await second.page.getByText('没有读到选中的文字').waitFor();
	await second.page.evaluate(() => { window.__selection = { status: 'ok', text: 'The quick brown fox', app: 'Safari' }; });
	await second.page.getByRole('button', { name: '选中的文字' }).click();
	await second.page.locator('[data-quick-ask-file]').waitFor();
	await second.input.fill('翻译成中文');
	await second.shot('attached-dark-zh');
	await second.input.press('Enter');
	await finished(second.page);
	assert.ok(asked.some(body => JSON.stringify(body.messages).includes('The quick brown fox')), 'the selected text reached the model');
	await second.shot('answer-dark-zh');
	await second.page.getByRole('button', { name: '新问题' }).click();
	await second.page.getByRole('button', { name: '截图' }).click();
	await second.page.locator('[data-slot=attachment][data-kind=image]').waitFor();
	await second.shot('screenshot-dark-zh');
	assert.deepEqual(second.errors, []);
	await second.page.close();

}

// What stands in the way is said, with a way on.
const BLOCKS = [['signed-out', { status: { status: 'signed-out' } }], ['offline', { status: { status: 'offline' } }], ['blocked', { status: { status: 'blocked', reason: '请更新 Covey 后继续使用' } }]];
async function blocked([name, options]) {
	const page = await open({ lang: name === 'blocked' ? 'zh' : 'en-US', ...options });
	await page.page.locator('[data-quick-ask-line]').waitFor();
	await page.input.fill('Hello');
	await page.input.press('Enter');
	await page.shot(name);
	await page.page.locator('[data-quick-ask-line] button').click();
	assert.equal((await page.calls('openCovey')).length, 1);
	await page.page.close();
}

async function losingTheNetwork() {
	const lost = await open({ theme: 'dark' });
	await lost.input.fill('Are you there?');
	await lost.input.press('Enter');
	await lost.page.locator('[role=alert]').waitFor({ timeout: 30_000 });
	await lost.shot('network-lost-dark');
}

try {
	await Promise.all([asking(), adding(), ...BLOCKS.map(blocked), losingTheNetwork()]);
	console.log('quick ask: ok');
} catch (error) {
	if (shots) for (const [index, page] of opened.entries()) if (!page.isClosed()) {
		await page.screenshot({ path: join(shots, `quick-ask-failed-${index}.png`) }).catch(() => {});
		console.log(index, (await page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 600));
	}
	throw error;
} finally { await h.close(); }
