// 端到端走一遍联网搜索：真实的本地服务和界面，模型与 DeepSeek 搜索都由本文件模拟，不访问外网。
// 覆盖官方 DeepSeek、官方 Claude、自定义模型、以文搜图、以图搜图、停止、未登录与限流，并截取三种语言、深浅色截图。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium');
const shots = process.env.SEARCH_SHOTS || join(tmpdir(), 'covey-web-search-shots');
mkdirSync(shots, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'tora-web-search-'));
process.env.TORA_HOME = home;
const core = '../packages/core/src/';
const { startASAPIServer } = await import(core + 'asapi/server.js');
const { loadSessionRecord } = await import(core + 'asapi/store.js');
const { setBuiltinAuth, setBuiltinCatalog } = await import(core + 'builtin-models.js');
const { setModelFetcher } = await import(core + 'model-transport.js');

/** A plain PNG with a diagonal, so a picture can be told from an empty box. */
function png(width, height, [r, g, b]) {
	const raw = Buffer.alloc((width * 3 + 1) * height);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const lit = Math.abs(x / width - y / height) < 0.06 ? 60 : Math.round(30 * (1 - y / height)), at = y * (width * 3 + 1) + 1 + x * 3;
		raw[at] = Math.min(255, r + lit); raw[at + 1] = Math.min(255, g + lit); raw[at + 2] = Math.min(255, b + lit);
	}
	const chunk = (type, data) => {
		const head = Buffer.from(type), out = Buffer.alloc(12 + data.length);
		out.writeUInt32BE(data.length, 0); head.copy(out, 4); data.copy(out, 8); out.writeUInt32BE(crc32(Buffer.concat([head, data])), 8 + data.length);
		return out;
	};
	const size = Buffer.alloc(13); size.writeUInt32BE(width, 0); size.writeUInt32BE(height, 4); size[8] = 8; size[9] = 2;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', size), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sizes = [[640, 420], [420, 560], [720, 400], [500, 500], [640, 360]];
const colors = [[62, 108, 150], [150, 98, 62], [70, 128, 96], [120, 84, 140], [140, 130, 80]];

const searches = [];
let service = 'ok', step = null;
const page = (i, extra = {}) => ({ title: ['京都红叶季实用指南', '岚山秋色摄影集', '清水寺夜间参拜', '东福寺通天桥', '南禅寺水路阁'][i], url: `https://site${i}.example/post/${i}`, site_name: ['旅行笔记', '秋摄', '寺院导览', '京都日历', '古建之旅'][i], snippet: '十一月下旬是观赏红叶的最佳时间。', summary: '十一月下旬到十二月初是观赏红叶的最佳时间，清晨人较少。', date: '2026-11-20T08:00:00+08:00', ...extra });
setModelFetcher(async (url, init) => {
	const { pathname } = new URL(url);
	if (pathname.endsWith('/v1/tools/search')) {
		searches.push({ body: JSON.parse(init.body), auth: init.headers.authorization });
		if (service === 'limited') return Response.json({ detail: '请求过于频繁，请稍后重试' }, { status: 429 });
		if (service === 'hang') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
		const { type = 'text', count } = searches.at(-1).body;
		return Response.json({ type, results: Array.from({ length: Math.min(5, count) }, (_, i) => page(i, type === 'text' ? {} : { image: { url: `https://pictures.example/full/${i}.png`, thumbnail_url: `https://pictures.example/${i === 4 ? 'gone' : 'thumb'}/${i}.png`, image_alt: '红叶' } })) });
	}
	if (process.env.TRACE) console.log(url);
	if (!/chat\/completions|\/messages|\/tasks/.test(pathname)) return Response.json({}, { status: 404 });
	const body = JSON.parse(init.body);
	const answered = body.messages?.at(-1)?.role === 'tool';
	const message = !answered && step && body.tools?.length
		? { role: 'assistant', content: '', tool_calls: [{ id: `call-${searches.length}-${Date.now()}`, type: 'function', function: { name: 'WebSearch', arguments: JSON.stringify(step) } }] }
		: { role: 'assistant', content: answered ? '查好了。十一月下旬最合适，参考 [京都红叶季实用指南](https://site0.example/post/0)。' : '你好' };
	return Response.json({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] });
});
const signIn = () => setBuiltinAuth({ baseURL: 'https://api.cogniticteam.com', authToken: 'fixture-session' });

