// Headless check and pictures of the New Year countdown and greeting in the real interface, with a simulated clock and a
// scripted account service. No window, no real account, no network. Build the interface first (packages/desktop/frontend/dist).
// TORA_SCREENSHOT_DIR=… node scripts/test-new-year-ui.mjs [scenario …]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const shots = process.env.TORA_SCREENSHOT_DIR || '', only = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'covey-new-year-'));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 }), base = `http://127.0.0.1:${server.address().port}`;
// One browser for each context: in --single-process mode, which some computers need, contexts disturb each other.
const browsers = [], launch = async () => { const browser = await chromium.launch({ headless: true, executablePath: process.env.TORA_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] }); browsers.push(browser); return browser; };
const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, accept-language', 'access-control-allow-methods': '*' };
const json = body => ({ status: 200, headers, body: JSON.stringify(body) }), errors = [];
const MOMENT = '[data-testid="new-year"]', ROW = '[data-testid="sidebar-new-year"]', COMPOSER = '#tour-chat-textarea';

/** `at`: what the device's clock says, as an ISO time with its offset. `real`: what the service says, when it differs. */
async function open(at, { language = 'zh', zone = 'Asia/Shanghai', dark = false, viewport = { width: 1200, height: 800 }, still = false, real, on = true, service = true, gift = true, context } = {}) {
	const time = new Date(at).getTime(), started = Date.now(), served = { ahead: 0 };
	context ??= await (await launch()).newContext({ viewport, timezoneId: zone, locale: 'en-US', deviceScaleFactor: 2, reducedMotion: still ? 'reduce' : 'no-preference' });
	const page = await context.newPage();
	page.setDefaultTimeout(12000);
	page.on('pageerror', error => errors.push(error.message));
	await page.clock.install({ time });
	await page.addInitScript(({ language, base, dark }) => {
		window.toraWindow = { platform: 'darwin', isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => language, reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {}, refreshAccount: async () => ({ status: 'ok' }), openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.2.0' };
		if (location.origin !== base) return;
		localStorage.setItem('server_url', base); localStorage.setItem('tora_auth_token', 'x'); localStorage.setItem('tora_auth_username', 'Mahiro');
		localStorage.setItem('tora:first-run:intro:v1', '1'); localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora.theme', dark ? 'dark' : 'light');
	}, { language, base, dark });
	const windows = [{ key: 'fiveHour', remainingPercent: 62, resetAt: null }, { key: 'week', remainingPercent: 81, resetAt: null }];
	const subscription = gift ? { planId: 'pro', source: 'promotion', promotionId: 'holiday-2026-pro', expiresAt: '2027-01-15T15:59:59.000Z' } : { planId: 'max5', source: 'admin', expiresAt: '2027-12-01T00:00:00.000Z' };
	await page.route(url => url.protocol === 'https:', route => {
		const url = new URL(route.request().url()), path = url.pathname;
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (path === '/mobile/content' && url.searchParams.get('platform') === 'season') return service ? route.fulfill(json({ now: new Date(real ?? at).getTime() + Date.now() - started + served.ahead, newYear2027: on })) : route.fulfill({ status: 404, headers, body: '{}' });
		if (path === '/auth/me') return route.fulfill(json({ id: 'x', username: 'Mahiro', email: 'user@example.com' }));
		if (path === '/tochat/quota') return route.fulfill(json({ enabled: true, models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', efforts: ['low', 'high', 'max'], context: 1048576, modes: ['chat', 'work', 'tocode'], input_modalities: ['text', 'image'], enabled: true, allowed: true, workAllowed: true }], planId: 'pro', remainingPercent: 62, canUseAgent: true, windows, sharedPool: true }));
		if (path === '/quota/overview') return route.fulfill(json({ subscription, windows, cards: [], history: [], remainingPercent: 62, canUseAgent: true, workAllowed: true }));
		if (path === '/models') return route.fulfill(json({ models: [] }));
		if (path === '/account/messages') return route.fulfill(json({ messages: [], unread: 0 }));
		return route.fulfill({ status: 404, headers, body: '{}' });
	});
	await page.routeWebSocket(url => url.protocol === 'wss:', () => {});
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
	await page.locator('[data-chat-greeting]').waitFor();
	const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); };
	const none = async (ms, why) => { await page.waitForTimeout(ms); assert.equal(await page.locator(MOMENT).count(), 0, why); };
	return { page, context, clock: served, shot, none, moment: page.locator(MOMENT), row: page.locator(ROW), turned: page.locator(MOMENT + '[data-turned]') };
}
const words = locator => locator.innerText().then(text => text.replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim());

const SCENARIOS = {
	async midnight() {
		const s = await open('2026-12-31T23:59:44+08:00');
		await s.row.waitFor(); await s.shot('zh-sidebar');
		assert.match(await words(s.row), /^距离 2027 年 00:\d\d$/);
		await s.moment.waitFor(); await s.page.waitForTimeout(1900); await s.shot('zh-1-last-seconds');
		await s.turned.waitFor(); for (const [i, ms] of [650, 350, 350, 350].entries()) { await s.page.waitForTimeout(ms); await s.shot(`zh-2-turn-${i + 1}`); }
		await s.page.waitForTimeout(2300); await s.shot('zh-3-greeting');
		assert.equal(await words(s.moment), 'Mahiro，新年快乐 谢谢你和 Covey 一起走过 2026。 一份新年心意：Pro 免费使用至 1月15日');
		await s.moment.waitFor({ state: 'detached', timeout: 14000 });
		assert.equal(await words(s.row), '新年快乐');
		await s.page.reload(); await s.row.waitFor(); await s.none(4000, 'once per account');
		await s.row.getByRole('button').first().click(); await s.turned.waitFor(); await s.page.keyboard.press('Escape');
		await s.moment.waitFor({ state: 'detached' });
		const other = await open('2027-01-01T00:03:00+08:00', { context: s.context }); await other.none(4000, 'not again in another window');
	},
	async later() { // opened after midnight, dark, English, a plan of one's own
		const s = await open('2027-01-02T09:00:00-05:00', { zone: 'America/New_York', language: 'en-US', dark: true, gift: false });
		await s.turned.waitFor(); await s.page.waitForTimeout(4200); await s.shot('en-dark-greeting');
		assert.equal(await words(s.moment), 'Happy New Year, Mahiro Thank you for spending part of 2026 with Covey.');
		await s.moment.click({ position: { x: 40, y: 300 } }); await s.moment.waitFor({ state: 'detached' });
		await s.none(3000, 'closed for good');
	},
	async narrow() {
		const s = await open('2026-12-31T23:59:46+03:00', { zone: 'Asia/Riyadh', language: 'ar', viewport: { width: 390, height: 780 } });
		await s.moment.waitFor(); await s.page.waitForTimeout(1500); await s.shot('ar-narrow-last-seconds');
		await s.turned.waitFor(); await s.page.waitForTimeout(4200); await s.shot('ar-narrow-greeting');
		assert.ok(await s.page.evaluate(() => document.documentElement.dir === 'rtl' && document.documentElement.scrollWidth <= innerWidth));
	},
	async still() {
		const s = await open('2027-01-01T08:00:00+08:00', { still: true, language: 'zh-TW' });
		await s.turned.waitFor(); await s.page.waitForTimeout(150); await s.shot('zh-TW-still');
		assert.ok(await s.page.evaluate(() => getComputedStyle(document.querySelector('.new-year-greeting')).opacity === '1' && !document.querySelector('.new-year').getAnimations({ subtree: true }).length), 'nothing moves');
	},
	async typing() { // long enough before the last ten seconds to be typing by then, on a slow computer too
		const s = await open('2026-12-31T23:59:30+08:00');
		// Without a model a notice takes the place of the empty composer.
		await s.page.locator(COMPOSER).evaluate(field => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'a'); field.dispatchEvent(new Event('input', { bubbles: true })); });
		await s.page.locator(COMPOSER).click();
		for (let i = 1; i < 34; i++) { await s.page.keyboard.type('a'); await s.none(1000, 'never over someone typing'); }
		await s.turned.waitFor({ timeout: 16000 }); // ten quiet seconds later
		await s.page.keyboard.type('b');
		await s.moment.waitFor({ state: 'detached' });
		assert.equal(await s.page.locator(COMPOSER).inputValue(), 'a'.repeat(34) + 'b', 'what is typed arrives');
		await s.turned.waitFor({ timeout: 16000 }); // hardly seen, so it comes once more
	},
	async busy() { // a running reply, a recording and an upload answer the same question
		const s = await open('2027-01-01T00:10:00+08:00', { service: true });
		await s.page.evaluate(() => { window.busy = true; addEventListener('tora-ui:checkpoint', event => { if (window.busy) event.detail.deny(); }); });
		await s.none(5000, 'not over a running reply');
		await s.page.evaluate(() => { window.busy = false; }); await s.turned.waitFor();
	},
	async dialog() {
		const s = await open('2026-12-31T23:59:40+08:00');
		await s.page.evaluate(() => dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'general' }))); await s.page.locator('[data-settings-panel]').waitFor();
		await s.none(26000, 'not over an open dialog');
		await s.page.keyboard.press('Escape'); await s.turned.waitFor({ timeout: 16000 });
	},
	async clocks() {
		const [slow, fast, noService, off] = await Promise.all([
			open('2026-12-31T20:00:00+08:00', { real: '2026-12-31T23:59:48+08:00' }), open('2027-01-01T03:00:00+08:00', { real: '2026-12-31T18:00:00+08:00' }),
			open('2026-12-31T23:59:50+08:00', { service: false }), open('2027-01-01T00:01:00+08:00', { on: false })]);
		await Promise.all([slow.turned.waitFor({ timeout: 20000 }), noService.turned.waitFor({ timeout: 20000 }), fast.none(6000, 'a fast clock greets nobody early'), off.none(6000, 'switched off')]);
		assert.match(await words(fast.row), /^距离 2027 年 [56]:\d\d:\d\d$/); assert.equal(await off.row.count(), 0);
	},
	async zones() {
		const instant = '2026-12-31T12:00:00Z', [east, west] = await Promise.all([open(instant, { zone: 'Pacific/Kiritimati' }), open(instant, { zone: 'Pacific/Honolulu' })]);
		await east.turned.waitFor(); // 02:00 on 1 January
		await west.row.waitFor(); assert.match(await words(west.row), /^距离 2027 年 2[12]:\d\d:\d\d$/); await west.none(500, 'still 31 December');
	},
	async sleep() {
		const s = await open('2026-12-31T22:00:00+08:00'); await s.row.waitFor();
		s.clock.ahead = 9.5 * 3600e3; await s.page.clock.fastForward('09:30:00'); await s.turned.waitFor(); assert.match(await words(s.moment), /新年快乐/);
	},
	async outside() {
		const [before, after] = await Promise.all([open('2026-12-30T20:00:00+08:00'), open('2027-01-04T00:00:30+08:00')]);
		await Promise.all([before.none(4000, 'too early'), after.none(4000, 'over')]);
		assert.equal(await before.row.count() + await after.row.count(), 0);
	},
};
let failed = 0;
try {
	const names = Object.keys(SCENARIOS).filter(name => !only.length || only.includes(name));
	// Four at a time: together they are a minute, and the pictures of a turning year need a computer that is not overloaded.
	await Promise.all([0, 1, 2, 3].map(async lane => { for (const name of names.filter((_, i) => i % 4 === lane)) await SCENARIOS[name]().then(() => console.log('ok', name), error => { failed++; console.log('FAILED', name, error.message.slice(0, 600)); }); }));
	if (errors.length) { failed++; console.log('page errors:', [...new Set(errors)].slice(0, 5)); }
} finally { await Promise.race([Promise.all(browsers.map(browser => browser.close().catch(() => {}))), new Promise(done => setTimeout(done, 2000))]); server.close(); rmSync(home, { recursive: true, force: true }); process.exit(failed ? 1 : 0); }
