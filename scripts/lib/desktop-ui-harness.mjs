// Shared harness for headless desktop UI tests: a throwaway local ASAPI server
// (its own TORA_HOME) serving the built frontend, plus headless Chrome with every
// production account route mocked. Never opens an Electron window.
// Build the frontend first: npm --prefix packages/desktop/frontend run build
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

export const shots = process.env.TORA_SCREENSHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** `desktopHarness` runs tasks the way the desktop app does; the caller supplies the model (setModelFetcher). */
export async function startHarness(name, { desktopHarness = false } = {}) {
	const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
	if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
	const home = mkdtempSync(join(tmpdir(), `covey-${name}-ui-`));
	process.env.TORA_HOME = home;
	// The data folder is fixed when core first loads. A test that imported core before this point would
	// read and overwrite the developer's real ~/.tora, so refuse to start instead.
	const { TORA_DIR } = await import('../../packages/core/src/config.js');
	if (TORA_DIR !== home) {
		rmSync(home, { recursive: true, force: true });
		throw new Error(`core was imported before startHarness(): it would use ${TORA_DIR} instead of a throwaway folder`);
	}
	const { startASAPIServer } = await import('../../packages/core/src/asapi/server.js');
	const store = await import('../../packages/core/src/asapi/store.js');
	let server = await startASAPIServer({ port: 0, desktopHarness });
	const port = server.address().port;
	const base = `http://127.0.0.1:${port}`;
	const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

	async function agent() {
		return (await (await fetch(base + '/agent/')).json()).agents[0];
	}

	/** Creates a conversation; `display` replaces its messages, `updatedAt` its recency. */
	async function seedSession({ agentId, name, display, updatedAt, config }) {
		const made = await (await fetch(base + '/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agentId }) })).json();
		const record = store.loadSessionRecord(made.session_id);
		record.config.name = name;
		record.config.naming = { auto: false };
		Object.assign(record.config, config ?? {});
		if (display) record.display = display;
		store.saveSessionRecord(record);
		if (updatedAt) {
			const saved = store.loadSessionRecord(made.session_id);
			saved.updated_at = updatedAt;
			store.saveSessionRecord(saved, { touch: false });
		}
		return made.session_id;
	}

	async function openPage({ locale = 'zh', theme = 'light', path = '/', bridge = {}, viewport = { width: 1280, height: 800 }, storage = {} } = {}) {
		const lang = locale === 'en' ? 'en-US' : 'zh-CN';
		const page = await browser.newPage({ viewport, locale: lang, deviceScaleFactor: 2 });
		await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.addInitScript(({ lang, bridgeSource }) => {
			const extra = bridgeSource ? (0, eval)(`(${bridgeSource})`)() : {};
			window.__coveyCalls = [];
			window.toraWindow = {
				platform: 'darwin',
				isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => lang,
				reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
				onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
				openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
				...extra,
			};
			window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
		}, { lang, bridgeSource: bridge && (typeof bridge === 'function' || bridge.toString !== Object.prototype.toString) ? String(bridge) : '' });
		await page.goto(base + '/', { waitUntil: 'commit' });
		await page.route(url => url.hostname === 'api.cogniticteam.com' && url.pathname === '/auth/me', route => route.fulfill(json({ id: 'ui-test', username: 'ui-test' })));
		await page.route('https://api.cogniticteam.com/billing/subscription', route => route.fulfill(json({ subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false })));
		await page.route('https://api.cogniticteam.com/tochat/quota', route => route.fulfill(json({ enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 })));
		await page.route('https://api.cogniticteam.com/models', route => route.fulfill(json({ models: [] })));
		await page.route('https://api.cogniticteam.com/polls/config', route => route.fulfill(json({ enabled: false, entryVisible: false })));
		await page.route('https://api.cogniticteam.com/account/messages', route => route.fulfill(json({ messages: [], unread: 0 })));
		await page.route('https://api.cogniticteam.com/account/events-ticket', route => route.fulfill(json({ ticket: 'ui-test-ticket' })));
		await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
		await page.evaluate(({ serverUrl, lang, theme, storage }) => {
			localStorage.setItem('server_url', serverUrl);
			localStorage.setItem('tora_auth_token', 'ui-test-token');
			localStorage.setItem('username', 'ui-test');
			localStorage.setItem('tora:first-run:intro:v1', '1');
			localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
			localStorage.setItem('tora:first-run:tour:v1', '1');
			localStorage.setItem('covey:permission-onboarding:v1', 'done');
			localStorage.setItem('tora.theme', theme);
			localStorage.setItem('tora_language_preference', lang);
			for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
		}, { serverUrl: base, lang: locale === 'en' ? 'en' : 'zh', theme, storage });
		await page.goto(base + path, { waitUntil: 'domcontentloaded' });
		return { page, errors };
	}

	async function restart() {
		server.closeAllConnections?.();
		await new Promise(resolve => server.close(resolve));
		server = await startASAPIServer({ port, desktopHarness });
	}

	async function close() {
		await browser.close();
		server.closeAllConnections?.();
		await new Promise(resolve => server.close(resolve));
		rmSync(home, { recursive: true, force: true });
	}

	return { base, browser, store, agent, seedSession, openPage, restart, close, shot: (page, file, options) => shots ? page.screenshot({ path: join(shots, file), ...options }) : null };
}

export const sessionRow = (page, name) => page.locator('[data-session-delete]').filter({ hasText: name });