const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
const settle = async (id) => { for (let i = 0; i < 400; i++) { const last = loadSessionRecord(id)?.display.at(-1); if (last?.role === 'assistant' && last.finished_at) return last; await new Promise(done => setTimeout(done, 25)); } throw new Error('回复没有结束'); };
const official = model => ({ credential_id: 'tora-official', type: 'tora_builtin', model, parameters: { contextSize: 65536 } });
let custom;
async function ask(config, call, content, { stopAfter } = {}) {
	step = call;
	const made = await post('/sessions/', { agent_id: agentId, permission_mode: 'bypass', chat_model_config: config, ...(config.credential_id === 'tora-official' ? { model_source: 'official' } : { model_source: 'custom' }) });
	const made_ = await made.json();
	assert.ok(made_.session_id, JSON.stringify(made_));
	const id = made_.session_id;
	const sent = await post('/chat/', { agent_id: agentId, session_id: id, input: { role: 'user', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content } });
	assert.equal(sent.status, 200, await sent.clone().text());
	if (stopAfter) { await new Promise(done => setTimeout(done, stopAfter)); const at = Date.now(); const stop = await post(`/sessions/${id}/interrupt?agent_id=${agentId}`, {}); assert.ok(stop.ok, `停止接口 ${stop.status}`); const last = await settle(id); assert.ok(Date.now() - at < 2000, '停止后搜索立即结束'); return { id, last }; }
	return { id, last: await settle(id) };
}
const resultOf = reply => reply.content.find(block => block.type === 'tool_result');

