// Isolated desktop UI fixture (temporary data folder, local fake service): every model with thinking levels,
// DeepSeek included, can have one picked. The submenu stays open while the pointer travels to it, lines up
// with its row, works from the keyboard, fits narrow windows, and the pick reaches the model request.
// EXPECT=before only records how an older build behaves.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The data folder is set before any module that resolves it is loaded, and checked before anything runs.
const home = mkdtempSync(join(tmpdir(), 'covey-thinking-effort-'));
process.env.TORA_HOME = home;
const { TORA_DIR } = await import('../packages/core/src/config.js');
if (!TORA_DIR || realpathSync(TORA_DIR) !== realpathSync(home)) throw Error('Refusing to run: the data folder is not the temporary one');

const { chromium } = await import('playwright-core');
const { validateToChatBody } = await import('../packages/auth-worker/src/tochat.js');
const chrome = [process.env.TORA_CHROME_PATH, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path));
if (!chrome) throw Error('Chrome is required');
const before = process.env.EXPECT === 'before';
const shots = process.env.TORA_SCREENSHOT_DIR || mkdtempSync(join(tmpdir(), 'covey-thinking-shots-'));
mkdirSync(shots, { recursive: true });
const shot = (page, name) => page.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-${name}.png`) });

const token = 'isolated-account-token', sent = [];
const claude = [['claude-haiku-5-5', 'Claude Haiku 5.5', null], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 'pro'], ['claude-opus-5-6', 'Claude Opus 5.6', 'pro'], ['claude-fable-5-2', 'Claude Fable 5.2', 'max5']];
const quota = {
	enabled: true, catalogRevision: 6, remainingPercent: 100, canUseAgent: true, windows: [], subscription: { planId: 'pro', name: 'Covey', expiresAt: '2099-01-01T00:00:00Z' },
	models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', efforts: ['low', 'high', 'max'], context: 1048576, modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], enabled: true, allowed: true, minimumPlan: 'plus' }],
	modelPool: { enabled: true, eligible: true, planId: 'pro', windows: [], models: claude.map(([id, name, minimumPlan]) => ({ id, name, provider: 'anthropic', context: 1000000, maxOutput: 64000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], input_modalities: ['text', 'image'], modes: ['chat', 'work', 'tocode'], minimumPlan, free: !minimumPlan, allowed: minimumPlan !== 'max5' })) },
};
const cloud = createServer(async (req, res) => {
	const path = new URL(req.url, 'http://fixture').pathname;
	const json = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' }); res.end(JSON.stringify(data)); };
	if (req.method === 'OPTIONS') return json({});
	if (path.endsWith('/chat/completions')) {
		let raw = ''; for await (const part of req) raw += part;
		const body = JSON.parse(raw);
		if (body.model === 'deepseek-flash') try { validateToChatBody(body, 'tocode'); } catch (error) { return json({ detail: error.message }, 400); }
		if (body.tools?.length) sent.push(body);
		res.writeHead(200, { 'content-type': 'text/event-stream' });
		return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { total_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
	}
	if (path === '/auth/me') return json({ id: 'effort-fixture', username: 'effort-fixture' });
	if (path === '/models') return json({ models: modelList });
	if (path === '/tochat/quota') return json(quota);
	if (path === '/account/messages') return json({ messages: [], unread: 0 });
	if (path === '/polls/config') return json({ enabled: false, entryVisible: false });
	if (path === '/account/events-ticket') return json({}, 503);
	return json({});
});
await new Promise(resolve => cloud.listen(0, '127.0.0.1', resolve));
const cloudBase = `http://127.0.0.1:${cloud.address().port}`;
const modelList = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => ({ id: 'own-' + key, provider: 'custom', label: '自定义', model: 'own-model-' + key, baseURL: cloudBase + '/v1', apiKey: token, enabled: true }));
writeFileSync(join(home, 'config.json'), JSON.stringify({ modelList }));
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const core = await startASAPIServer({ port: 0 }), base = `http://127.0.0.1:${core.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

async function open({ lang = 'zh', locale = 'zh-CN', scheme = 'light', width = 1200, height = 800 } = {}) {
	const context = await browser.newContext({ viewport: { width, height }, locale, colorScheme: scheme, deviceScaleFactor: 2 });
	await context.route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
	await context.addInitScript(({ base, cloudBase, token, lang, locale, scheme }) => {
		for (const [key, value] of Object.entries({ server_url: base, username: 'effort-fixture', tora_auth_token: token, tora_auth_username: 'effort-fixture', tora_auth_api: cloudBase, tora_language_preference: lang, theme: scheme, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
		window.toraWindow = { isMaximized: () => false, onMaximizeChange: () => {}, reportLanguage: () => {}, reportTheme: () => {}, getSystemLocale: () => locale, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {} };
	}, { base, cloudBase, token, lang, locale, scheme });
	const page = await context.newPage(), errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.goto(base);
	const trigger = page.locator('#tour-llm-select'), picker = page.getByTestId('model-picker');
	const row = name => picker.locator('[data-model-index]').filter({ hasText: name });
	const effortRow = picker.locator('[data-menu-item][aria-haspopup="menu"]').first(), levels = page.getByTestId('reasoning-effort');
	const openMenu = async () => { await trigger.click(); await row('DeepSeek-V4.1-Flash-1214').waitFor({ timeout: 15000 }); };
	const choose = async name => { await openMenu(); await row(name).click(); await picker.waitFor({ state: 'hidden' }); await page.waitForFunction(text => { const el = document.querySelector('#tour-llm-select'); return el?.textContent.includes(text) && !el.disabled; }, name); };
	return { page, context, errors, trigger, picker, row, effortRow, levels, openMenu, choose };
}
const center = async locator => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }; };
/** A hand moving in a straight line, one small step every 12 ms. */
async function travel(page, from, to, steps = 32) {
	for (let step = 1; step <= steps; step++) { await page.mouse.move(from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps); await page.waitForTimeout(12); }
}
const names = items => items.evaluateAll(list => list.map(item => item.dataset.effort));

try {
	if (before) {
		const ui = await open();
		await ui.choose('DeepSeek-V4.1-Flash-1214'); await ui.openMenu(); await ui.effortRow.hover();
		console.log('DeepSeek levels:', await names(ui.page.getByTestId('reasoning-effort-tick')));
		await ui.page.waitForTimeout(200); await shot(ui.page, 'deepseek');
		await ui.page.keyboard.press('Escape'); await ui.choose('Claude Sonnet 5.6'); await ui.openMenu();
		const from = await center(ui.effortRow); await ui.page.mouse.move(from.x, from.y); await ui.levels.waitFor();
		const panel = await ui.levels.boundingBox(); console.log('Submenu bottom minus row bottom:', Math.round(panel.y + panel.height - from.box.y - from.box.height));
		await ui.page.waitForTimeout(200); await shot(ui.page, 'claude');
		await travel(ui.page, from, await center(ui.levels.locator('[data-effort="low"]')));
		console.log('Submenu still open after moving to "low":', await ui.levels.isVisible()); await shot(ui.page, 'claude-after-moving');
	} else {
		for (const [lang, locale, scheme] of [['zh', 'zh-CN', 'light'], ['zh', 'zh-CN', 'dark'], ['zh-TW', 'zh-TW', 'light'], ['en', 'en-US', 'dark']]) {
			const ui = await open({ lang, locale, scheme }), { page, levels, effortRow, trigger, picker } = ui;
			for (const [model, expected] of [['DeepSeek-V4.1-Flash-1214', ['off', 'low', 'high', 'max']], ['Claude Sonnet 5.6', ['low', 'medium', 'high', 'xhigh', 'max']]]) {
				await ui.choose(model);
				for (const level of expected) {
					await ui.openMenu();
					const from = await center(effortRow); await page.mouse.move(from.x, from.y); await levels.waitFor();
					assert.deepEqual(await names(page.getByTestId('reasoning-effort-tick')), expected, model);
					assert.ok((await picker.boundingBox()).y >= 0, 'the menu stays inside the window');
					const panel = await levels.boundingBox();
					assert.ok(Math.abs(panel.y + panel.height - from.box.y - from.box.height) <= 1, `${model}: the submenu's bottom lines up with its row`);
					assert.ok(panel.y >= 0 && panel.x >= 0 && panel.x + panel.width <= 1200);
					// Straight across the model rows, at a normal and at a slow pace.
					const target = await center(levels.locator(`[data-effort="${level}"]`));
					await travel(page, from, target, level === expected[0] ? 90 : 32);
					assert.equal(await levels.isVisible(), true, `${lang} ${model}: the submenu stays open on the way to ${level}`);
					assert.equal(await page.getByTestId('model-unlock').count(), 0, 'crossing a locked model shows no hint');
					if (level === expected[1]) await shot(page, `${model.split(/[- ]/)[0].toLowerCase()}-${lang}-${scheme}`);
					await page.mouse.click(target.x, target.y); await picker.waitFor({ state: 'hidden' });
					await page.waitForFunction(() => !document.querySelector('#tour-llm-select').disabled);
					await ui.openMenu(); await effortRow.hover();
					assert.equal(await levels.locator(`[data-effort="${level}"]`).getAttribute('aria-pressed'), 'true', `${model}: ${level} is kept`);
					await page.keyboard.press('Escape'); await picker.waitFor({ state: 'hidden' });
				}
			}
			assert.ok((await trigger.innerText()).includes('Claude Sonnet 5.6'));
			// Resting on a model does close it; resting on the submenu, however long, does not.
			await ui.openMenu(); await effortRow.hover(); await levels.waitFor();
			await levels.locator('[data-effort="high"]').hover(); await page.waitForTimeout(900); assert.equal(await levels.isVisible(), true);
			await effortRow.click(); await page.waitForTimeout(250); assert.equal(await levels.isVisible(), true, 'pressing the row does not close it');
			await ui.row('Claude Haiku 5.5').hover(); await levels.waitFor({ state: 'hidden' });
			// "More models" opens the same way.
			const more = picker.locator('[data-submenu-row="more"]'); await more.hover(); const list = page.getByTestId('more-models'); await list.waitFor();
			const at = await center(more), box = await list.boundingBox(); assert.ok(Math.abs(box.y + box.height - at.box.y - at.box.height) <= 1);
			if (scheme === 'light' && lang === 'zh') await shot(page, 'more-models');
			await page.keyboard.press('Escape');
			// Keyboard only.
			await ui.openMenu(); await effortRow.focus(); await page.keyboard.press('ArrowRight'); await levels.waitFor();
			assert.equal(await page.evaluate(() => document.activeElement.dataset.effort), 'max', 'the current level has the focus');
			await page.keyboard.press('ArrowLeft'); await levels.waitFor({ state: 'hidden' });
			assert.equal(await page.evaluate(() => document.activeElement.dataset.submenuRow), 'effort');
			await page.keyboard.press('Enter'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter'); await picker.waitFor({ state: 'hidden' });
			await page.waitForFunction(() => !document.querySelector('#tour-llm-select').disabled); await ui.openMenu(); await effortRow.hover();
			assert.equal(await levels.locator('[data-effort="high"]').getAttribute('aria-pressed'), 'true'); await page.keyboard.press('Escape');
			assert.deepEqual(ui.errors, []); await ui.context.close();
		}

		// The pick is what the model request carries.
		const ui = await open(), { page } = ui;
		await ui.choose('DeepSeek-V4.1-Flash-1214');
		for (const [level, effort] of [['low', 'low'], ['max', 'max'], ['high', 'high'], ['off', undefined]]) {
			await ui.openMenu(); await ui.effortRow.hover(); await ui.levels.locator(`[data-effort="${level}"]`).click(); await ui.picker.waitFor({ state: 'hidden' });
			await page.waitForFunction(() => !document.querySelector('#tour-llm-select').disabled);
			const count = sent.length;
			await page.locator('textarea,[contenteditable=true]').first().fill('hello ' + level); await page.keyboard.press('Enter');
			for (let wait = 0; sent.length === count && wait < 150; wait++) await page.waitForTimeout(100);
			const body = sent.at(-1); assert.ok(sent.length > count, 'a request was sent');
			assert.equal(body.model, 'deepseek-flash'); assert.deepEqual(body.thinking, { type: level === 'off' ? 'disabled' : 'enabled' }); assert.equal(body.reasoning_effort, effort);
			await page.waitForFunction(() => !document.querySelector('#tour-llm-select').disabled, null, { timeout: 15000 });
		}
		// A chat puts the composer at the bottom of the window.
		await ui.openMenu(); await ui.effortRow.hover(); await ui.levels.waitFor(); await page.waitForTimeout(200); await shot(page, 'in-chat'); await page.keyboard.press('Escape');
		for (const size of [{ width: 880, height: 600 }, { width: 700, height: 420 }, { width: 480, height: 640 }]) {
			await page.setViewportSize(size); await page.waitForTimeout(300); await ui.openMenu(); await ui.effortRow.click(); await ui.levels.waitFor(); await page.waitForTimeout(100);
			const side = await ui.levels.getAttribute('data-side'), menu = await ui.picker.boundingBox();
			assert.ok(menu.y >= 0 && menu.y + menu.height <= size.height, `the menu fits ${size.width}×${size.height}`);
			for (const level of ['off', 'max', 'low']) {
				const option = ui.levels.locator(`[data-effort="${level}"]`); await option.scrollIntoViewIfNeeded();
				const box = await option.boundingBox(); assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height, `${level} fits ${size.width}×${size.height}`);
				await option.hover(); await page.waitForTimeout(400); assert.equal(await ui.levels.isVisible(), true);
			}
			await shot(page, `window-${size.width}x${size.height}-${side}`);
			await ui.levels.locator('[data-effort="low"]').click(); await ui.picker.waitFor({ state: 'hidden' });
			await page.waitForFunction(() => !document.querySelector('#tour-llm-select').disabled);
		}
		assert.deepEqual(ui.errors, []); await ui.context.close();
		console.log('Thinking levels verified: DeepSeek and Claude, pointer and keyboard, zh/zh-TW/en, light/dark, narrow windows, request body.');
	}
	console.log('Screenshots:', shots);
} finally {
	await browser.close(); core.closeAllConnections?.(); cloud.closeAllConnections?.();
	await Promise.all([new Promise(resolve => core.close(resolve)), new Promise(resolve => cloud.close(resolve))]);
	rmSync(home, { recursive: true, force: true });
}
