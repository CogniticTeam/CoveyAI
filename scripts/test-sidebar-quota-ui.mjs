// The allowance ring at the end of the sidebar's account row, on mock data only: every plan, untouched /
// almost used up / used up, offline, failed reads, reset cards, keyboard, narrow windows, long names,
// light and dark, three languages. No model calls, no Covey service, no Electron window.
// Run outside the sandbox (local port, Chrome): node scripts/test-sidebar-quota-ui.mjs
// TORA_SCREENSHOT_DIR keeps screenshots; TORA_UI_TEST_BUILD points at a built dist.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path));
if (!chrome) throw Error('Chrome is required');
const build = process.env.TORA_UI_TEST_BUILD || resolve(import.meta.dirname, '../packages/desktop/frontend/dist');
const shots = process.env.TORA_SCREENSHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'covey-sidebar-quota-ui-'));
process.env.TORA_HOME = home; // before the core is imported
const cloud = 'https://cloud.fixture.invalid';
const hours = value => new Date(Date.now() + value * 3600_000).toISOString();

/** `left` is what remains in the 5-hour and 7-day windows. */
function overview({ plan = null, left = [100, 100], cards = [] } = {}) {
	return {
		sharedPool: true, workAllowed: true, canUseAgent: Math.min(...left) > 0, remainingPercent: Math.min(...left),
		subscription: plan ? { planId: plan, name: plan, expiresAt: '2099-01-01T00:00:00Z' } : null,
		windows: [
			{ key: 'fiveHour', remainingPercent: left[0], resetAt: left[0] < 100 ? hours(0.05) : null },
			{ key: 'week', remainingPercent: left[1], resetAt: left[1] < 100 ? hours(140) : null },
		],
		availableCards: cards.length, cards, history: [], serverTime: Date.now(),
	};
}
const card = (id, days) => ({ id: id.repeat(32), issued_at: 0, expires_at: Date.now() + days * 86400_000, status: 'available' });

const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
let core, browser;
const results = [];

