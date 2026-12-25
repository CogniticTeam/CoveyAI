// 电脑控制权限的界面：引导小窗的每种状态、对话里的权限卡、设置里的「操作电脑」。
// 小窗用真实的 createPermissionGuide 产生状态，再在无头 Chrome 里渲染同一份 HTML；权限状态全部是模拟的，
// 不读也不改这台 Mac 的系统权限。真实的系统设置流程只能手动验证，见 docs/desktop-permissions.md。
// 需要先构建前端；需在沙箱外运行（本地端口）。截图目录：TORA_SCREENSHOT_DIR。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCESS_STEPS, HELPER_APP } from '../packages/desktop/computer-access.js';
import { GUIDE_HEIGHT, GUIDE_WIDTH, createPermissionGuide } from '../packages/desktop/computer-permission-guide.js';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const PANES = {
	classic: {
		zh: { mode: 'classic', accessibility: '辅助功能', screen: '录屏与系统录音', master: '' },
		'zh-TW': { mode: 'classic', accessibility: '輔助使用', screen: '螢幕與系統錄音', master: '' },
		en: { mode: 'classic', accessibility: 'Accessibility', screen: 'Screen & System Audio Recording', master: '' },
	},
	override: { mode: 'override', accessibility: 'System & App Protection Override', screen: '录屏与系统录音', master: 'Control Your Entire Mac and All Apps' },
};
const access = (accessibility, screen, { panes = PANES.classic.zh, waiting = [] } = {}) => {
	const states = { accessibility, screen };
	const steps = ACCESS_STEPS.map(id => ({ id, state: states[id] }));
	return { available: true, app: HELPER_APP, steps, ready: steps.every(s => s.state === 'granted'), current: steps.find(s => s.state !== 'granted')?.id ?? null, panes, waiting };
};

const h = await startHarness('computer-access');
const guideDir = new URL('../packages/desktop/assets/computer-permission-guide/', import.meta.url);
const icon = `data:image/png;base64,${readFileSync(new URL('../packages/desktop/frontend/public/icon.png', import.meta.url)).toString('base64')}`;

/** 真实的引导逻辑 + 假窗口：返回当前发给小窗的状态。 */
async function guideAt({ state, language, dark, opened = false, settingsOk = true, stuck = false, act }) {
	let sent = null;
	const webContents = { on() {}, once(_e, fn) { fn(); }, setWindowOpenHandler() {}, send: (_c, value) => { sent = value; } };
	class FakeWindow {
		webContents = webContents; visible = false;
		isDestroyed() { return false; } isVisible() { return this.visible; } show() { this.visible = true; } moveTop() {}
		setAlwaysOnTop() {} setPosition() {} getPosition() { return [0, 0]; } setBounds() {} on() {} loadFile() { return Promise.resolve(); } close() {}
	}
	const realSetTimeout = globalThis.setTimeout;
	const guide = createPermissionGuide({
		BrowserWindow: FakeWindow, screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
		getAppIcon: () => ({ isEmpty: () => false, toDataURL: () => icon }), helper: () => ({ call: async () => ({ windows: [] }) }),
		helperAppPath: `/Applications/Covey.app/Contents/Helpers/${HELPER_APP}.app`, getLanguage: () => language, isDark: () => dark,
		access: { snapshot: () => state, refresh: async () => state, subscribe: () => () => {}, hold: () => () => {}, open: async () => settingsOk, restart: async () => {}, postpone() {} },
	});
	try {
		// 「等了很久」用立刻触发的计时器模拟。
		if (stuck) globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms > 20000 ? 0 : ms, ...rest);
		await guide.open();
		if (opened) await guide.act(webContents, { type: 'open-settings' });
		if (act) await guide.act(webContents, { type: act });
		if (stuck) await new Promise(resolve => realSetTimeout(resolve, 20));
	} finally { globalThis.setTimeout = realSetTimeout; guide.close(); }
	return sent;
}

