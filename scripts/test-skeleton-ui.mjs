// Loading placeholders and the light that passes over them, on a temporary core and mock account data only:
// slow reads show placeholders, quick reads show none, every band is one light, only `transform` moves,
// reduced motion leaves still placeholders, a hidden window stops the bands, and nothing is left running
// once the content is there. No model calls, no Covey service, no Electron window.
// Run outside the sandbox (local port, Chrome): node scripts/test-skeleton-ui.mjs
// TORA_SCREENSHOT_DIR keeps screenshots; TORA_RECORD_DIR records the slow loads in light and dark as video (needs ffmpeg).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path));
if (!chrome) throw Error('Chrome is required');
const build = process.env.TORA_UI_TEST_BUILD || resolve(import.meta.dirname, '../packages/desktop/frontend/dist');
const shots = process.env.TORA_SCREENSHOT_DIR, records = process.env.TORA_RECORD_DIR;
for (const folder of [shots, records]) if (folder) mkdirSync(folder, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'covey-skeleton-ui-'));
process.env.TORA_HOME = home; // before the core is imported
const cloud = 'https://cloud.fixture.invalid';
const PERIOD = 2400, LEAN = Math.tan(18 * Math.PI / 180);
const wait = ms => new Promise(done => setTimeout(done, ms));

const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
let core, browser, base, sessions;
let failed = 0;

