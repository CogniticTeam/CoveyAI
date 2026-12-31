// Headless check and pictures of the full-screen reminders (region, age). The account service is scripted; no window, no real
// photo, no network. Needs local ports: TORA_SCREENSHOT_DIR=… node scripts/test-reminder-ui.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url), frontend = resolve(import.meta.dirname, '../packages/desktop/frontend');
const { build } = await import(join(frontend, 'node_modules/vite/dist/node/index.js'));
const { chromium } = require('playwright-core');
const shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const out = mkdtempSync(join(tmpdir(), 'covey-reminder-'));
await build({ configFile: join(frontend, 'vite.config.ts'), root: frontend, logLevel: 'error', build: { outDir: out, emptyOutDir: true, rollupOptions: { input: join(frontend, 'test-harness/reminder.html') } } });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
	const path = join(out, decodeURIComponent(new URL(req.url, 'http://x').pathname));
	if (!path.startsWith(out) || !existsSync(path)) { res.writeHead(404).end(); return; }
	res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }).end(readFileSync(path));
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/test-harness/reminder.html`;
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });
const errors = [];
async function open({ lang = 'zh', dark = false, viewport = { width: 1280, height: 820 }, still = false, first = { restricted: false } } = {}) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light', reducedMotion: still ? 'reduce' : 'no-preference' });
	const page = await context.newPage(), state = { answer: first, photo: 'review', posts: [] };
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(({ lang, dark }) => { localStorage.setItem('tora_language_preference', lang); if (dark) addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('dark')); }, { lang, dark });
	await context.route(target => !target.href.startsWith(url.slice(0, url.indexOf('/test'))) && !/^(blob|data):/.test(target.href), route => {
		const request = route.request(), path = new URL(request.url()).pathname, headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
		if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (path === '/mobile/region-access') return route.fulfill({ json: state.answer, headers });
		if (path.startsWith('/account/age-check/')) { state.posts.push({ path, body: request.postDataJSON() }); return state.photo === 'down' ? route.fulfill({ status: 503, json: {}, headers }) : route.fulfill({ json: { result: state.photo }, headers }); }
		return route.fulfill({ status: 404, json: {}, headers });
	});
	await page.goto(url); await page.locator('#draft').waitFor();
	const ask = answer => { state.answer = answer; return page.evaluate(() => dispatchEvent(new Event('online'))); };
	const at = id => page.locator(`[data-testid="reminder"][data-page="${id}"]`).waitFor({ timeout: 5000 });
	const next = () => page.locator('.reminder-actions button').last().click();
	const shot = async name => { if (!shots) return; await page.waitForTimeout(still ? 200 : 2600); await page.screenshot({ path: join(shots, name + '.png') }); };
	return { page, context, state, ask, at, next, shot };
}
const CN = { restricted: true, region: 'CN' }, ASKED = { restricted: false, region: null, ageCheck: true };
try {
	// Found at the start: the notice alone.
	let s = await open({ first: CN });
	await s.page.getByTestId('region-notice').waitFor();
	assert.equal(await s.page.getByTestId('reminder').count(), 0, 'no reminder at the start');
	await s.context.close();

	// Found during use: four pages, then the notice. Escape does not help, a restart begins again, the draft stays.
	s = await open();
	await s.page.waitForTimeout(300); await s.page.locator('#draft').fill('还没发送的草稿');
	await s.ask(CN); await s.at('region1'); await s.shot('region-1');
	for (let i = 0; i < 4; i++) await s.page.keyboard.press('Escape');
	await s.page.waitForTimeout(150);
	assert.equal(await s.page.evaluate(() => document.querySelector('.reminder').open), true, 'Escape does not close it');
	assert.equal(await s.page.evaluate(() => { document.querySelector('#draft').focus(); return document.activeElement.id; }) === 'draft', false, 'what is behind cannot be reached');
	await s.next(); await s.at('region2');
	assert.match(await s.page.locator('.reminder .sr-only').textContent(), /在中国大陆，而/); await s.shot('region-2');
	await s.next(); await s.at('region3'); await s.shot('region-3');
	await s.next(); await s.at('region4'); await s.shot('region-4');
	await s.next(); await s.page.getByTestId('reminder').waitFor({ state: 'detached' });
	await s.page.getByTestId('region-notice').waitFor(); await s.shot('region-5-notice');
	await s.ask({ restricted: false, region: null }); await s.page.waitForTimeout(300);
	assert.equal(await s.page.getByTestId('region-notice').count(), 1, 'closed until the next start');
	assert.equal(await s.page.locator('#draft').inputValue(), '还没发送的草稿');
	await s.page.reload(); await s.page.locator('#draft').waitFor(); await s.page.waitForTimeout(300);
	assert.equal(await s.page.getByTestId('region-notice').count(), 0, 'open again at the next start');
	await s.ask(CN); await s.at('region1'); await s.next(); await s.at('region2');
	await s.page.reload(); await s.at('region1'); // not skipped by a restart
	s.state.answer = { restricted: false, region: null }; await s.page.reload(); await s.page.locator('#draft').waitFor(); await s.page.waitForTimeout(400);
	assert.equal(await s.page.getByTestId('reminder').count(), 0, 'gone in a supported region');
	await s.context.close();

	// Age: the whole way with a drawing instead of a photo.
	const drawing = await (async () => { const page = await browser.newPage(); const data = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1200; const p = c.getContext('2d'); p.fillStyle = '#9ab'; p.fillRect(0, 0, 1600, 1200); p.fillStyle = '#fed'; p.arc(800, 600, 300, 0, 7); p.fill(); return c.toDataURL('image/png').split(',')[1]; }); await page.close(); return { name: 'drawing.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }; })();
	for (const [result, page] of [['cleared', 'cleared'], ['review', 'review'], ['banned', 'held'], ['retry', 'retry'], ['down', 'failed']]) {
		s = await open({ still: result !== 'cleared', dark: result === 'cleared' }); s.state.photo = result;
		await s.page.waitForTimeout(200); await s.ask(ASKED); await s.at('age1');
		const first = result === 'cleared'; if (first) await s.shot('age-1-dark');
		await s.next(); await s.at('age2'); if (first) await s.shot('age-2-dark'); await s.next(); await s.at('age3'); if (first) await s.shot('age-3-dark'); await s.next(); await s.at('consent'); if (first) await s.shot('age-4-consent-dark');
		assert.equal(s.state.posts.length, 0, 'nothing is sent before the consent');
		await s.page.locator('input[type=file]').setInputFiles(drawing); await s.at(page); await s.shot('age-5-' + page);
		assert.equal(s.state.posts[0].body.consent, '2026-12-29'); assert.match(s.state.posts[0].body.photo, /^data:image\/jpeg;base64,\/9j\//); assert.ok(s.state.posts[0].body.photo.length < 240_000);
		if (result !== 'retry') { s.state.answer = { restricted: false, region: null, ageCheck: result === 'down' }; await s.next(); await s.page.getByTestId('reminder').waitFor({ state: 'detached' }); await s.ask(s.state.answer); await s.page.waitForTimeout(200); assert.equal(await s.page.getByTestId('reminder').count(), 0); }
		else { await s.page.locator('.reminder-actions button').first().click(); await s.at('explain'); await s.page.locator('.reminder textarea').fill('我可以提供工作证明，说明我已成年。'); await s.shot('age-6-explain'); s.state.photo = 'review'; await s.next(); await s.at('review'); }
		await s.context.close();
	}

	// On hold: a way out to what stays open, and it does not come back by itself; a failed check leaves the hold.
	for (const lang of ['zh', 'zh-TW', 'en', 'ar', 'fr', 'es', 'ru']) {
		s = await open({ lang, still: true, viewport: lang === 'zh' ? undefined : { width: 390, height: 780 }, dark: lang === 'en' });
		await s.page.waitForTimeout(200); await s.ask({ ...ASKED, ageHold: true }); await s.at('age1'); await s.next(); await s.at('age2'); await s.next(); await s.at('age3');
		const fits = () => s.page.evaluate(() => [...document.querySelectorAll('.reminder-actions button')].every(node => { const box = node.getBoundingClientRect(); return box.bottom <= innerHeight && box.right <= innerWidth && box.left >= 0; }));
		assert.ok(await fits(), lang + ' age3'); assert.equal(await s.page.locator('.reminder-actions button').count(), 2); await s.next(); await s.at('consent');
		assert.ok(await fits(), lang + ' consent'); assert.equal(await s.page.locator('.reminder-actions button').count(), 3); await s.shot('hold-consent-' + lang);
		if (lang === 'zh') { s.state.photo = 'down'; await s.page.locator('input[type=file]').setInputFiles(drawing); await s.at('failed'); await s.next(); } else await s.page.locator('.reminder-actions button').first().click();
		await s.page.getByTestId('reminder').waitFor({ state: 'detached' }); await s.ask({ ...ASKED, ageHold: true }); await s.page.waitForTimeout(250);
		assert.equal(await s.page.getByTestId('reminder').count(), 0, 'read, export, plan and account can be reached');
		await s.context.close();
	}

	// Every language, narrow and wide: nothing may stick out of the page or hide the button.
	for (const lang of ['zh-HK', 'zh-TW', 'en', 'ar', 'fr', 'es', 'ru']) {
		s = await open({ lang, still: true, viewport: { width: 390, height: 780 }, dark: lang === 'en' });
		await s.page.waitForTimeout(250); await s.ask(CN);
		for (const id of ['region1', 'region2', 'region3', 'region4']) {
			await s.at(id);
			const seen = await s.page.evaluate(() => { const box = document.querySelector('.reminder-scroll'), button = document.querySelector('.reminder-actions button').getBoundingClientRect(); return { wide: box.scrollWidth - box.clientWidth, tall: box.scrollHeight - box.clientHeight, button: button.bottom <= innerHeight && button.right <= innerWidth, text: document.querySelector('.reminder .sr-only').textContent }; });
			assert.ok(seen.wide <= 0 && seen.button, `${lang} ${id} ${JSON.stringify(seen)}`); assert.ok(!/\{|reminder\./.test(seen.text), seen.text);
			if (seen.tall > 0) console.log('scrolls:', lang, id, seen.tall);
			if (['en', 'ar', 'ru'].includes(lang) && id === 'region3') await s.shot(`narrow-${lang}-3`);
			await s.next();
		}
		await s.context.close();
	}
	assert.deepEqual(errors, []);
	console.log('reminders: ok');
} finally { await browser.close(); server.close(); rmSync(out, { recursive: true, force: true }); }