async function open({ quota = overview(), language = 'zh', theme = 'light', name = 'Mahiro', viewport = { width: 1280, height: 800 }, status = 200, settled = status === 200 } = {}) {
	const base = 'http://127.0.0.1:' + core.address().port;
	const context = await browser.newContext({ locale: language === 'en' ? 'en-US' : 'zh-CN', viewport, reducedMotion: 'reduce', deviceScaleFactor: shots ? 2 : 1 });
	const state = { quota, status, hits: 0, used: [], cardError: null };
	await context.addInitScript(({ base, cloud, language, theme, name }) => {
		for (const [key, value] of Object.entries({
			server_url: base, username: name, tora_auth_token: 'fixture', tora_auth_username: name, tora_auth_email: 'quota@fixture.invalid',
			tora_auth_api: cloud, tora_language_preference: language, theme, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1',
			'tora:first-run:permissions:v1': '1', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }),
		})) localStorage.setItem(key, value);
		window.toraWindow = { isMaximized: () => false, onMaximizeChange: () => () => {}, reportLanguage: () => {}, reportTheme: () => {}, getSystemLocale: () => language, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {} };
	}, { base, cloud, language, theme, name });
	const page = await context.newPage();
	page.setDefaultTimeout(10000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
	await page.route(url => url.hostname !== '127.0.0.1', async route => {
		const request = route.request(), path = new URL(request.url()).pathname;
		const json = (body, code = 200) => route.fulfill({ status: code, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
		if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
		if (path === '/auth/me') return json({ id: 7, username: name, email: 'quota@fixture.invalid', subscription: state.quota.subscription && { planId: state.quota.subscription.planId, source: 'app-store', expiresAt: state.quota.subscription.expiresAt } });
		if (path === '/quota/overview') { state.hits++; return state.status === 200 ? json(state.quota) : json({}, state.status); }
		if (path === '/quota/cards/use') {
			if (state.cardError) return json({ code: state.cardError }, 409);
			state.used.push(JSON.parse(request.postData()).cardId);
			state.quota = { ...overview({ plan: state.quota.subscription?.planId }), cards: [] };
			return json({ ok: true });
		}
		if (path === '/tochat/quota') return json({ ...state.quota, enabled: true, catalogRevision: 1, models: [] });
		if (path === '/models') return json({ models: [] });
		if (path === '/account/messages') return json({ messages: [], unread: 0 });
		return json({}, 404);
	});
	await page.goto(base);
	const ring = page.getByTestId('sidebar-quota'), panel = page.getByTestId('sidebar-quota-panel');
	await ring.waitFor();
	if (settled) await page.waitForFunction(() => document.querySelector('[data-testid=sidebar-quota]').dataset.level !== 'unknown');
	await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
	const shot = async (file, clip) => { if (shots) await page.screenshot({ path: join(shots, file + '.png'), ...(clip ? { clip } : {}) }); };
	return { page, context, state, ring, panel, errors, shot, account: page.getByTestId('account-menu-trigger') };
}

async function check(name, options, run) {
	const view = await open(options);
	const report = (...result) => { results.push(result); console.log(result[0], name, result[2] ? '\n   ' + result[2] : ''); };
	try { await run(view); assert.deepEqual(view.errors, []); report('✓', name); }
	catch (error) { report('✗', name, error.message); if (shots) await view.shot('failed-' + results.length); }
	finally { await view.context.close(); }
}
const corner = { x: 0, y: 440, width: 460, height: 360 };

try {
	core = await startASAPIServer({ port: 0, uiResources: () => ({ activeDirectory: build }) });
	browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });

	for (const [plan, label] of [[null, 'Free'], ['plus', 'Chat+'], ['pro', 'Pro'], ['max5', 'Max'], ['max20', 'Max+'], ['ultra', 'Ultra']]) {
		await check(`plan ${label}: name, ring and panel`, { quota: overview({ plan, left: [96, 99] }) }, async ({ page, ring, panel, shot }) => {
			assert.ok((await page.getByTestId('account-plan').innerText()).includes(label));
			assert.equal(await ring.getAttribute('data-percent'), '96');
			assert.equal(await ring.getAttribute('aria-label'), '5 小时额度剩余 96%');
			await ring.click();
			const text = await panel.innerText();
			assert.ok(text.includes('额度 · ' + label) && text.includes('剩余 96%') && text.includes('7 天额度') && text.includes('剩余 99%'), text);
			assert.doesNotMatch(text, /credits|重置卡/i);
			assert.equal(await panel.locator('progress').count(), 2);
			if (plan === 'max5') await shot('zh-light-normal', corner);
		});
	}
	await check('untouched: full ring, no return time', {}, async ({ ring, panel }) => {
		assert.equal(await ring.getAttribute('data-percent'), '100');
		await ring.click();
		assert.ok(!(await panel.innerText()).includes('恢复'));
	});
	await check('almost used up: tightest window, in words', { quota: overview({ plan: 'pro', left: [70, 8.6] }) }, async ({ ring, panel, shot }) => {
		assert.equal(await ring.getAttribute('data-level'), 'low');
		assert.equal(await ring.getAttribute('aria-label'), '7 天额度剩余 8%，即将用完');
		await ring.click();
		assert.ok((await panel.innerText()).includes('即将用完'));
		await shot('zh-light-low', corner);
	});
	await check('used up: mark in the ring, in words', { quota: overview({ plan: 'pro', left: [0, 40] }), theme: 'dark' }, async ({ ring, panel, shot }) => {
		assert.equal(await ring.getAttribute('data-level'), 'empty');
		assert.equal(await ring.locator('path').count(), 1);
		await ring.click();
		assert.ok((await panel.innerText()).includes('已用完'));
		await shot('zh-dark-empty', corner);
	});
	await check('no allowance: a dashed ring and the reason', { quota: { ...overview(), windows: [], sharedPool: false, workAllowed: false }, settled: false }, async ({ page, ring, panel }) => {
		await page.getByTestId('account-plan').waitFor();
		assert.equal(await ring.getAttribute('data-level'), 'unknown');
		await ring.click();
		assert.equal(await panel.locator('progress').count(), 0);
		assert.ok((await panel.innerText()).includes('Pro 或更高档位'));
	});
	await check('first read fails: no invented number, retry works', { status: 503, quota: overview({ plan: 'pro', left: [50, 60] }) }, async ({ ring, panel, state, page }) => {
		await page.waitForTimeout(1600); // one automatic retry
		assert.equal(await ring.getAttribute('data-level'), 'unknown');
		await ring.click();
		await panel.getByText('暂时无法读取最新额度').waitFor();
		state.status = 200;
		await panel.getByRole('button', { name: '刷新额度' }).click();
		await page.waitForFunction(() => document.querySelector('[data-testid=sidebar-quota]').dataset.percent === '50');
	});
	await check('offline keeps the last reading and says so', { quota: overview({ plan: 'pro', left: [50, 60] }) }, async ({ ring, panel, context, shot }) => {
		await context.setOffline(true);
		await ring.click();
		assert.equal(await ring.getAttribute('data-stale'), 'true');
		assert.match(await panel.innerText(), /当前离线，显示的是 .+ 的额度/);
		assert.equal(await panel.getByRole('button', { name: '刷新额度' }).count(), 0);
		await shot('zh-light-offline', corner);
	});
	await check('account menu and ring stay apart; Esc, outside click and focus', { quota: overview({ plan: 'pro', left: [50, 60] }) }, async ({ page, ring, panel, account }) => {
		await account.click();
		await page.getByRole('menu').waitFor();
		assert.equal(await panel.count(), 0);
		await page.keyboard.press('Escape');
		await page.getByRole('menu').waitFor({ state: 'detached' });
		await page.keyboard.press('Tab'); // from the account button to the ring
		assert.equal(await page.evaluate(() => document.activeElement.dataset.testid), 'sidebar-quota');
		await page.keyboard.press('Enter');
		await panel.waitFor();
		assert.equal(await page.getByRole('menu').count(), 0);
		await page.keyboard.press('Escape');
		await panel.waitFor({ state: 'detached' });
		assert.equal(await page.evaluate(() => document.activeElement.dataset.testid), 'sidebar-quota');
		await ring.click(); await panel.waitFor();
		await page.mouse.click(900, 200);
		await panel.waitFor({ state: 'detached' });
		await ring.click(); await panel.waitFor();
		await ring.click(); await panel.waitFor({ state: 'detached' });
	});
	await check('view all opens the quota page and returns focus to the ring', { quota: overview({ plan: 'pro', left: [50, 60] }) }, async ({ page, ring, panel }) => {
		await ring.click();
		await page.getByTestId('sidebar-quota-view-all').click();
		const quotaPage = page.getByTestId('quota-page');
		await quotaPage.getByText('剩余 50%').waitFor(); // the same number, read the same way
		assert.equal(await panel.count(), 0);
		await page.keyboard.press('Escape');
		await quotaPage.waitFor({ state: 'detached' });
		await page.waitForFunction(() => document.activeElement?.dataset.testid === 'sidebar-quota');
	});
	await check('spending refreshes the ring; a closed panel does not poll', { quota: overview({ plan: 'pro', left: [50, 60] }) }, async ({ page, state }) => {
		state.quota = overview({ plan: 'pro', left: [44, 60] });
		await page.evaluate(() => window.dispatchEvent(new Event('tora-quota-changed')));
		await page.waitForFunction(() => document.querySelector('[data-testid=sidebar-quota]').dataset.percent === '44');
		await page.waitForTimeout(1500);
		const before = state.hits;
		await page.waitForTimeout(31000); // longer than an open page's 30-second poll
		assert.equal(state.hits, before);
	});
	await check('reset card: soonest first, confirmed, then used once', { quota: overview({ plan: 'pro', left: [0, 30], cards: [card('b', 9), card('a', 2)] }) }, async ({ page, state, ring, panel, shot }) => {
		await ring.click();
		assert.ok((await page.getByTestId('sidebar-quota-card').innerText()).includes('× 2'));
		await shot('zh-light-card', corner);
		await panel.getByRole('button', { name: '使用重置卡' }).click();
		const dialog = page.getByRole('dialog', { name: '使用重置卡' });
		await dialog.waitFor();
		assert.deepEqual(state.used, []);
		await dialog.getByRole('button', { name: '取消' }).click();
		await dialog.waitFor({ state: 'detached' });
		assert.deepEqual(state.used, []);
		await ring.click();
		await panel.getByRole('button', { name: '使用重置卡' }).click();
		await dialog.getByRole('button', { name: '确认使用' }).click();
		await page.getByText('额度已重置').waitFor();
		assert.deepEqual(state.used, ['a'.repeat(32)]);
		await page.waitForFunction(() => document.querySelector('[data-testid=sidebar-quota]').dataset.percent === '100');
	});
	await check('quota page still uses reset cards; a refusal is explained', { quota: overview({ plan: 'pro', left: [10, 30], cards: [card('c', 2)] }) }, async ({ page, state, ring }) => {
		state.cardError = 'busy';
		await ring.click();
		await page.getByTestId('sidebar-quota-view-all').click();
		const quotaPage = page.getByTestId('quota-page');
		await quotaPage.getByRole('button', { name: '使用重置卡' }).click();
		await page.getByRole('button', { name: '确认使用' }).click();
		await quotaPage.getByRole('alert').getByText('请先结束正在运行的官方模型任务').waitFor();
	});
	for (const [language, theme, title] of [['zh', 'dark', '额度'], ['zh-TW', 'light', '額度'], ['zh-TW', 'dark', '額度'], ['en', 'light', 'Allowance'], ['en', 'dark', 'Allowance']]) {
		await check(`${language} ${theme}, long name, narrow window`, { language, theme, name: 'Bartholomew-Featherstonehaugh-de-la-Montagne', viewport: { width: 820, height: 600 }, quota: overview({ plan: 'max5', left: [96, 12], cards: [card('a', 2)] }) }, async ({ page, ring, panel, account, shot }) => {
			await ring.click();
			assert.ok((await panel.innerText()).includes(title));
			await page.waitForFunction(() => document.querySelector('[data-testid=sidebar-quota-panel]').getBoundingClientRect().top >= 0);
			const box = await ring.boundingBox(), button = await account.boundingBox(), sidebar = await page.locator('[data-sidebar=footer]').boundingBox(), sheet = await panel.boundingBox();
			assert.ok(box.width >= 32 && box.x + box.width <= sidebar.x + sidebar.width, 'the ring keeps its place');
			assert.ok(button.x + button.width <= box.x + 1, 'the name gives way');
			assert.ok(sheet.x >= 0 && sheet.x + sheet.width <= 820 && sheet.y >= 0, 'the panel stays in the window');
			for (const key of ['fiveHour', 'week']) assert.ok((await page.locator(`div[data-testid=sidebar-quota-${key}] > div`).first().boundingBox()).height < 24, `${key} fits on one line`);
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
			await shot(`${language}-${theme}-long-narrow`);
		});
	}
} finally {
	// Closing never decides the result: a browser that will not quit is left to the process exit below.
	const patience = new Promise(done => setTimeout(done, 5000));
	await Promise.race([browser?.close(), patience]);
	if (core) await Promise.race([new Promise(done => { core.closeAllConnections?.(); core.close(done); }), patience]);
	rmSync(home, { recursive: true, force: true });
}
const failed = results.filter(([mark]) => mark === '✗').length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