const GUIDE_CASES = {
	step1: { s: ['missing', 'missing'] },
	waiting: { s: ['missing', 'missing'], opened: true },
	reopened: { s: ['waiting', 'missing'] },
	stuck: { s: ['missing', 'missing'], opened: true, stuck: true },
	step2: { s: ['granted', 'missing'] },
	revoked: { s: ['revoked', 'granted'] },
	'wrong-app': { s: ['wrongApp', 'missing'], opened: true },
	restarting: { s: ['granted', 'restarting'], opened: true },
	restart: { s: ['granted', 'restart'], opened: true },
	unavailable: { s: ['unavailable', 'unavailable'] },
	'settings-failed': { s: ['missing', 'missing'], opened: true, settingsOk: false },
	done: { s: ['granted', 'granted'] },
	'done-task': { s: ['granted', 'granted'], waiting: ['s1'] },
	'macos27-step1': { s: ['missing', 'missing'], override: true },
	'macos27-waiting': { s: ['missing', 'missing'], override: true, opened: true, act: 'copy-path' },
	'macos27-stuck': { s: ['missing', 'missing'], override: true, opened: true, stuck: true },
};

async function guidePage() {
	const page = await h.browser.newPage({ viewport: { width: GUIDE_WIDTH, height: GUIDE_HEIGHT.max }, deviceScaleFactor: 2 });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
	await page.route('http://guide.test/**', route => {
		const name = new URL(route.request().url()).pathname.slice(1);
		const type = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[name.split('.').pop()];
		return type ? route.fulfill({ contentType: `${type}; charset=utf-8`, body: readFileSync(new URL(name, guideDir), 'utf8') }) : route.fulfill({ status: 204 });
	});
	await page.addInitScript(() => {
		window.__acts = []; window.__drags = 0;
		window.coveyGuide = {
			onState: cb => { window.__render = cb; }, resize: value => { window.__height = value; },
			act: async type => { window.__acts.push(type); return null; }, startDrag: () => { window.__drags += 1; },
		};
	});
	return { page, errors };
}

