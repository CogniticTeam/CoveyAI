// Local look at the languages: headless Chrome, a throwaway home folder, every cloud address answered here.
// node scripts/shots-languages.mjs <folder> <language,…>   writes pictures and lists text that does not fit.
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const [shots, list] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'covey-languages-'));
process.env.TORA_HOME = home;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox', '--single-process'] });
const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, accept-language', 'access-control-allow-methods': '*' };
const json = body => ({ status: 200, headers, body: JSON.stringify(body) });
const now = Date.now(), hours = n => new Date(now + n * 3600e3).toISOString();
/** Text cut off by its own box, or a control wider than the box around it. */
const tight = () => [...document.querySelectorAll('button,a,label,h1,h2,h3,p,span,[role=menuitem],[role=tab]')].filter(node => {
	if (!node.checkVisibility() || !node.textContent.trim() || node.closest('.sr-only')) return false;
	const style = getComputedStyle(node), box = node.getBoundingClientRect();
	if (box.width < 3) return false;
	const cut = style.overflowX !== 'visible' && node.scrollWidth > node.clientWidth + 1;
	const out = box.right > innerWidth + 1;
	const panel = node.closest('[data-settings-panel],[role=dialog],nav,aside')?.getBoundingClientRect();
	return cut || out || (panel && box.right > panel.right + 1);
}).map(node => node.textContent.trim().slice(0, 60)).filter((text, index, all) => all.indexOf(text) === index);
async function open(language, signedIn) {
	const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'de-DE' })).newPage();
	page.on('requestfailed', request => console.log('failed', request.url().slice(0, 120)));
	page.on('console', message => message.type() === 'error' && console.log('console', message.text().slice(0, 200)));
	page.setDefaultTimeout(9000);
	page.on('pageerror', error => console.log(language, 'ERROR', error.message));
	await page.addInitScript(({ language, base, signedIn }) => {
		window.toraWindow = { platform: 'darwin', isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => language, reportLanguage: value => { window.reported = value; }, reportTheme: () => {}, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {}, refreshAccount: async () => ({ status: 'ok' }), openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.1.14' };
		if (location.origin !== base) return;
		localStorage.setItem('server_url', base);
		if (signedIn) { localStorage.setItem('tora_auth_token', 'x'); localStorage.setItem('username', 'Mahiro'); }
		localStorage.setItem('tora:first-run:intro:v1', '1'); localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora.theme', 'light');
	}, { language, base, signedIn });
	const windows = [{ key: 'fiveHour', remainingPercent: 62, resetAt: hours(3) }, { key: 'week', remainingPercent: 81, resetAt: hours(90) }];
	await page.route(url => url.protocol === 'https:', route => {
		const path = new URL(route.request().url()).pathname;
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (path === '/auth/me') return route.fulfill(json({ id: 'x', username: 'Mahiro', email: 'user@example.com' }));
		if (path === '/tochat/quota') return route.fulfill(json({ enabled: true, models: [], planId: 'pro', chatRemaining: 150, remainingPercent: 62, canUseAgent: true, windows, sharedPool: true }));
		if (path === '/billing/subscription') return route.fulfill(json({ subscription: { planId: 'pro', status: 'active', currentPeriodEnd: hours(500) }, windows, remainingPercent: 62, canUseAgent: true, plans: [], extraPurchasesEnabled: false }));
		if (path === '/models') return route.fulfill(json({ models: [] }));
		if (path === '/account/messages') return route.fulfill(json({ messages: [], unread: 0 }));
		return route.fulfill({ status: 404, headers, body: '{}' });
	});
	await page.routeWebSocket(url => url.protocol === 'wss:', () => {});
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
	return page;
}
const report = async (page, language, name) => {
	await page.waitForTimeout(450);
	await page.screenshot({ path: join(shots, `${language}-${name}.png`) });
	const found = await page.evaluate(tight);
	if (found.length) console.log(`${language} ${name}: ${found.join(' | ')}`);
};
try {
	for (const language of list.split(',')) {
		const login = await open(language, false);
		await login.waitForTimeout(1800);
		await report(login, language, 'login');
		await login.context().close();
		const page = await open(language, true);
		await page.getByTestId('account-menu-trigger').waitFor({ state: 'visible', timeout: 8000 }).catch(async error => { await page.screenshot({ path: join(shots, 'stuck.png') }); console.log((await page.locator('body').innerText()).slice(0, 400)); throw error; });
		console.log(language, await page.evaluate(() => [document.documentElement.lang, window.reported].join(' ')));
		await page.waitForTimeout(2500);
		await report(page, language, 'home');
		await page.getByTestId('account-menu-trigger').click();
		await report(page, language, 'menu');
		await page.keyboard.press('Escape');
	
		const settings = async section => {
			await page.evaluate(detail => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail })), section);
			await page.locator('[data-settings-panel]').waitFor().catch(async error => { await page.screenshot({ path: join(shots, `${language}-stuck.png`) }); throw error; });
			await page.waitForTimeout(350);
		};
		for (const path of ['images', 'skill', 'schedule', 'mcp', 'knowledge']) {
			await page.evaluate(path => { history.pushState({}, '', '/' + path); dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, path);
			await page.waitForTimeout(700);
			await report(page, language, path);
		}
		await settings('general');
		const keys = await page.locator('[data-settings-nav]').evaluateAll(nodes => nodes.map(node => node.dataset.settingsNav));
		if (language === 'en-US') console.log(keys.join(' '));
		for (const key of keys) { await settings(key); await report(page, language, `settings-${key}`); }
		await settings('general');
		await page.locator('[data-settings-panel] button[aria-haspopup=dialog]').first().click();
		await report(page, language, 'languages');
		await page.context().close();
	}
} catch (error) { console.error(error.message.slice(0, 900)); } finally { await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, 2000))]); server.close(); rmSync(home, { recursive: true, force: true }); process.exit(); }
