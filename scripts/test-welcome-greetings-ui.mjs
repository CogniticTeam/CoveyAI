// 独立临时 ASAPI：新对话欢迎语在中英文、深浅色下显示，并且每次新对话都会换一句、不连续重复。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLocale } from './lib/locales.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium，请设置 TORA_CHROME_PATH');
const shots = process.env.WELCOME_SHOTS_DIR;
if (shots) mkdirSync(shots, { recursive: true });

const chatCopy = (name) => readLocale(name).chat;
const candidates = (chat, name) => {
	const salutations = ['greetingMorning', 'greetingAfternoon', 'greetingEvening', 'greetingNight']
		.map(key => chat.greetingWithName.replace('{{greeting}}', chat[key]).replace('{{name}}', name));
	const bare = ['greetingMorning', 'greetingAfternoon', 'greetingEvening', 'greetingNight'].map(key => chat[key]);
	return new Set([...salutations, ...bare, ...chat.greetingLines, ...chat.greetingMorningLines, ...chat.greetingAfternoonLines, ...chat.greetingEveningLines, ...chat.greetingNightLines]);
};

const testHome = mkdtempSync(join(tmpdir(), 'tora-welcome-ui-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function openApp(language, theme) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: language === 'zh' ? 'zh-CN' : 'en-US', deviceScaleFactor: 2 });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.context().route(url => /(^|\.)cogniticteam\.com$/.test(url.hostname), route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	const api = (path, body) => page.route(url => url.origin + url.pathname === 'https://api.cogniticteam.com' + path, route => route.fulfill(json(body)));
	await api('/auth/me', { id: 'welcome-test', username: 'Mahiro' });
	await api('/billing/subscription', { subscription: null, windows: [], remainingPercent: 0, canUseAgent: false, plans: [], extraPurchasesEnabled: false });
	await api('/tochat/quota', { enabled: false, models: [], chatRemaining: 150, remainingPercent: 100, canUseAgent: true, subscription: null, windows: [], workDailyRemaining: 1000000, workWeeklyRemaining: 10000000 });
	await api('/models', { models: [{ id: 'welcome-model', provider: 'custom', label: 'Welcome', model: 'welcome-model', baseURL: 'http://welcome-model.invalid/v1', apiKey: 'test', enabled: true, vision: null }] });
	await api('/polls/config', { enabled: false, entryVisible: false });
	await api('/account/messages', { messages: [], unread: 0 });
	await api('/account/events-ticket', { ticket: 'welcome-ticket' });
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	await page.addInitScript(({ serverUrl, language, theme }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'welcome-test-token');
		localStorage.setItem('username', 'Mahiro');
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
		localStorage.setItem('tora_language_preference', language);
		localStorage.setItem('tora.theme', theme);
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => (language === 'zh' ? 'zh-CN' : 'en-US'),
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {},
			refreshAccount: async () => {}, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
	}, { serverUrl: base, language, theme });
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
	return { page, errors };
}

const greetingText = async (page) => {
	const heading = page.locator('[data-chat-greeting]').first();
	await heading.waitFor({ state: 'visible', timeout: 20000 });
	await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-chat-greeting]')).opacity === '1');
	return (await heading.innerText()).trim();
};

try {
	for (const [language, catalog] of [['zh', 'zh'], ['en-US', 'en']]) {
		const allowed = candidates(chatCopy(catalog), 'Mahiro');
		for (const theme of ['light', 'dark']) {
			const { page, errors } = await openApp(language, theme);
			const first = await greetingText(page);
			assert.ok(allowed.has(first), `${language}/${theme} 欢迎语不在词库里：${first}`);
			assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), theme === 'dark');
			if (shots) await page.screenshot({ path: join(shots, `welcome-${language}-${theme}.png`) });
			const seen = [first];
			for (let index = 0; index < 6; index += 1) {
				await page.reload({ waitUntil: 'domcontentloaded' });
				const text = await greetingText(page);
				assert.ok(allowed.has(text), `${language}/${theme} 欢迎语不在词库里：${text}`);
				assert.notEqual(text, seen.at(-1), `${language}/${theme} 连续两次出现同一句：${text}`);
				seen.push(text);
			}
			assert.ok(new Set(seen).size >= 3, `${language}/${theme} 轮换太少：${seen.join(' | ')}`);
			assert.deepEqual(errors, []);
			console.log(`${language}/${theme}: ${seen.join(' | ')}`);
			await page.close();
		}
	}
	console.log('欢迎语中英文、深浅色显示与不重复轮换：通过');
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
