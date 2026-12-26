// The real desktop app for a walkthrough: isolated data folder, invisible window, every account request answered
// here and a stand-in model whose replies come from the test's own source. Needs packages/desktop/frontend/dist.
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');
export const shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

export function walkthrough(replySource) {
const home = mkdtempSync(join(tmpdir(), 'covey-walk-'));
const hook = join(home, 'hook.cjs');
writeFileSync(hook, `const { app, net } = require('electron');
app.on('browser-window-created', (_event, window) => { window.setOpacity(0); window.setFocusable(false); window.setIgnoreMouseEvents(true); window.show = window.showInactive; });
app.dock?.hide?.();
const made = name => ({ id: name, provider: 'custom', label: name, model: name, baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true, vision: true });
globalThis.__cloud = path => path === '/auth/me' ? { id: 7, username: 'queue', email: 'queue@fixture.invalid' } : path === '/models' ? { models: [made('model-one'), made('model-two')] } : path === '/account/messages' ? { messages: [], unread: 0 }
  : path === '/account/events-ticket' ? { ticket: 'fixture-ticket' } : path === '/tochat/quota' ? { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 } : path === '/billing/subscription' ? { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false } : path === '/polls/config' ? { enabled: false, entryVisible: false } : null;
${replySource}
const answer = (url, init) => { const u = new URL(String(url?.url || url)); if (u.hostname === 'model.fixture.invalid') return Promise.resolve(reply(init)); if (/(^|\\.)cogniticteam\\.com$/.test(u.hostname)) return Promise.resolve(Response.json(globalThis.__cloud(u.pathname) || { detail: 'not in this test' }, { status: globalThis.__cloud(u.pathname) ? 200 : 404 })); return null; };
const own = net.fetch.bind(net), plain = globalThis.fetch;
net.fetch = (url, init) => answer(url, init) || (/^https?:..127\\.0\\.0\\.1/.test(String(url)) ? own(url, init) : Promise.reject(Error('no outside request in this test')));
globalThis.fetch = (url, init) => answer(url, init) || plain(url, init);`);
const env = { ...process.env, TORA_HOME: join(home, 'tora') };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
let app, page, base;

async function open() {
	app = await _electron.launch({ executablePath: require('electron'), env, timeout: 60000,
		args: ['-r', hook, fileURLToPath(new URL('../../packages/desktop', import.meta.url)), `--user-data-dir=${join(home, 'user-data')}`, '--use-mock-keychain'] });
	page = undefined;
	for (let i = 0; i < 160 && !page; i += 1) { page = app.windows().find(item => /^http:\/\/127\.0\.0\.1:\d+\//.test(item.url())); if (!page) await new Promise(r => setTimeout(r, 250)); }
	assert.ok(page, 'the app window opened');
	page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
	await app.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), async route => {
		const body = await app.evaluate((_e, path) => globalThis.__cloud(path), new URL(route.request().url()).pathname);
		await route.fulfill({ status: body || route.request().method() === 'OPTIONS' ? 200 : 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-headers': route.request().headers()['access-control-request-headers'] || 'authorization,content-type' }, body: JSON.stringify(body || { detail: 'not in this test' }) });
	});
	await app.context().routeWebSocket(/cogniticteam\.com/, socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.waitForLoadState('load');
	base = new URL(page.url()).origin;
	await page.evaluate(async base => {
		const bridge = Object.values(window).find(value => value && typeof value === 'object' && typeof value.setToken === 'function');
		await bridge.setToken('fixture-token'); await bridge.setUsername('queue');
		for (const [key, value] of Object.entries({ server_url: base, username: 'queue', tora_language_preference: 'zh', 'tora.theme': 'light', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done',
			'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
	}, base);
}
const close = () => Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
return { open: async () => { await open(); return { app, page, base }; }, close, home, errors };
}