let browser;
try {
	signIn();
	const credential = await post('/credential/', { data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://models.example/v1', api_key: 'fixture-key' } });
	const made = await credential.json();
	custom = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model', parameters: { contextSize: 65536 } };

	const report = {};
	for (const [name, config] of [['官方 DeepSeek', official('deepseek-flash')], ['官方 Claude', official('claude-sonnet-5-6')], ['自定义模型', custom]]) {
		const before = searches.length, { id, last } = await ask(config, { query: '京都红叶什么时候最好看' }, '京都红叶什么时候最好看？');
		const found = resultOf(last);
		assert.equal(found?.state, 'success', `${name}：${JSON.stringify(last).slice(0, 700)}`);
		assert.equal(searches.length, before + 1); assert.equal(searches.at(-1).auth, 'Bearer fixture-session');
		assert.deepEqual(searches.at(-1).body, { query: '京都红叶什么时候最好看', count: 8, need_content: false });
		report[name] = id;
	}
	const pictures = await ask(custom, { type: 'images', query: '京都红叶', limit: 5 }, '找几张京都红叶的图片');
	assert.equal(searches.at(-1).body.type, 'text_to_image');
	assert.equal(resultOf(pictures.last).metadata.web_search.images.length, 5);
	const attached = png(320, 240, [90, 60, 120]).toString('base64');
	const similar = await ask(official('deepseek-flash'), { type: 'by_image', query: '' }, [{ type: 'text', text: '这张图是哪里？用图片搜一下' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: attached }, name: 'photo.png' }]);
	assert.deepEqual(searches.at(-1).body, { type: 'image_to_image', image: { base64: attached }, count: 8, need_content: false });
	assert.equal(resultOf(similar.last).state, 'success');
	const none = await ask(custom, { type: 'by_image', query: '' }, '用图片搜一下');
	assert.equal(resultOf(none.last).metadata.web_search.error, 'no-image');
	service = 'limited';
	const limited = await ask(custom, { query: '限流' }, '搜一下');
	assert.equal(resultOf(limited.last).metadata.web_search.error, 'rate-limited');
	service = 'hang';
	const stopped = await ask(custom, { query: '停止' }, '搜一下', { stopAfter: 400 });
	assert.equal(stopped.last.finished_reason, 'interrupted'); assert.equal(resultOf(stopped.last).state, 'interrupted', '用户停止的搜索不算失败');
	service = 'ok'; setBuiltinAuth({ baseURL: '', authToken: '' });
	const count = searches.length, signedOut = await ask(custom, { query: '未登录' }, '搜一下');
	assert.equal(resultOf(signedOut.last).metadata.web_search.error, 'signed-out'); assert.equal(searches.length, count, '未登录时没有发出搜索');
	console.log('核心流程通过');

	browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox', '--single-process'] });
	const tab = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2 })).newPage();
	await tab.route(url => url.hostname !== '127.0.0.1', route => {
		const url = new URL(route.request().url());
		if (url.hostname === 'pictures.example') {
			const index = Number(/(\d+)\.png/.exec(url.pathname)[1]);
			return url.pathname.startsWith('/gone') ? route.fulfill({ status: 410 }) : route.fulfill({ status: 200, contentType: 'image/png', body: png(...sizes[index], colors[index]) });
		}
		const known = { '/auth/me': { id: 'fixture', username: 'fixture' }, '/models': { models: [] }, '/account/messages': { messages: [], unread: 0 } }[url.pathname];
		return route.fulfill({ status: known ? 200 : 404, contentType: 'application/json', body: JSON.stringify(known ?? {}) });
	});
	const show = async (id, theme, language) => {
		await tab.goto(base + '/', { waitUntil: 'commit' });
		await tab.evaluate(({ base, theme, language }) => {
			for (const [key, value] of Object.entries({ server_url: base, tora_auth_token: 'fixture', username: 'fixture', 'tora.theme': theme, tora_language_preference: language, 'tora:first-run:intro:v1': '1', 'tora:first-run:tour:v1': '1', 'tora:first-use-consent:v1': JSON.stringify({ terms: true, privacy: true, crossBorder: true }) })) localStorage.setItem(key, value);
		}, { base, theme, language });
		await tab.goto(`${base}/chat/${agentId}/${id}`, { waitUntil: 'domcontentloaded' });
		await tab.locator('[data-task-process]').first().waitFor();
	};
	const unfold = async () => { await tab.locator('[data-task-process] > button').first().click(); const group = tab.locator('[data-tool-call-group] > button').first(); await group.click(); await tab.locator('[data-tool-call-id]').first().click(); await tab.waitForTimeout(350); };
	const shot = name => tab.screenshot({ path: join(shots, `${name}.png`) });

	await show(report['官方 DeepSeek'], 'light', 'zh-CN'); await unfold();
	assert.equal(await tab.locator('[data-web-sources] a').count(), 5); await shot('1-web-zh-light');
	await show(pictures.id, 'light', 'zh-CN');
	const gallery = tab.getByTestId('web-image-gallery');
	await gallery.waitFor(); await tab.locator('[data-web-image-expired]').waitFor();
	assert.equal(await gallery.locator('figure').count(), 5); await shot('2-images-zh-light');
	await gallery.locator('figure button').first().click();
	const dialog = tab.getByRole('dialog'); await dialog.locator('img').waitFor();
	assert.equal(await dialog.locator('img').getAttribute('src'), 'https://pictures.example/full/0.png');
	assert.equal(await dialog.locator('a').getAttribute('href'), 'https://site0.example/post/0');
	await tab.waitForTimeout(300); await shot('3-large-image');
	await tab.keyboard.press('ArrowRight'); assert.match(await dialog.locator('img').getAttribute('src'), /full\/1/);
	await tab.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
	await unfold(); assert.equal(await gallery.locator('figure').count(), 5, '展开后图片仍在'); await shot('4-images-open');
	await show(similar.id, 'dark', 'zh-TW'); await gallery.waitFor(); await unfold(); await shot('5-by-image-zhTW-dark');
	for (const [name, item, theme, language, expected] of [['6-signed-out-zh', signedOut, 'light', 'zh-CN', '登录 Covey 后才能搜索网页。'], ['7-limited-en-dark', limited, 'dark', 'en-US', 'Too many searches. Try again later.'], ['8-no-image-en', none, 'light', 'en-US', 'No attached image found.']]) {
		await show(item.id, theme, language); await unfold();
		assert.ok((await tab.locator('[data-web-search-note]').innerText()).includes(expected)); await shot(name);
	}
	// 在界面里点停止：提示只出现在顶部，对话里的搜索不显示为失败。
	service = 'hang'; signIn();
	step = { query: '界面停止' };
	const live = await (await post('/sessions/', { agent_id: agentId, permission_mode: 'bypass', chat_model_config: custom, model_source: 'custom' })).json();
	await post('/chat/', { agent_id: agentId, session_id: live.session_id, input: { role: 'user', content: [{ type: 'text', text: '搜一下' }] } });
	await show(live.session_id, 'light', 'zh-CN');
	await tab.getByRole('button', { name: '停止生成' }).click();
	const toast = tab.locator('[data-sonner-toast]');
	await toast.waitFor(); assert.match(await toast.innerText(), /已停止/); assert.equal(await toast.count(), 1);
	await settle(live.session_id); await tab.waitForTimeout(400); await shot('9-stopped-live');
	assert.equal(await tab.getByText('搜索失败').count(), 0); assert.equal(await tab.getByText('用户停止了本次回复').count(), 0);
	await tab.locator('[data-task-process] > button').first().click(); await tab.waitForTimeout(300); await shot('10-stopped-open');
	assert.equal(await tab.locator('[data-tool-status=error]').count(), 0);
	console.log('界面流程通过，截图在 ' + shots);
} finally {
	await browser?.close();
	server.closeAllConnections?.();
	server.close();
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