async function seed() {
	const agent = (await (await fetch(base + '/agent/')).json()).agents[0];
	const made = [];
	for (const [index, name] of ['周报整理', 'Q4 预算复盘', '旅行计划', '读书笔记', '接口重构方案', '给团队的年终总结'].entries()) {
		const { session_id: id } = await (await fetch(base + '/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent.id }) })).json();
		const record = loadSessionRecord(id), now = new Date(Date.UTC(2026, 11, 1 + index, 8)).toISOString();
		record.config.name = name;
		record.config.naming = { auto: false };
		const reply = assistantMsgShell('reply-' + index);
		reply.content = [{ id: 'text-' + index, type: 'text', text: '可以分三步来做。先把这一周完成的事情按项目列出来，每项写一句结果；再挑出两三件最值得说的，补上数字；最后写下周的计划和需要的支持。\n\n这样读的人半分钟就能看完重点。', created_at: now, finished_at: now }];
		reply.finished_at = now;
		record.display = [userMsg('帮我想想' + name + '怎么写'), reply];
		saveSessionRecord(record);
		const saved = loadSessionRecord(id);
		saved.updated_at = now;
		saveSessionRecord(saved, { touch: false });
		made.push(id);
	}
	return { agent: agent.id, ids: made };
}

/** `slow` holds back the named reads by that many milliseconds. */
async function open({ theme = 'light', reduced = false, slow = {}, quota = 200, mode, path = '/', video } = {}) {
	const viewport = { width: 1280, height: 800 };
	const context = await browser.newContext({ locale: 'zh-CN', viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', deviceScaleFactor: shots || video ? 2 : 1 });
	const state = { slow: { sessions: 0, messages: 0, quota: 0, catalog: 0, pictures: 0, ...slow }, quota };
	await context.addInitScript(({ base, cloud, theme, mode }) => {
		for (const [key, value] of Object.entries({
			server_url: base, username: 'Mahiro', tora_auth_token: 'fixture', tora_auth_username: 'Mahiro', tora_auth_email: 'skeleton@fixture.invalid',
			tora_auth_api: cloud, tora_language_preference: 'zh', theme, 'tora.theme': theme, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1',
			'tora:first-run:permissions:v1': '1', 'covey:permission-onboarding:v1': 'done', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }),
			'covey.images.consent.skeleton@fixture.invalid': '["maker.volcengine"]', ...(mode ? { 'covey:workspace-mode:v1': mode } : {}),
		})) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
		window.toraWindow = { isMaximized: () => false, onMaximizeChange: () => () => {}, reportLanguage: () => {}, reportTheme: () => {}, getSystemLocale: () => 'zh-CN', getRequiredUpdate: () => null, onRequiredUpdate: () => () => {} };
		// Every band that ever started, so a quick load can prove that none did.
		window.__sweeps = 0;
		document.addEventListener('animationstart', event => { if (event.animationName === 'skeleton-sweep') window.__sweeps++; }, true);
	}, { base, cloud, theme, mode });
	const page = await context.newPage(), errors = [];
	page.setDefaultTimeout(10000);
	page.on('pageerror', error => errors.push(error.message));
	const jpeg = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 96; const pen = canvas.getContext('2d'); const fill = pen.createLinearGradient(0, 0, 96, 96); fill.addColorStop(0, '#8fa3b8'); fill.addColorStop(1, '#c9b79c'); pen.fillStyle = fill; pen.fillRect(0, 0, 96, 96); return canvas.toDataURL('image/jpeg').split(',')[1]; }).then(data => Buffer.from(data, 'base64'));
	await page.route(url => url.hostname === '127.0.0.1' && (/^\/sessions\/?$/.test(url.pathname) || url.pathname.endsWith('/messages')), async route => {
		if (route.request().method() === 'GET') await wait(route.request().url().includes('/messages') ? state.slow.messages : state.slow.sessions);
		await route.continue().catch(() => {});
	});
	const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
	await page.route(url => url.hostname !== '127.0.0.1', async route => {
		const request = route.request(), path = new URL(request.url()).pathname;
		const json = (body, code = 200) => route.fulfill({ status: code, headers: cors, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
		if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
		const overview = { sharedPool: true, workAllowed: true, canUseAgent: true, remainingPercent: 64, subscription: { planId: 'pro', name: 'pro', expiresAt: '2099-01-01T00:00:00Z' }, availableCards: 0, cards: [], history: [], serverTime: Date.now(),
			windows: [{ key: 'fiveHour', remainingPercent: 64, resetAt: new Date(Date.now() + 2 * 3600_000).toISOString() }, { key: 'week', remainingPercent: 82, resetAt: new Date(Date.now() + 90 * 3600_000).toISOString() }] };
		if (path === '/auth/me') return json({ id: 7, username: 'Mahiro', email: 'skeleton@fixture.invalid', subscription: { planId: 'pro', source: 'app-store', expiresAt: '2099-01-01T00:00:00Z' } });
		if (path === '/quota/overview') { await wait(state.slow.quota); return state.quota === 200 ? json(overview) : json({}, state.quota); }
		if (path === '/tochat/quota') return json({ ...overview, enabled: true, catalogRevision: 1, models: [] });
		if (path === '/models') return json({ models: [] });
		if (path === '/account/messages') return json({ messages: [], unread: 0 });
		if (!path.startsWith('/tochat/images/v1/')) return json({}, 404);
		const [area, id, action] = path.slice('/tochat/images/v1/'.length).split('/');
		if (area === 'capabilities') return json({ enabled: true, defaultModel: 'flash', limits: {}, transit: [], models: [{ id: 'flash', name: 'Seedream 5.0 Flash', tagline: '', provider: { id: 'volcengine', name: 'Volcengine' }, allowed: true, minimumPlan: null, capabilities: { edit: true, imageToImage: true, maxInputImages: 10 }, aspectRatios: ['auto', '1:1', '3:4'], resolutions: [{ id: '1.5K', default: true, usage: { multiple: 1, fiveHourPercent: 4 } }] }] });
		if (area === 'templates') { await wait(state.slow.catalog); return json({ categories: [{ id: 'snaps', title: '照片' }], templates: ['胶片街景', '海边日落', '桌面静物', '雪山清晨', '雨夜霓虹', '林间小路'].map((title, index) => ({ id: 'idea-' + index, category: 'snaps', title, prompt: title, aspectRatio: '3:4', needsPhoto: false, thumb: null, image: null })) }); }
		if (area === 'jobs') return json({ jobs: [] });
		if (area === 'images' && !id) return json({ nextCursor: null, images: Array.from({ length: 6 }, (_, index) => ({ id: 'img_' + (index + 1), kind: 'generated', width: 1200, height: 900 + 300 * (index % 3), aiGenerated: true, visibleLabel: true, jobId: 'job_' + index, prompt: '图片 ' + index, model: 'flash', createdAt: 1.79e12 - index, deleted: false })) });
		if (area === 'images' && action === 'content') { await wait(state.slow.pictures); return route.fulfill({ headers: cors, contentType: 'image/jpeg', body: jpeg }).catch(() => {}); }
		return json({ code: 'not_found' }, 404);
	});
	// Chrome's own screen frames, each kept for as long as it stood, joined by ffmpeg.
	let film = null;
	if (video) {
		const frames = mkdtempSync(join(tmpdir(), 'covey-skeleton-film-')), list = [], chromeSession = await context.newCDPSession(page);
		chromeSession.on('Page.screencastFrame', frame => {
			const file = join(frames, String(list.length).padStart(5, '0') + '.jpg');
			writeFileSync(file, Buffer.from(frame.data, 'base64'));
			list.push({ file, at: frame.metadata.timestamp });
			chromeSession.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
		});
		await chromeSession.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
		film = async name => {
			await chromeSession.send('Page.stopScreencast').catch(() => {});
			const end = Date.now() / 1000;
			writeFileSync(join(frames, 'list.txt'), list.map((frame, index) => `file '${frame.file}'\nduration ${Math.max(0.001, (list[index + 1]?.at ?? end) - frame.at).toFixed(4)}`).join('\n') + `\nfile '${list.at(-1).file}'\n`);
			execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(frames, 'list.txt'), '-vf', 'fps=60,scale=1920:-2', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', join(records, name + '.mp4')]);
			rmSync(frames, { recursive: true, force: true });
			console.log('recorded', name, list.length, 'frames');
		};
	}
	await page.goto(base + path);
	return { page, context, state, errors, film, byId: name => page.getByTestId(name), shot: async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); } };
}