try {
	// 1. 引导小窗：每种状态 × 三种语言 × 深浅色。内容不能横向溢出，高度在窗口上限内。
	const { page: guide, errors: guideErrors } = await guidePage();
	for (const [language, short] of [['zh', 'zh'], ['zh-TW', 'zh-TW'], ['en-US', 'en']]) {
		for (const dark of [false, true]) {
			for (const [name, c] of Object.entries(GUIDE_CASES)) {
				const panes = c.override ? PANES.override : PANES.classic[short];
				const state = await guideAt({ ...c, state: access(...c.s, { panes, waiting: c.waiting }), language, dark });
				await guide.goto('http://guide.test/index.html');
				await guide.evaluate(value => window.__render(value), state);
				const box = await guide.evaluate(() => ({
					height: window.__height, wide: document.documentElement.scrollWidth,
					clipped: [...document.querySelectorAll('button:not([hidden]), .name, .names strong')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent),
				}));
				const label = `${name} ${short} ${dark ? 'dark' : 'light'}`;
				assert.equal(box.wide, GUIDE_WIDTH, `${label} 横向溢出`);
				assert.deepEqual(box.clipped, [], `${label} 文字被截断`);
				assert.ok(box.height >= 60 && box.height <= GUIDE_HEIGHT.max, `${label} 高度 ${box.height}`);
				assert.ok(!(await guide.locator('#guide').innerText()).match(/[{}]|undefined/), `${label} 有没填上的占位`);
				if (!state.done) assert.match(await guide.locator('.target').innerText(), /Covey Computer Use/, `${label} 要写明开给谁`);
				assert.equal(await guide.locator('.stage').count(), state.done ? 0 : 1, '一次只展开一项');
				await h.shot(guide, `guide-${name}-${short}-${dark ? 'dark' : 'light'}.png`, { clip: { x: 0, y: 0, width: GUIDE_WIDTH, height: Math.max(GUIDE_HEIGHT.min, box.height) } });
			}
		}
	}
	await guide.goto('http://guide.test/index.html');
	await guide.evaluate(value => window.__render(value), await guideAt({ state: access('missing', 'missing'), language: 'zh', dark: false }));
	await guide.locator('.primary').click();
	await guide.locator('#help-toggle').click();
	assert.ok(await guide.locator('#help').isVisible());
	await guide.locator('#later').click();
	assert.deepEqual(await guide.evaluate(() => window.__acts), ['open-settings', 'later']);
	assert.deepEqual(guideErrors, []);
	await guide.close();

	// 2. 对话里的权限卡和设置。
	const bridge = () => ({
		getComputerAccess: async () => window.__access ?? null,
		onComputerAccess: cb => { window.__pushAccess = next => { window.__access = next; cb(next); }; return () => {}; },
		restartComputerAccess: async () => { window.__coveyCalls.push('restart'); },
		openComputerPermissionGuide: async () => { window.__coveyCalls.push('open'); return true; },
		postponeComputerAccess: async () => { window.__coveyCalls.push('later'); window.__pushAccess({ ...window.__access, waiting: [] }); },
		listPermissions: async () => ({ platform: 'darwin', packaged: true, items: [
			['notifications', 'prompt', 'granted'], ['microphone', 'prompt', 'not-determined'], ['accessibility', 'settings', 'denied'], ['screen', 'settings', 'denied'], ['automation', 'prompt', 'not-determined'],
		].map(([id, kind, status]) => ({ id, kind, status, onboarding: id === 'notifications' || id === 'microphone', canRequest: kind === 'prompt' && status === 'not-determined', canOpenSettings: true })) }),
		requestPermission: async () => null, openPermissionSettings: async () => true,
	});
	const agent = await h.agent();
	const sessionId = await h.seedSession({ agentId: agent.id, name: '整理下载文件夹', display: undefined });
	for (const locale of ['zh', 'zh-TW', 'en']) for (const theme of ['light', 'dark']) {
		const { page, errors } = await h.openPage({ locale, theme, bridge, path: `/chat/${agent.id}/${sessionId}`, storage: locale === 'zh-TW' ? { tora_language_preference: 'zh-TW' } : {} });
		const panes = PANES.classic[locale];
		const tag = `${locale}-${theme}`;
		await page.locator('#tour-chat-textarea').waitFor();
		await page.waitForFunction(() => window.__pushAccess);
		const push = value => page.evaluate(next => window.__pushAccess(next), value);
		const card = page.locator('[data-computer-access-card]');
		await push(access('missing', 'missing', { panes, waiting: ['another-session'] }));
		await page.waitForTimeout(200);
		assert.equal(await card.count(), 0, '别的对话在等时，这个对话不出卡');
		for (const [name, s] of [['missing', ['missing', 'missing']], ['half', ['granted', 'missing']], ['revoked', ['revoked', 'granted']], ['wrong-app', ['wrongApp', 'missing']], ['waiting', ['granted', 'waiting']], ['unavailable', ['unavailable', 'unavailable']], ['restart', ['granted', 'restart']]]) {
			await push(access(...s, { panes, waiting: [sessionId] }));
			await card.waitFor();
			assert.match(await card.innerText(), /Covey Computer Use/);
			assert.ok(!/computerAccess\.|\{\{/.test(await card.innerText()), `${tag} 缺文案`);
			await h.shot(page, `card-${name}-${tag}.png`);
		}
		assert.equal(await card.evaluate(node => [node, ...node.querySelectorAll('*')].filter(e => getComputedStyle(e).animationName !== 'none').length), 0, '权限卡没有动画');
		await card.locator('[data-access-open]').click();
		assert.equal(await page.evaluate(() => window.__coveyCalls.at(-1)), 'restart', '需要重启时按钮直接重启助手');
		await push(access('missing', 'missing', { panes, waiting: [sessionId] }));
		await card.locator('[data-access-open]').click();
		await push(access('waiting', 'missing', { panes, waiting: [sessionId] }));
		await card.locator('[role="status"]').filter({ hasText: /\S/ }).waitFor(); // 等待开启时说明会自动继续
		await push(access('granted', 'granted', { panes }));
		await card.waitFor({ state: 'detached' });
		await push(access('missing', 'missing', { panes, waiting: [sessionId] }));
		await card.locator('[data-access-later]').click();
		await card.waitFor({ state: 'detached' });
		assert.deepEqual(await page.evaluate(() => window.__coveyCalls.filter(c => c === 'open' || c === 'later')), ['open', 'later']);

		await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'privacy' })));
		const section = page.locator('[data-computer-access-section]');
		await section.waitFor();
		assert.equal(await section.locator('[data-permission="accessibility"], [data-permission="screen"]').count(), 0, '有助手时不重复列出这两项');
		assert.equal(await section.locator('[data-permission="automation"]').count(), 1);
		for (const [name, s] of [['missing', ['missing', 'missing']], ['wrong-app', ['wrongApp', 'missing']], ['waiting', ['granted', 'waiting']], ['restart', ['granted', 'restart']], ['ready', ['granted', 'granted']]]) {
			await push(access(...s, { panes }));
			await section.locator(`[data-computer-access="${name === 'ready' ? 'ready' : 'missing'}"]`).waitFor();
			await page.waitForTimeout(250);
			await h.shot(page, `settings-${name}-${tag}.png`);
		}
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('computer access UI: ok');
} finally {
	await h.close();
}
