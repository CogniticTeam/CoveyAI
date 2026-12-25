// The image page against a small stand-in for the image service (docs/image-generation/protocol-v1.md): no model, no
// Covey service, no Electron window. Pictures are plain color fields drawn here.
// Build the frontend first, then run outside the sandbox (local port, Chrome): node scripts/test-images-ui.mjs
// TORA_SCREENSHOT_DIR keeps screenshots; TORA_CHROME_SINGLE_PROCESS=1 for machines where headless Chrome needs it.
// TORA_RECORD_DIR films a picture being made, from the start to the picture, in light and dark (needs ffmpeg and sips);
// with TORA_UI_ONLY=film nothing else runs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path));
if (!chrome) throw Error('Chrome is required');
const shots = process.env.TORA_SCREENSHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const records = process.env.TORA_RECORD_DIR;
if (records) mkdirSync(records, { recursive: true });
// On film the pictures are the app's own ideas, not plain fields.
const ideaFolder = new URL('../packages/desktop/frontend/src/assets/image-ideas/', import.meta.url);
const stills = records ? readdirSync(ideaFolder).filter(name => name.endsWith('.jpg')).map(name => {
	const file = new URL(name, ideaFolder).pathname, [width, height] = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]).toString().match(/\d+$/gm).map(Number);
	return { body: readFileSync(file), width, height };
}) : [];
const home = mkdtempSync(join(tmpdir(), 'covey-images-ui-'));
process.env.TORA_HOME = home; // before the core is imported
const cloud = 'https://cloud.fixture.invalid', FLASH = 'doubao-seedream-5-0-flash', PRO = 'doubao-seedream-5-0-pro';
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const core = await startASAPIServer({ port: 0 }), base = `http://127.0.0.1:${core.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', ...(process.env.TORA_CHROME_SINGLE_PROCESS === '1' ? ['--single-process'] : [])] });

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization, idempotency-key, last-event-id, dpop', 'access-control-allow-methods': '*' };
const model = (id, name, allowed) => ({
	id, name, tagline: name, provider: { id: 'volcengine', name: 'Volcengine' }, allowed, minimumPlan: id === PRO ? 'plus' : null,
	capabilities: { edit: true, imageToImage: true, maxInputImages: 10 }, aspectRatios: ['auto', '1:1', '3:4', '16:9'],
	resolutions: [{ id: '1.5K', default: true, usage: { multiple: 1, fiveHourPercent: 4 } }, { id: '2K', usage: { multiple: 2, fiveHourPercent: 8 } }],
});
const template = (id, category, title, needsPhoto = false) => ({ id, category, title, prompt: `${title}的描述`, aspectRatio: needsPhoto ? 'auto' : '3:4', needsPhoto, thumb: null, image: null });

async function open({ enabled = true, pro = true, left = 60, pictures = 3, language = 'zh', theme = 'light', path = '/images', agreed = true, carriers = [], watermark = null, ideas = false, reduced = true, viewport = { width: 1280, height: 800 }, real = false, video = false } = {}) {
	const state = { enabled, left, images: [], jobs: new Map(), created: [], uploads: 0, deleted: [], reports: [], watermark, marks: [], lose: 0, next: 'completed', transit: carriers };
	const idea = id => stills[(Number(id.slice(4)) * 7) % stills.length];
	const picture = (id, extra = {}) => ({ id, kind: 'generated', width: real ? idea(id).width : 1200, height: real ? idea(id).height : 900 + 300 * (Number(id.at(-1)) % 3), aiGenerated: true, visibleLabel: true, jobId: id.replace('img', 'job'), prompt: `图片 ${id}`, model: FLASH, createdAt: 1.79e12 + Number(id.slice(4)), deleted: false, ...extra });
	for (let index = pictures; index > 0; index--) state.images.push(picture(`img_${index}`));
	const context = await browser.newContext({ locale: language === 'en-US' ? 'en-US' : 'zh-CN', viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', deviceScaleFactor: shots ? 2 : 1 });
	await context.addInitScript(({ base, cloud, language, theme, agreed }) => {
		for (const [key, value] of Object.entries({
			server_url: base, tora_auth_token: 'fixture', tora_auth_username: 'Mahiro', tora_auth_email: 'images@fixture.invalid', tora_auth_api: cloud, tora_language_preference: language, 'tora.theme': theme, theme,
			'covey:workspace-mode:v1': 'covey', 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'tora:first-run:permissions:v1': '1', 'covey:permission-onboarding:v1': 'done',
			'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }), ...(agreed ? { 'covey.images.consent.images@fixture.invalid': '["maker.volcengine"]' } : {}),
		})) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
		window.toraWindow = { isMaximized: () => false, onMaximizeChange: () => () => {}, reportLanguage: () => {}, reportTheme: () => {}, getSystemLocale: () => language, getRequiredUpdate: () => null, onRequiredUpdate: () => () => {} };
	}, { base, cloud, language, theme, agreed });
	const page = await context.newPage(), errors = [];
	page.setDefaultTimeout(8000);
	page.on('pageerror', error => errors.push(error.message));
	const field = await (async () => { // one JPEG for every picture
		const maker = await context.newPage();
		const data = await maker.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 120; canvas.height = 120; const pen = canvas.getContext('2d'); pen.fillStyle = '#7a8fa6'; pen.fillRect(0, 0, 120, 120); return canvas.toDataURL('image/jpeg').split(',')[1]; });
		await maker.close();
		return Buffer.from(data, 'base64');
	})();
	const finish = job => {
		if (job.state !== 'generating') return;
		job.seq++;
		if (state.next === 'failed') Object.assign(job, { state: 'failed', cancellable: false, allowance: 'refunded', error: { code: 'content_blocked_output', detail: '结果没有通过检查', retryable: true } });
		else { const image = picture(`img_${500 + state.created.length}`, { jobId: job.id, prompt: job.prompt }); state.images.unshift(image); Object.assign(job, { state: 'completed', cancellable: false, allowance: 'charged', images: [image] }); }
	};
	await context.route(url => url.hostname !== '127.0.0.1', async route => {
		const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
		const json = (body, status = 200) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
		if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
		if (path === '/auth/me') return json({ id: 7, username: 'Mahiro', email: 'images@fixture.invalid' });
		if (path === '/quota/overview') return json({ sharedPool: true, workAllowed: true, canUseAgent: state.left > 0, remainingPercent: state.left, subscription: null, cards: [], history: [], availableCards: 0, windows: [{ key: 'fiveHour', remainingPercent: state.left, resetAt: new Date(Date.now() + 3600_000).toISOString() }] });
		if (path === '/tochat/quota') return json({ enabled: true, catalogRevision: 1, models: [], windows: [], canUseAgent: true, remainingPercent: state.left, subscription: null });
		if (path === '/models') return json({ models: [] });
		if (path === '/account/messages') return json({ messages: [], unread: 0 });
		if (path === '/mobile/reports') { state.reports.push(request.postDataJSON()); return state.reports.length === 1 ? json({ code: 'rate_limited', detail: '举报提交过于频繁' }, 429) : json({ id: 'r', ok: true }); }
		if (!path.startsWith('/tochat/images/v1/')) return json({}, 404);
		assert.equal(request.headers().authorization, 'Bearer fixture');
		assert.ok(!url.search.includes('fixture'), 'no token in an address');
		const [area, id, action] = path.slice('/tochat/images/v1/'.length).split('/');
		if (area === 'capabilities') return json(state.enabled ? { enabled: true, defaultModel: FLASH, models: [model(FLASH, 'Seedream 5.0 Flash', true), model(PRO, 'Seedream 5.0 Pro', pro)], transit: state.transit, limits: {} } : { enabled: false, defaultModel: null, models: [] });
		if (area === 'templates') return json(ideas ? { categories: [{ id: 'photo', title: '照片' }, { id: 'illustration', title: '插画' }, { id: 'design', title: '设计' }], templates: [{ ...template('film-look', 'photo', '胶片质感', true), thumb: 'https://cogniticteam.com/image-templates/marked.jpg' }] } : { categories: [{ id: 'snaps', title: '照片' }, { id: 'works', title: '设计' }], templates: [template('film', 'snaps', '胶片', true), template('poster', 'works', '海报'), template('logo', 'works', '标志')] });
		if (area === 'uploads') { state.uploads++; return json(picture('img_9', { kind: 'upload' }), 201); }
		if (area === 'jobs' && !id && method === 'GET') return json({ jobs: [...state.jobs.values()].filter(job => job.state === 'generating') });
		if (area === 'jobs' && (!id || action === 'retry')) {
			const key = request.headers()['idempotency-key'], body = request.postDataJSON(), known = [...state.jobs.values()].find(job => job.key === key);
			state.created.push({ key, body });
			const job = known ?? { id: `job_${state.jobs.size + 100}`, key, state: 'generating', kind: body.inputs?.length ? 'edit' : 'generate', seq: 1, model: body.model ?? FLASH, prompt: body.prompt ?? state.jobs.get(id)?.prompt, aspectRatio: body.aspectRatio ?? 'auto', expectedSize: null, cancellable: true, refundOnCancel: false, images: [], error: null, allowance: null, timings: { createdAt: Date.now(), startedAt: Date.now() } };
			state.jobs.set(job.id, job);
			if (state.lose-- > 0) return route.abort();
			return json(job, 202);
		}
		const job = state.jobs.get(id);
		if (action === 'cancel') { Object.assign(job, { state: 'cancelled', seq: job.seq + 1, cancellable: false, allowance: 'charged' }); return json(job); }
		if (action === 'events') { await new Promise(done => setTimeout(done, state.wait ?? 500)); finish(job); return route.fulfill({ headers: cors, contentType: 'text/event-stream', body: `: ping\n\nevent: job.updated\ndata: ${JSON.stringify(job)}\n\n` }).catch(() => {}); }
		if (area === 'images' && !id) return json({ images: state.images, nextCursor: null });
		if (method === 'DELETE') { state.deleted.push(id); state.images = state.images.filter(image => image.id !== id); return route.fulfill({ status: 204, headers: cors }); }
		if (area === 'watermark') {
			if (!state.watermark) return json({ code: 'not_found', detail: '不存在' }, 404);
			if (method === 'PUT') {
				const body = request.postDataJSON();
				state.marks.push(body);
				if (state.watermark.broken) return json({ code: 'internal_error', detail: '服务暂时出错' }, 500);
				if (!body.visible && body.noticeVersion !== state.watermark.version) return json({ code: 'watermark_confirmation_required', detail: '请先确认' }, 409);
				state.watermark.visible = body.visible;
			}
			return json({ visible: state.watermark.visible, confirmedAt: null, notice: { version: state.watermark.version, language: 'zh', title: '确认去除 AI 生成水印', body: `说明 ${state.watermark.version}\n\n第二段` } });
		}
		if (action === 'download') return route.fulfill({ headers: { ...cors, 'access-control-expose-headers': 'x-covey-visible-label', 'x-covey-visible-label': state.watermark?.visible === false && id !== 'img_1' ? '0' : '1' }, contentType: 'image/jpeg', body: real ? idea(id).body : field });
		if (action === 'content') return route.fulfill({ headers: cors, contentType: 'image/jpeg', body: real ? idea(id).body : field });
		return json({ code: 'not_found', detail: '不存在' }, 404);
	});
	// Chrome's own screen frames, each kept for as long as it stood, joined by ffmpeg.
	let film = null;
	if (video) {
		const frames = mkdtempSync(join(tmpdir(), 'covey-images-film-')), list = [], chromeSession = await context.newCDPSession(page);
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
	const byId = name => page.getByTestId(name);
	return { page, context, state, errors, byId, film, prompt: byId('image-prompt'), tiles: page.locator('[data-tile]'), job: page.locator('[data-job-state]'), tab: name => page.locator(`[data-tab=${name}]`), shot: async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); } };
}

let failed = 0;
const only = process.env.TORA_UI_ONLY;
async function check(name, options, run) {
	if (only && !name.includes(only)) return;
	const view = await open(options);
	try { await run(view); assert.deepEqual(view.errors, []); console.log('✓', name); }
	catch (error) { failed++; console.error('✗', name, '\n', error); await view.shot('failed-' + failed); }
	finally { await view.context.close(); }
}

try {
	await check('ideas, categories and search', {}, async ({ page, tiles, tab, byId }) => {
		await tiles.first().waitFor();
		assert.equal(await tiles.count(), 3);
		await tab('works').click();
		assert.equal(await tiles.count(), 2);
		await byId('image-search').fill('海报');
		await page.waitForFunction(() => document.querySelectorAll('[data-tile]').length === 1);
		await byId('image-search').fill('没有这个');
		await page.getByText('没有找到“没有这个”').waitFor();
	});
	await check('the ideas of the app: no watermarked file is read, sizes vary, and it says that AI made them', { ideas: true, reduced: false }, async ({ page, tiles, tab, prompt, byId, shot }) => {
		const read = [];
		page.on('request', request => read.push(request.url()));
		await page.reload();
		await tiles.first().waitFor();
		assert.equal(await tiles.first().getAttribute('aria-setsize'), '25', '24 of ours and the one of the service');
		await page.waitForFunction(() => [...document.querySelectorAll('[data-tile] img')].filter(image => image.complete && image.naturalWidth).length >= 6);
		await shot('ideas');
		await byId('image-scroller').evaluate(view => view.scrollTo(0, view.scrollHeight));
		await page.getByText('示例图片由 AI 生成').waitFor();
		await page.waitForTimeout(300);
		await shot('ideas-end');
		assert.ok(!read.some(url => url.includes('image-templates')), 'nothing from the website');
		await tab('illustration').click();
		await page.locator('[data-tile=whale-city] [data-tile-main]').click();
		await byId('image-viewer').getByText('插画 · AI 生成').waitFor();
		await byId('image-template-use').click();
		assert.match(await prompt.inputValue(), /巨大的鲸鱼/);
		assert.match(await byId('image-model').textContent(), /auto|Flash/);
	});
	await check('a template fills the field and its shape; the picture lands in Mine', {}, async ({ page, tiles, tab, state, byId, prompt, job, shot }) => {
		await tab('works').click();
		await tiles.first().locator('[data-tile-main]').click();
		await byId('image-template-use').click();
		assert.equal(await prompt.inputValue(), '海报的描述');
		await prompt.press('Shift+Enter');
		assert.equal(state.created.length, 0, 'Shift+Enter is a new line');
		await prompt.press('Enter');
		await job.waitFor();
		assert.equal(await prompt.inputValue(), '');
		await job.waitFor({ state: 'detached' });
		assert.equal(await tiles.count(), 4);
		assert.deepEqual(state.created.map(({ body }) => [body.aspectRatio, body.model, body.inputs]), [['3:4', FLASH, []]]);
		assert.ok(!/3:4/.test(await byId('image-model').textContent()), 'the template’s shape is not kept for the next picture');
		await shot('mine');
		assert.ok(await page.getByTestId('image-usage').textContent().then(text => /60%/.test(text) && !/Credits/i.test(text)));
	});
	await check('both companies are named before anything leaves, the photo included', { agreed: false, carriers: [{ id: 'cloudflare', name: 'Cloudflare' }] }, async ({ page, state, byId, prompt, shot }) => {
		await byId('image-files').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgo=', 'base64') });
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		const text = await page.getByRole('dialog').textContent();
		assert.ok(/Volcengine/.test(text) && /Cloudflare/.test(text), text);
		assert.equal(await page.getByRole('link', { name: '查看隐私政策' }).getAttribute('href'), 'https://cogniticteam.com/privacy/');
		await shot('consent-both');
		assert.deepEqual([state.uploads, state.created.length], [0, 0]);
		await page.getByRole('button', { name: '取消' }).click();
		await page.waitForTimeout(300);
		assert.deepEqual([state.uploads, state.created.length], [0, 0]);
	});
	await check('a picture can be reported, and the text survives a refusal', {}, async ({ page, state, tiles, tab, byId, shot }) => {
		await tab('mine').click();
		await tiles.first().locator('[data-tile-main]').click();
		await page.getByRole('button', { name: '举报图片' }).click();
		const field = byId('image-report').getByRole('textbox');
		await field.fill('不合适');
		await shot('report');
		await page.getByRole('button', { name: '提交举报' }).click();
		await page.getByText('举报提交过于频繁').waitFor();
		assert.equal(await field.inputValue(), '不合适');
		await page.getByRole('button', { name: '提交举报' }).click();
		await page.getByText('举报已提交').waitFor();
		await byId('image-report').waitFor({ state: 'detached' });
		assert.deepEqual([state.reports[1].messageID, state.reports[1].comment], ['img_3', '不合适']);
		assert.match(state.reports[1].content, /image: img_3\nmodel: .+\nprompt: 图片 img_3/);
		assert.ok(await byId('image-viewer').isVisible());
	});
	await check('nothing is sent before the companies are agreed to, and a new one is asked about', { agreed: false }, async ({ page, state, prompt, job, shot }) => {
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		await page.getByRole('dialog').getByText('Volcengine').waitFor();
		await shot('consent');
		await page.getByRole('button', { name: '取消' }).click();
		assert.equal(state.created.length, 0);
		assert.equal(await prompt.inputValue(), '一只猫');
		await prompt.press('Enter');
		await page.getByRole('button', { name: '同意并生成' }).click();
		await job.waitFor();
		await job.waitFor({ state: 'detached' });
		state.transit = [{ id: 'cloudflare', name: 'Cloudflare' }];
		await page.reload();
		await page.waitForTimeout(500);
		await prompt.fill('一只狗');
		await prompt.press('Enter');
		const text = await page.getByRole('dialog').textContent();
		assert.ok(/Cloudflare/.test(text) && !/Volcengine/.test(text));
	});
	await check('a lost answer is asked for again with the same key', {}, async ({ state, prompt, job, tiles, tab }) => {
		state.lose = 1;
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		await tab('mine').and(tiles.page().locator('[aria-selected=true]')).waitFor();
		await job.waitFor({ state: 'detached' });
		assert.equal(state.created.length, 2);
		assert.equal(state.created[0].key, state.created[1].key);
		assert.equal(state.jobs.size, 1);
	});
	await check('stopping says that it still counts', {}, async ({ page, state, prompt, job }) => {
		state.wait = 6000;
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		await job.getByRole('button', { name: '停止生成' }).click();
		await page.getByRole('dialog').getByText('停止后仍会计入额度').waitFor();
		await page.getByRole('dialog').getByRole('button', { name: '停止生成' }).click();
		await job.waitFor({ state: 'detached' });
		await page.getByText('已停止，本次计入额度').waitFor();
	});
	await check('a failure stays with its reason and can be tried again', {}, async ({ state, prompt, job, tiles, shot }) => {
		state.next = 'failed';
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		await job.getByText('结果没有通过检查').waitFor();
		await shot('failed');
		state.next = 'completed';
		await job.getByRole('button', { name: '重试' }).click();
		await job.getByText('结果没有通过检查').waitFor({ state: 'detached' });
		await job.waitFor({ state: 'detached' });
		assert.equal(await tiles.count(), 4);
		assert.notEqual(state.created[0].key, state.created[1].key);
	});
	await check('a job goes on while another page is open', {}, async ({ page, state, prompt, job, byId, tiles }) => {
		state.wait = 1500;
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		await job.waitFor();
		await byId('new-conversation').click();
		await byId('images-nav').click();
		await job.waitFor();
		await job.waitFor({ state: 'detached' });
		assert.equal(await tiles.count(), 4);
		assert.equal(await page.locator('[data-tab=mine]').getAttribute('aria-selected'), 'true');
	});
	await check('viewer: keys, edit, delete', {}, async ({ page, state, tiles, tab, byId, prompt, job, shot }) => {
		await tab('mine').click();
		await tiles.first().locator('[data-tile-main]').focus();
		await page.keyboard.press('ArrowRight');
		await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.includes('img_2'));
		await page.keyboard.press('Enter');
		await byId('image-viewer').waitFor();
		await page.keyboard.press('ArrowLeft');
		await byId('image-viewer').getByText('图片 img_3', { exact: true }).last().waitFor();
		await shot('viewer');
		await page.keyboard.press('Escape');
		await byId('image-viewer').waitFor({ state: 'detached' });
		await tiles.first().locator('[data-tile-main]').click();
		await page.getByRole('button', { name: '编辑' }).click();
		await prompt.fill('改成黄昏');
		await prompt.press('Enter');
		await job.waitFor();
		assert.deepEqual(state.created[0].body.inputs, [{ imageId: 'img_3', role: 'base' }]);
		await job.waitFor({ state: 'detached' });
		await tiles.nth(1).locator('[data-tile-main]').click();
		await page.getByRole('button', { name: '删除图片' }).click();
		await page.getByRole('dialog', { name: '删除这张图片？' }).getByRole('button', { name: '删除' }).click();
		await page.getByText('图片已删除').waitFor();
		assert.deepEqual(state.deleted, ['img_3']);
		assert.equal(await tiles.count(), 3);
	});
	await check('photo templates use the photo as the picture to change', {}, async ({ page, state, tiles, byId, prompt, job }) => {
		await tiles.first().locator('[data-tile-main]').click();
		const [chooser] = await Promise.all([page.waitForEvent('filechooser'), byId('image-template-use').click()]);
		await chooser.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgo=', 'base64') });
		assert.equal(await prompt.inputValue(), '胶片的描述');
		await byId('image-send').click();
		await job.waitFor();
		assert.equal(state.uploads, 1);
		assert.deepEqual(state.created[0].body.inputs, [{ imageId: 'img_9', role: 'base' }]);
		await byId('image-files').setInputFiles({ name: 'a.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
		await page.getByRole('alert').getByText('JPEG').waitFor();
	});
	await check('plans: a locked model opens the plans; used-up allowance says when it returns', { pro: false, left: 0, language: 'en-US', theme: 'dark' }, async ({ page, byId, shot }) => {
		assert.match(await byId('image-usage').textContent(), /used your allowance/);
		await byId('image-model').click();
		await page.getByText('Requires Chat+').click();
		await page.getByRole('dialog').getByText('Subscription').first().waitFor();
		await shot('plans-dark-en');
	});
	await check('offline: the last pictures stay', {}, async ({ page, context, tab, tiles }) => {
		await tab('mine').click();
		await tiles.first().waitFor();
		await context.setOffline(true);
		await page.getByText('当前离线，显示的是上次的内容').waitFor();
		assert.equal(await tiles.count(), 3);
	});
	await check('signing out removes what was kept here', {}, async ({ page, tab, tiles }) => {
		await tab('mine').click();
		await tiles.first().waitFor();
		await page.waitForFunction(() => !!localStorage.getItem('covey.images.library'));
		const left = await page.evaluate(async () => {
			localStorage.setItem('tora_auth_token', '');
			window.dispatchEvent(new Event('tora-auth-changed'));
			await new Promise(done => setTimeout(done, 300));
			return [Object.keys(localStorage).filter(key => key.startsWith('covey.images.') && !key.includes('consent')), await caches.keys()];
		});
		assert.deepEqual(left, [[], []]);
	});
	await check('large and small ideas, and the flock in the shape of the picture until it is there', { reduced: false, pictures: 18, viewport: { width: 1440, height: 2400 } }, async ({ page, state, tiles, tab, prompt, job, byId, shot }) => {
		await tiles.first().waitFor();
		await tab('mine').click();
		await page.waitForFunction(() => document.querySelectorAll('[data-tile]').length === 18);
		const boxes = await tiles.evaluateAll(all => all.map(tile => { const box = tile.getBoundingClientRect(); return { left: box.left, right: box.right, bottom: box.bottom, width: box.width }; }));
		const widths = boxes.map(box => box.width), end = Math.max(...boxes.map(box => box.bottom));
		assert.ok(Math.max(...widths) > Math.min(...widths) * 1.9, String(widths));
		// The last pictures end on one line and reach from edge to edge.
		const last = boxes.filter(box => Math.abs(box.bottom - end) < 2), [left, right] = [Math.min(...boxes.map(box => box.left)), Math.max(...boxes.map(box => box.right))];
		assert.ok(last.reduce((sum, box) => sum + box.width, 0) + 12 * (last.length - 1) > right - left - 4, JSON.stringify(last));
		state.wait = 5000;
		await byId('image-model').click();
		await page.getByText('宽高比').click();
		await page.getByRole('menuitemradio', { name: '16:9' }).click();
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		const flock = job.locator('canvas[data-flock=flying]');
		await flock.waitFor();
		const print = () => flock.evaluate(canvas => canvas.toDataURL());
		const first = await print();
		assert.ok(first.length > 2000, 'something is drawn');
		await page.waitForTimeout(500);
		assert.notEqual(await print(), first, 'the birds fly');
		await shot('flock');
		// The number is an estimate: it only rises, says so, and is at 100 only once the picture is there.
		const bar = job.getByRole('progressbar'), read = () => bar.getAttribute('data-percent').then(Number), seen = [await read()];
		assert.equal(await bar.getAttribute('title'), '按这类图片通常的耗时估算');
		for (let index = 0; index < 4; index++) { await page.waitForTimeout(300); seen.push(await read()); }
		assert.ok(seen.every((value, index) => value < 100 && (!index || value >= seen[index - 1])) && seen.at(-1) > seen[0], String(seen));
		assert.equal(Number(await bar.getAttribute('aria-valuenow')) % 10, 0, 'read out in steps of ten');
		assert.match(await bar.getAttribute('aria-valuetext'), /^约 \d+%$/);
		await job.waitFor({ state: 'detached' });
		await page.locator('.image-arrives').first().waitFor();
		assert.equal(await page.locator('[data-tile] [data-percent]').first().getAttribute('data-percent'), '100');
		assert.equal(await tab('mine').getAttribute('aria-selected'), 'true');
	});
	await check('reduced motion: the flock stands still as the mark, the number still counts', {}, async ({ page, state, prompt, job }) => {
		state.wait = 1500;
		await prompt.fill('一只猫');
		await prompt.press('Enter');
		const flock = job.locator('canvas[data-flock=still]');
		await flock.waitFor();
		const print = () => flock.evaluate(canvas => canvas.toDataURL()), first = await print();
		const before = Number(await job.getByRole('progressbar').getAttribute('data-percent'));
		await page.waitForTimeout(600);
		assert.equal(await print(), first);
		assert.ok(Number(await job.getByRole('progressbar').getAttribute('data-percent')) > before);
	});
	await check('several pictures at once: each has its own flock and number; a hidden window draws nothing', { reduced: false }, async ({ page, state, prompt, job }) => {
		state.wait = 4000;
		for (const text of ['一只猫', '一只狗', '一只鸟']) { await prompt.fill(text); await prompt.press('Enter'); await page.waitForTimeout(350); }
		await page.waitForFunction(() => document.querySelectorAll('[data-job-state] canvas[data-flock=flying]').length === 3);
		const numbers = await job.getByRole('progressbar').evaluateAll(all => all.map(bar => Number(bar.dataset.percent)));
		assert.equal(numbers.length, 3);
		assert.ok(numbers[0] < numbers[2], 'the newest is first and has come least far: ' + numbers);
		// Frames are only asked for while the page is on screen.
		const frames = () => page.evaluate(() => new Promise(done => { let count = 0; const original = window.requestAnimationFrame; window.requestAnimationFrame = callback => { count++; return original(callback); }; setTimeout(() => { window.requestAnimationFrame = original; done(count); }, 400); }));
		assert.ok(await frames() > 5);
		await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
		assert.ok(await frames() <= 1);
		await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
		assert.ok(await frames() > 5);
	});
	const settings = page => page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'privacy' })));
	await check('watermark: nothing about it while the service keeps it off', {}, async ({ page, byId, tiles }) => {
		await tiles.first().waitFor();
		await settings(page);
		await page.getByTestId('share-links').waitFor();
		await page.waitForTimeout(400);
		assert.equal(await byId('image-watermark').count(), 0);
		assert.equal(await page.getByText('水印').count(), 0);
	});
	await check('watermark: off only after agreeing to the text on screen, also when that text changes', { watermark: { visible: true, version: 'v1' } }, async ({ page, state, byId, tiles, tab, shot }) => {
		await tiles.first().waitFor();
		await settings(page);
		const area = byId('image-watermark'), toggle = area.getByRole('switch'), notice = byId('image-watermark-notice');
		await toggle.click();
		await notice.getByText('说明 v1').waitFor();
		await shot('watermark-notice');
		await notice.getByRole('button', { name: '取消' }).click();
		assert.equal(await toggle.getAttribute('aria-checked'), 'true');
		assert.deepEqual(state.marks, []);
		await toggle.click();
		state.watermark.version = 'v2';
		await notice.getByRole('button', { name: '确认去除' }).click();
		await notice.getByText('说明 v2').waitFor();
		assert.equal(state.watermark.visible, true);
		await notice.getByRole('button', { name: '确认去除' }).click();
		await notice.waitFor({ state: 'detached' });
		await area.getByText('保存和复制的图片不带水印').waitFor();
		assert.deepEqual(state.marks.at(-1), { visible: false, noticeVersion: 'v2', noticeLanguage: 'zh' });
		await shot('watermark-off');
		await page.keyboard.press('Escape');
		// An older picture still has it, and that is said.
		await tab('mine').click();
		await page.locator('[data-tile="job_1"] [data-tile-main]').click();
		await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '保存' }).click()]);
		await page.getByText('这张图片较早生成，仍带有水印。').waitFor();
		await page.keyboard.press('Escape');
		await settings(page);
		state.watermark.broken = true;
		await toggle.click();
		await area.getByText('服务暂时出错').waitFor();
		assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'only the service’s answer counts');
		state.watermark.broken = false;
		await area.getByRole('button', { name: '重试' }).click();
		await area.getByText('图片带有“AI 生成”水印').waitFor();
		assert.deepEqual(state.marks.at(-1), { visible: true });
	});
	await check('the entry stays while the service is off, and the page is still there', { enabled: false, path: '/chat?new=1' }, async ({ page, byId }) => {
		await byId('images-nav').click();
		await page.waitForURL(url => url.pathname.startsWith('/images'));
		await page.waitForTimeout(600);
		assert.equal(new URL(page.url()).pathname, '/images');
	});
	// One picture from the first bird to the picture, a second one begun on the way: in light and in dark.
	if (records) for (const theme of ['light', 'dark']) {
		const view = await open({ theme, reduced: false, real: true, video: true, pictures: 7, viewport: { width: 1280, height: 800 } });
		await view.tiles.first().waitFor();
		await view.tab('mine').click();
		await view.page.waitForFunction(() => [...document.querySelectorAll('[data-tile] img')].filter(image => image.complete && image.naturalWidth).length >= 5);
		await view.page.waitForTimeout(800);
		view.state.wait = Number(process.env.TORA_RECORD_WAIT ?? 15000);
		await view.prompt.pressSequentially('雪山下的小木屋，清晨的薄雾', { delay: 45 });
		await view.prompt.press('Enter');
		await view.job.first().waitFor();
		await view.page.waitForTimeout(3200);
		await view.prompt.pressSequentially('一只纸折的小鸟', { delay: 45 });
		await view.prompt.press('Enter');
		await view.page.waitForFunction(() => document.querySelectorAll('[data-job-state]').length === 2);
		await view.page.waitForFunction(() => !document.querySelector('[data-job-state]'), null, { timeout: 60_000 });
		await view.page.waitForTimeout(2500);
		await view.film(`desktop-${theme}`);
		assert.deepEqual(view.errors, []);
		await view.context.close();
	}
} finally {
	await browser.close();
	core.closeAllConnections?.();
	await new Promise(done => core.close(done));
	rmSync(home, { recursive: true, force: true });
}
if (failed) { console.error(`${failed} failed`); process.exit(1); }
process.exit(0);