/** Where each band is right now, as the one light they are all pieces of: the same number for every band. */
const lightPositions = page => page.evaluate(lean => [...document.querySelectorAll('.skeleton-beam')].map(beam => {
	const frame = beam.parentElement.getBoundingClientRect();
	return Math.round(new DOMMatrix(getComputedStyle(beam).transform).m41 + frame.left + (frame.top + frame.height / 2) * lean);
}), LEAN);

async function check(name, options, run) {
	if (process.env.TORA_UI_ONLY && !name.includes(process.env.TORA_UI_ONLY)) return;
	const view = await open(options);
	try { await run(view); assert.deepEqual(view.errors, []); console.log('✓', name); }
	catch (error) { failed++; console.error('✗', name, '\n', error); await view.shot('failed-' + failed); }
	finally { await view.context.close(); }
}

try {
	core = await startASAPIServer({ port: 0, uiResources: () => ({ activeDirectory: build }) });
	base = 'http://127.0.0.1:' + core.address().port;
	sessions = await seed();
	browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS ? ['--single-process'] : [])] });
	const chat = id => `/chat/${sessions.agent}/${id}`;

	await check('slow reads: placeholders for the list and the conversation, announced once', { slow: { sessions: 2500, messages: 2500 }, path: '' }, async ({ page, byId, shot }) => {
		await page.goto(base + chat(sessions.ids[0]));
		const list = byId('session-list-skeleton'), talk = byId('chat-skeleton');
		await list.waitFor(); await talk.waitFor();
		for (const group of [list, talk]) {
			assert.equal(await group.getAttribute('role'), 'status');
			assert.equal(await group.getAttribute('aria-label'), '正在加载…');
			assert.equal(await group.locator('[data-slot=skeleton]:not([aria-hidden=true])').count(), 0, 'shapes are not read out');
		}
		assert.equal(await list.locator('[data-slot=skeleton]').count(), 6);
		await page.locator('.skeleton-beam').first().waitFor({ state: 'attached' });
		await shot('desktop-light-loading');
		// Only transform moves.
		const moved = await page.evaluate(() => [...new Set(document.querySelectorAll('.skeleton-beam')[0].getAnimations().flatMap(animation => animation.effect.getKeyframes().flatMap(frame => Object.keys(frame))))].filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)));
		assert.deepEqual(moved, ['transform']);
		// One light: every band is the same band, seen through its own placeholder.
		await page.waitForTimeout(500);
		const places = await lightPositions(page);
		assert.ok(places.length >= 13, 'bands: ' + places.length);
		// Groups that appeared a frame apart may differ by that frame's travel, which the eye cannot see.
		assert.ok(Math.max(...places) - Math.min(...places) <= 16, 'bands apart: ' + places);
		const later = (await page.waitForTimeout(300), await lightPositions(page));
		assert.ok(later.length === 0 || later[0] !== places[0], 'the light moves');
		// A window that cannot be seen stops them.
		const state = hidden => page.evaluate(hidden => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); document.dispatchEvent(new Event('visibilitychange')); return [...new Set([...document.querySelectorAll('.skeleton-beam')].map(beam => getComputedStyle(beam).animationPlayState))]; }, hidden);
		assert.deepEqual(await state(true), ['paused']);
		assert.deepEqual(await state(false), ['running']);
		// The content takes over, and nothing keeps running.
		await page.locator('[data-session-delete]').first().waitFor();
		await page.getByText('可以分三步来做').waitFor();
		assert.equal(await page.locator('.skeleton-beam').count(), 0);
		assert.equal(await page.locator('[data-slot=skeleton]').count(), 0);
		assert.equal(await page.evaluate(() => document.getAnimations().filter(animation => animation.animationName === 'skeleton-sweep').length), 0);
	});

	await check('quick reads: no placeholder and no band at all', {}, async ({ page }) => {
		await page.goto(base + chat(sessions.ids[1]));
		await page.locator('[data-session-delete]').first().waitFor();
		await page.getByText('可以分三步来做').waitFor();
		await page.waitForTimeout(400);
		assert.equal(await page.evaluate(() => window.__sweeps), 0);
	});

	await check('reduced motion: still placeholders', { reduced: true, slow: { sessions: 2000 } }, async ({ page, byId }) => {
		const list = byId('session-list-skeleton');
		await list.waitFor();
		await page.waitForTimeout(400);
		assert.equal(await list.locator('[data-slot=skeleton]').count(), 6);
		assert.equal(await page.locator('.skeleton-beam').count(), 0);
		assert.equal(await page.evaluate(() => window.__sweeps), 0);
	});

	await check('allowance panel: placeholder while reading, the reason when it fails', { slow: { quota: 1800 }, quota: 503, theme: 'dark' }, async ({ page, byId, shot }) => {
		await byId('sidebar-quota').click();
		await byId('sidebar-quota-skeleton').waitFor();
		assert.ok((await byId('sidebar-quota-skeleton').getAttribute('aria-label'))?.trim(), 'the panel says what it is reading');
		await shot('desktop-dark-quota-loading');
		await byId('sidebar-quota-panel').getByText('暂时无法读取最新额度').waitFor({ timeout: 15000 });
		assert.equal(await byId('sidebar-quota-skeleton').count(), 0);
		assert.equal(await byId('sidebar-quota-panel').locator('.skeleton-beam').count(), 0);
	});

	await check('image page: a grid of placeholders, then pictures arriving under the light', { mode: 'covey', path: '/images', slow: { catalog: 1800, pictures: 1500 } }, async ({ page, byId, shot }) => {
		const grid = byId('image-skeleton');
		await grid.waitFor();
		assert.equal(await grid.locator('[data-slot=skeleton]').count(), 8);
		await page.locator('.skeleton-beam').first().waitFor({ state: 'attached' });
		await shot('desktop-light-images-loading');
		await page.locator('[data-tile]').first().waitFor();
		assert.equal(await grid.count(), 0);
		await page.locator('[data-tab=mine]').click();
		await page.locator('[data-tile] .skeleton-beam').first().waitFor({ state: 'attached' });
		await page.locator('[data-tile] img').first().waitFor();
		await page.waitForFunction(() => document.querySelectorAll('.skeleton-beam').length === 0, null, { timeout: 15000 });
	});

	// The same slow loads on film, in light and in dark.
	if (records) for (const theme of ['light', 'dark']) {
		const save = async (view, name) => { await view.film(name); await view.context.close(); };
		let view = await open({ theme, slow: { sessions: 3200, messages: 3200, quota: 3200 }, path: '', video: true });
		await view.page.goto(base + chat(sessions.ids[0]));
		await view.page.getByText('可以分三步来做').waitFor();
		await view.page.waitForTimeout(900);
		await view.page.locator('[data-session-delete]').nth(2).click();
		await view.page.waitForTimeout(4300);
		view.state.slow.quota = 3000;
		await view.byId('sidebar-quota').click();
		await view.page.waitForTimeout(1200);
		await save(view, `desktop-${theme}-chat`);
		view = await open({ theme, mode: 'covey', path: '/images', slow: { catalog: 3200, pictures: 3000 }, video: true });
		await view.page.locator('[data-tile]').first().waitFor();
		await view.page.waitForTimeout(900);
		await view.page.locator('[data-tab=mine]').click();
		await view.page.waitForTimeout(4200);
		await save(view, `desktop-${theme}-images`);
	}
} finally {
	await browser?.close();
	await new Promise(done => core ? core.close(done) : done());
	rmSync(home, { recursive: true, force: true });
}
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('skeleton UI: all passed');
