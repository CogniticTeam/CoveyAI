// Looks for text in another language: opens the pages, menus, dialogs and settings of the desktop interface in headless Chrome
// and lists every text, label and tooltip that is not in the language. Throwaway home folder; every cloud address is answered here.
//   node scripts/scan-languages.mjs <language> <full|broken> <settings|pages|chat> [names,…]
// "broken": the account service and Covey's own core refuse everything with an error in Chinese, which must never be shown.
// Names of products, models and people, code and paths are listed too when they are not in KNOWN; judge them by hand.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const [language, state, part, names = '', shots] = process.argv.slice(2), broken = state === 'broken';
const home = mkdtempSync(join(tmpdir(), 'covey-scan-')), work = join(home, 'work');
process.env.TORA_HOME = home; mkdirSync(work, { recursive: true }); writeFileSync(join(work, 'a.txt'), 'one\ntwo\nthree\n');
const KNOWN = /^(?:DeepSeek, Claude Haiku|· Free|Flash|Covey.{0,3}|Corvo|Cognitic|CogniticTeam|Mahiro|M|GitHub|Google|Apple|QQ|DeepSeek[\w .-]*|Claude[\w .-]*|Seedream[\w .-]*|OpenAI|Anthropic|ModelScope|ClawHub|SkillHub\.cn|MCP|API|Pro|Free|Chat\+|Max\+?|Ultra|user@example\.com|PDF|esc|Esc|Tab|Enter|fixture-model|Studio Mac|iPhone|Trip|a\.txt|work|start|[⌘⌥⇧⌃].*|Ctrl.*|https?:\S*|English.*|Français|Español|Русский|العربية|简体中文|繁體中文.*|French|Spanish|Arabic|Russian|Simplified Chinese|Traditional .*|MiniMax.*|Bigmodel|Alibaba Cloud|Xiaomi MIMO|SiliconFlow|OpenRouter|Kimi.*|Tencent Cloud|PPIO|Baidu.*|iFlytek Spark|Baichuan|SenseNova|xAI|Mistral AI|Groq|Together AI|Fireworks AI|Cerebras|NVIDIA NIM|Cloudflare.*|Bing|DuckDuckGo|Ecosia|Yahoo|Sogou|360 Search|TypeScript \/ JS|Rust|\S*\/\S*)$/;
const SIMPLIFIED = /[这们个为与对说还没开关闭无连网络请录额权响应试错误时间设务图档读写过发现选择输删项数内页户号动态启单传载链词种类别结构缩损坏进让从会样东两严]/;
const foreign = text => {
	if (KNOWN.test(text)) return false;
	const han = /\p{Script=Han}/u.test(text), latin = /[A-Za-z]{3,}/.test(text);
	if (language === 'zh') return latin && !han && /[a-z]{2,} [a-z]{2,}/i.test(text);
	if (/^zh/.test(language)) return SIMPLIFIED.test(text) || (latin && !han && /[a-z]{2,} [a-z]{2,}/i.test(text));
	if (language === 'ar') return han || (latin && !/\p{Script=Arabic}/u.test(text));
	if (language === 'ru') return han || (latin && !/\p{Script=Cyrillic}/u.test(text));
	return han || (language === 'en-US' ? false : /\b(?:the|your|and|with|this|not|is|are|was|for|please|could|failed)\b/i.test(text) && !/\b(?:la|el|les|des|los|una|une|tu|votre|para|pour)\b/i.test(text));
};
const model = createServer(async (request, response) => { for await (const _ of request); response.writeHead(broken ? 401 : 200, { 'content-type': 'text/event-stream' }); response.end(broken ? '{"error":{"message":"密钥无效"}}' : 'data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); });
await new Promise(done => model.listen(0, '127.0.0.1', done));
const config = JSON.stringify({ modelList: [{ id: 'fx', provider: 'custom', label: 'fixture-model', model: 'fixture-model', baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'k', enabled: true }] });
writeFileSync(join(home, 'config.json'), config);
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const server = await startASAPIServer({ port: 0 }), base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.TORA_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox', '--single-process'] });
const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, accept-language', 'access-control-allow-methods': '*' };
const now = Date.now(), at = hours => new Date(now + hours * 3600e3).toISOString();
const windows = [{ key: 'fiveHour', remainingPercent: 62, resetAt: at(3) }, { key: 'week', remainingPercent: 81, resetAt: at(90) }];
const pictureModel = (id, name, allowed) => ({ id, name, tagline: '速度快', provider: { id: 'volcengine', name: '火山引擎' }, allowed, minimumPlan: allowed ? 'pro' : 'max5', capabilities: { maxInputImages: 4, edit: true, imageToImage: true }, aspectRatios: ['auto', '1:1', '16:9'], resolutions: [{ id: '2K', default: true, usage: { multiple: 1, fiveHourPercent: 2 } }] });
const CLOUD = {
	'/auth/me': { id: 7, username: 'Mahiro', email: 'user@example.com', created_at: at(-900) },
	'/tochat/quota': { enabled: true, models: [], planId: 'pro', chatRemaining: 150, remainingPercent: 62, canUseAgent: true, windows, sharedPool: true, covey: { limit: 100, remaining: 40 } },
	'/billing/subscription': { subscription: { planId: 'pro', status: 'active', source: 'afdian', currentPeriodEnd: at(500) }, windows, remainingPercent: 62, canUseAgent: true, plans: [], extraPurchasesEnabled: false },
	'/quota/overview': { eligible: true, windows, cards: [{ id: 'c1', expires_at: now + 9e8, status: 'available' }], history: [{ id: 'h', card_id: 'c0', created_at: now - 9e7 }, { id: 'h2', card_id: null, created_at: now - 9e8 }] },
	'/models': { models: [] }, '/account/messages': { messages: [], unread: 0, nextOffset: null, translationLanguages: ['en', 'zh', 'ar', 'fr'] },
	'/mobile/devices': { devices: [{ id: 'd1', name: 'Studio Mac', platform: 'macos', updated_at: now }, { id: 'd2', name: 'iPhone', platform: 'ios', updated_at: now - 9e7 }] },
	'/account/passkeys': { passkeys: [{ id: 'p', name: 'Studio Mac', created_at: now - 9e7, last_used_at: now }] },
	'/tochat/images/v1/watermark': { visible: true, notice: { version: '1', language: 'en', title: 'T', body: 'B' } },
	'/shares': { shares: [{ id: 's', url: 'https://api.cogniticteam.com/s/s', title: 'Trip', message_count: 4, views: 2, created_at: now - 9e7 }] },
	'/tochat/images/v1/capabilities': { enabled: true, defaultModel: 'doubao-seedream-5-0-flash', models: [pictureModel('doubao-seedream-5-0-flash', 'Seedream 5.0 Flash', true), pictureModel('doubao-seedream-5-0-pro', 'Seedream 5.0 Pro', false)], transit: [], limits: { uploadBytes: 2e7, promptCharacters: 2000 } },
	'/tochat/images/v1/images': { images: [], nextCursor: null },
	'/account/deletion/capability': { appleRequired: false, revocationAvailable: true, emailRequired: true },
};
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE' }), page = await context.newPage(); page.setDefaultTimeout(9000);
page.on('pageerror', error => console.log('PAGE ERROR', error.message.slice(0, 160)));
await page.addInitScript(({ language, base }) => {
	window.toraWindow = { platform: 'darwin', isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => language, reportLanguage() {}, reportTheme() {}, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {}, refreshAccount: async () => ({ status: 'ok' }), openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.1.15' };
	if (location.origin !== base) return;
	for (const [key, value] of Object.entries({ server_url: base, tora_auth_token: 'x', username: 'Mahiro', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }), 'tora.theme': 'light' })) localStorage.setItem(key, value);
}, { language, base });
let refusing = false; const missing = new Set();
await page.route(url => url.protocol === 'https:', route => {
	const path = new URL(route.request().url()).pathname, method = route.request().method();
	if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
	if (refusing && path !== '/auth/me') return route.fulfill({ status: 500, headers, body: JSON.stringify({ detail: '服务暂时不可用', error: '服务暂时不可用', message: '服务暂时不可用' }) });
	if (method === 'GET' && CLOUD[path]) return route.fulfill({ status: 200, headers, body: JSON.stringify(CLOUD[path]) });
	missing.add(method + ' ' + path);
	return route.fulfill({ status: 404, headers, body: JSON.stringify({ detail: '未找到' }) });
});
await page.route(url => url.origin === base && !/\.(?:js|css|html|svg|png|woff2|json)$/.test(url.pathname), route => {
	const request = route.request();
	if (!refusing || request.resourceType() === 'document' || request.method() === 'GET' && /^\/(?:health|agent|sessions|config|chat)/.test(new URL(request.url()).pathname)) return route.fallback();
	return route.fulfill({ status: 409, headers, body: JSON.stringify({ detail: '操作没有成功，请重试' }) });
});
await page.routeWebSocket(url => url.protocol === 'wss:', () => {});
const seen = new Set();
const scan = async where => {
	const found = await page.evaluate(() => {
		const out = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		while (walker.nextNode()) { const text = walker.currentNode.textContent.trim(), element = walker.currentNode.parentElement; if (text && element && !element.closest('script,style,[data-shell-output],.font-code') && (element.checkVisibility() || element.closest('.sr-only'))) out.push(text); }
		for (const element of document.querySelectorAll('[aria-label],[title],[placeholder],[alt]')) for (const name of ['aria-label', 'title', 'placeholder', 'alt']) if (element.getAttribute(name)?.trim()) out.push(element.getAttribute(name).trim());
		return out;
	}).catch(() => []);
	for (const text of found) if (!seen.has(text) && foreign(text)) { seen.add(text); console.log(`${where} | ${text.slice(0, 150).replaceAll('\n', ' ⏎ ')}`); }
};
const CONTROLS = 'button:visible,[role=button]:visible,[role=tab]:visible,[role=combobox]:visible,[role=switch]:visible,summary:visible';
const LEAVE = /Выйти|Удалить|Sign out|退出登录|登出|تسجيل الخروج|Cerrar sesión|Se déconnecter|Google|Apple|GitHub/;
/** Presses everything on the page once, and everything in the dialog or menu that opens. */
async function press(where, scope = '', again = async () => {}) {
	const list = page.locator(CONTROLS.split(',').map(one => `${scope} ${one}`.trim()).join(','));
	for (let index = 0; index < Math.min(await list.count(), 45); index++) {
		const control = list.nth(index), label = await control.evaluate(node => (node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 34), null, { timeout: 500 }).catch(() => null);
		if (label === null || LEAVE.test(label)) continue;
		const from = page.url(), before = await page.locator('[role=dialog]:visible,[role=menu]:visible').count();
		await control.click({ timeout: 400 }).catch(() => {}); await page.waitForTimeout(220); await scan(`${where} › ${label}`);
		if (await page.locator('[role=dialog]:visible,[role=menu]:visible,[role=listbox]:visible').count() > before) {
			const inner = page.locator('[role=dialog]:visible').last().locator('button:visible,[role=tab]:visible,[role=combobox]:visible');
			for (let deep = 0; deep < Math.min(await inner.count().catch(() => 0), 14) && !scope.includes('dialog'); deep++) { const name = await inner.nth(deep).evaluate(node => (node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 30), null, { timeout: 300 }).catch(() => ''); if (LEAVE.test(name)) continue; await inner.nth(deep).click({ timeout: 250 }).catch(() => {}); await page.waitForTimeout(130); await scan(`${where} › ${label} › ${name}`); }
			for (let close = 0; close < 3; close++) { await page.keyboard.press('Escape'); await page.waitForTimeout(90); }
		}
		if (page.url() !== from) await go(new URL(from).pathname);
		await again();
	}
}
const go = async path => { await page.evaluate(path => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, path); await page.waitForTimeout(600); };
try {
	await page.goto(base + '/', { waitUntil: 'domcontentloaded' }); await page.getByTestId('account-menu-trigger').waitFor(); await page.waitForTimeout(1500);
	writeFileSync(join(home, 'config.json'), config); refusing = broken;
	if (part === 'settings') {
		const open = async section => { await page.evaluate(detail => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail })), section); await page.locator('[data-settings-panel]').waitFor(); await page.waitForTimeout(450); };
		for (const section of names.split(',')) { await open(section); await scan(section); await press(section, '[data-settings-panel]', async () => { if (!await page.locator('[data-settings-panel]').isVisible().catch(() => false)) await open(section); }); if (shots) await page.screenshot({ path: join(shots, `${language}-${state}-${section}.png`) }); }
	} else if (part === 'pages') for (const path of names.split(',')) { await go(path); await scan(path); await press(path, '[data-app-route-content]'); if (path === '/chat') await press(path, '[data-slot=sidebar]'); if (shots) await page.screenshot({ path: join(shots, `${language}-${state}${path.replaceAll('/', '-')}.png`) }); }
	console.log('done', part, names, [...missing].join(' '));
} catch (error) { console.log('STOPPED', error.message.slice(0, 300)); }
finally { await Promise.race([browser.close().catch(() => {}), new Promise(done => setTimeout(done, 1500))]); server.close(); model.close(); rmSync(home, { recursive: true, force: true }); process.exit(); }
