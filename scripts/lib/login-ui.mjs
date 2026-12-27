// Shared fixture for the sign-in motion tests: opens the Desktop sign-in page or the /tochat one in headless
// Chrome with every account route answered here, and walks through its screens. Nothing reaches a real server.
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const isFile = file => existsSync(file) && statSync(file).isFile();
export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function launch() {
	const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
	if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
	return chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', '--single-process', '--use-mock-keychain'] });
}

/** Account answers. `api.delay` slows every answer; `api.next[path]` replaces the next answer of one route. */
export function accountApi() {
	const calls = [];
	const profile = { token: 'fixture-token', email: 'mia@example.com', username: 'mia', createdAt: '2026-01-01T00:00:00Z' };
	const api = {
		calls, delay: 0, next: {}, passkey: 'pending', provider: 'pending', providers: { google: true, apple: true, github: true },
		answer(path, body) {
			calls.push(path);
			if (api.next[path]) { const reply = api.next[path]; delete api.next[path]; return reply; }
			const known = {
				'/auth/check': () => ({ registered: !String(body?.account).startsWith('new') }),
				'/auth/email-code': () => ({ ok: true }), '/auth/code': () => ({ ok: true }),
				'/auth/login': () => profile, '/auth/email-login': () => profile, '/auth/signup': () => profile, '/auth/register': () => profile,
				'/auth/reset-verify': () => ({ resetToken: 'fixture-reset' }), '/auth/reset-password': () => ({ ok: true }),
				'/auth/me': () => ({ id: 'ui-test', ...profile }),
				'/auth/desktop-qr/start': () => ({ deviceToken: 'fixture', qr: 'https://cogniticteam.com/fixture', code: '4821', expiresAt: Date.now() + 300000 }),
				'/auth/desktop-qr/poll': () => ({ status: 'pending' }),
				'/auth/passkeys/start': () => ({ id: 'flow', pollSecret: 'fixture', url: 'about:blank', expiresAt: Date.now() + 300000 }),
				'/auth/passkeys/poll': () => ({ status: api.passkey }),
				'/auth/web/providers': () => api.providers,
				'/auth/web/start': () => ({ id: 'a'.repeat(64), secret: 'b'.repeat(64), url: 'about:blank', expiresAt: Date.now() + 300000 }),
				'/auth/web/finish': () => ({ status: api.provider }), '/auth/web/cancel': () => ({ ok: true }),
				'/auth/federated/register': () => ({ token: 'fixture-token' }),
				'/models': () => ({ models: [] }), '/account/messages': () => ({ messages: [], unread: 0 }),
				'/polls/config': () => ({ enabled: false, entryVisible: false }),
			}[path];
			return known ? { status: 200, json: known() } : { status: 404, json: { detail: 'not in this test' } };
		},
	};
	return api;
}
const reply = async (api, route, path) => {
	let body; try { body = route.request().postDataJSON(); } catch { /* no body */ }
	const answer = api.answer(path, body);
	if (answer.offline) return route.abort();
	const delay = answer.delay ?? (path.startsWith('/auth/') ? api.delay : 0);
	if (delay) await wait(delay);
	return route.fulfill({ status: answer.status ?? 200, json: answer.json, headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
};

const serve = (route, files) => {
	const file = files.find(isFile);
	return (file ? route.fulfill({ contentType: types[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) }) : route.fulfill({ status: 404, body: '' })).catch(() => {});
};

/** Desktop, served from `dist`. `refresh` is a list of session check answers ({status, delay}); the last one repeats. */
export async function openDesktop(browser, { dist, base = 'http://covey.localhost', theme = 'light', lang = 'zh', signedIn = false, refresh = [{ status: 'ok', delay: 0 }], reduced = false, motion, viewport = { width: 1280, height: 800 }, scale = 1, video, api = accountApi() }) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
	await context.route('**/*', async route => {
		const url = new URL(route.request().url());
		if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
		if (/(^|\.)cogniticteam\.com$/.test(url.hostname)) return reply(api, route, url.pathname);
		if (url.origin !== base) return route.abort();
		const page = url.pathname === '/' ? '/index.html' : url.pathname;
		if (isFile(join(dist, page))) return serve(route, [join(dist, page)]);
		return base.includes('127.0.0.1') ? route.continue() : route.fulfill({ status: 404, json: {} });
	});
	await context.addInitScript(({ theme, lang, signedIn, refresh, motion, base }) => {
		const system = { zh: 'zh-CN', 'zh-TW': 'zh-TW', 'zh-HK': 'zh-HK', en: 'en-US' }[lang] ?? lang;
		if (!sessionStorage.getItem('ready')) {
			sessionStorage.setItem('ready', '1');
			for (const [key, value] of Object.entries({ server_url: base, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'covey:permission-onboarding:v1': 'done', 'tora:first-use-consent:v1': '{"terms":true,"privacy":true,"crossBorder":true}', 'tora.theme': theme, tora_language_preference: lang, ...(signedIn ? { tora_auth_token: 'fixture-token', username: 'mia' } : {}), ...(motion ? { 'tora.motion.mode': motion } : {}) })) localStorage.setItem(key, value);
		}
		window.open = () => null;
		window.toraWindow = {
			platform: 'darwin', isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => system, reportLanguage: () => {}, reportTheme: () => {},
			getRequiredUpdate: () => null, onRequiredUpdate: () => () => {}, openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.1.9',
			refreshAccount: async () => { const next = refresh.length > 1 ? refresh.shift() : refresh[0]; if (next.delay) await new Promise(done => setTimeout(done, next.delay)); return next; },
		};
		window.toraVoice = { status: async () => ({ installed: true }), transcribe: async () => '' };
	}, { theme, lang, signedIn, refresh, motion, base });
	const page = await context.newPage(), errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.setDefaultTimeout(10000);
	await page.goto(base + '/', { waitUntil: 'commit' });
	return { page, context, api, errors, close: () => Promise.race([context.close(), wait(2000)]) };
}

/** Web sign-in, the first screen of /chat/. `hash` is what a provider's answer adds to the address; `started` the sign-in this tab began. */
export async function openWeb(browser, { dist, hash = '', started, theme = 'light', lang = 'zh', signedIn = false, reduced = false, phone = false, viewport = phone ? { width: 393, height: 852 } : { width: 1280, height: 800 }, scale = 1, video, api = accountApi() }) {
	const origin = 'https://cogniticteam.com';
	const context = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', isMobile: phone, hasTouch: phone, ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
	await context.route('**/*', async route => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		if (url.pathname.startsWith('/tochat/api/')) return reply(api, route, url.pathname.slice('/tochat/api'.length));
		if (url.pathname.startsWith('/chat/')) return serve(route, [join(dist, url.pathname.slice('/chat'.length)), join(dist, 'index.html')].slice(0, extname(url.pathname) ? 1 : 2));
		return serve(route, [join(dist, '../../public', url.pathname), join(dist, '../../../packages/desktop/frontend/public', url.pathname)]);
	});
	await context.addInitScript(({ theme, lang, signedIn, started }) => {
		if (sessionStorage.getItem('ready')) return;
		sessionStorage.setItem('ready', '1');
		localStorage.setItem('lang', lang); localStorage.setItem('tora.theme', theme);
		if (signedIn) localStorage.setItem('tora_web_auth_token', 'fixture-token');
		if (started) sessionStorage.setItem('covey-signin-started', JSON.stringify(started));
	}, { theme, lang, signedIn, started });
	const page = await context.newPage(), errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.setDefaultTimeout(10000);
	await page.goto(origin + '/chat/' + hash, { waitUntil: 'commit' });
	return { page, context, api, errors, close: () => Promise.race([context.close(), wait(2000)]) };
}
