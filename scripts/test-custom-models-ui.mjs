// 无头 UI 测试：设置 → 自定义模型（12-22 改版）。
// - 按来源分组的列表：默认标记、启用开关、菜单编辑/删除（删除要确认）、失败回滚
// - 添加：服务商搜索、测试连接（密钥无效 / 正常 / 连不上）、多选、沿用已保存的密钥
// - 编辑：只提交改过的字段；预设之外的旧服务商和旧地址原样保留
// - 空白、加载、离线（显示本机副本且只读）、服务异常、登录过期
// - 密钥不出现在页面文字、控制台和本机日志接口之外的请求里
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const GOOD = 'synthetic-good-key';
const row = (id, provider, label, model, baseURL, extra = {}) => ({ id, provider, label, model, baseURL, protocol: 'openai_chat', enabled: true, apiKey: GOOD, apiKeySet: true, vision: null, ...extra });
// 模拟上游：真实经过本机 /admin/models 代理。
const upstream = createServer((req, res) => {
	const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (!req.url.endsWith('/models')) return send(404, {});
	if (req.headers.authorization !== `Bearer ${GOOD}`) return send(401, { error: 'bad key' });
	send(200, { data: ['qwen3-32b', 'qwen3-8b', 'qwen3-coder-30b', 'glm-4.6-air', 'llama-3.3-70b', 'mistral-small', 'phi-4', 'gemma-3-27b', 'deepseek-r1-distill', 'yi-large'].map(id => ({ id })) });
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const LOCAL = `http://127.0.0.1:${upstream.address().port}/v1`;
const seed = () => [
	row('m1', 'deepseek', 'DeepSeek', 'deepseek-chat', 'https://api.deepseek.com/v1', { enabled: false }),
	row('m2', 'deepseek', 'DeepSeek', 'deepseek-reasoner', 'https://api.deepseek.com/v1'),
	row('m3', 'anthropic', 'Anthropic', 'claude-sonnet-4-5', 'https://api.anthropic.com/v1', { apiKey: '', apiKeySet: false }),
	row('m4', 'custom', '自定义模型', 'qwen3-32b', LOCAL),
	row('m5', 'volcengine', '火山引擎', 'legacy-model', 'https://legacy.example.com/api/v3'),
];
const copy = {
	zh: { add: '添加模型', test: '测试连接', key: 'API 密钥', url: '接口地址', id: '模型 ID', save: '保存', edit: '编辑', del: '删除', retry: '重试', more: name => `${name} 的更多操作`, enable: name => `启用 ${name}`, addN: n => `添加 ${n} 个模型`, search: '搜索服务商', filter: '搜索模型' },
	tw: { add: '新增模型', test: '測試連線', key: 'API 金鑰', url: '介面位址', id: '模型 ID', save: '儲存', edit: '編輯', del: '刪除', retry: '重試', more: name => `${name} 的更多操作`, enable: name => `啟用 ${name}`, addN: n => `新增 ${n} 個模型`, search: '搜尋服務商', filter: '搜尋模型' },
	en: { add: 'Add model', test: 'Test connection', key: 'API key', url: 'Endpoint', id: 'Model ID', save: 'Save', edit: 'Edit', del: 'Delete', retry: 'Retry', more: name => `More actions for ${name}`, enable: name => `Enable ${name}`, addN: n => `Add ${n} models`, search: 'Search providers', filter: 'Search models' },
};

const h = await startHarness('custom-models');
try {
	const cases = [
		{ tag: 'zh-light', locale: 'zh', theme: 'light', c: copy.zh },
		{ tag: 'zh-dark', locale: 'zh', theme: 'dark', c: copy.zh },
		{ tag: 'tw-light', locale: 'zh', lang: 'zh-TW', theme: 'light', c: copy.tw },
		{ tag: 'en-dark', locale: 'en', theme: 'dark', c: copy.en },
		{ tag: 'en-light-narrow', locale: 'en', theme: 'light', c: copy.en, viewport: { width: 860, height: 700 } },
	];
	for (const { tag, locale, lang, theme, c, viewport = { width: 1280, height: 860 } } of cases) {
		const { page, errors } = await h.openPage({ locale, theme, viewport, storage: lang ? { tora_language_preference: lang } : {} });
		let models = seed(), mode = 'ok';
		const writes = [], logs = [];
		page.on('console', message => logs.push(message.text()));
		await page.route(url => url.hostname === 'api.cogniticteam.com' && /^\/models(\/|$)/.test(url.pathname), async route => {
			const request = route.request(), id = new URL(request.url()).pathname.split('/')[2];
			const reply = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
			if (mode === 'offline') return route.abort('internetdisconnected');
			if (mode === 'server') return reply(503, { detail: 'down' });
			if (mode === 'expired') return reply(401, { detail: 'expired' });
			if (mode === 'slow') await new Promise(resolve => setTimeout(resolve, 1500));
			if (request.method() === 'GET') return reply(200, { models });
			const body = request.postData() ? JSON.parse(request.postData()) : null;
			writes.push({ method: request.method(), id, body });
			if (mode === 'readonly-fail') return reply(500, { detail: 'x' });
			if (request.method() === 'DELETE') models = models.filter(model => model.id !== id);
			if (request.method() === 'PATCH') models = models.map(model => model.id === id ? { ...model, ...body } : model);
			if (request.method() === 'POST') {
				const sibling = models.find(model => model.provider === body.provider && model.baseURL === body.baseURL && model.apiKey);
				for (const model of body.models) models.push(row(`n${models.length}`, body.provider, body.label, model, body.baseURL, { apiKey: body.apiKey || sibling?.apiKey || '', protocol: body.protocol }));
			}
			return reply(200, { status: 'ok' });
		});
		// 预设服务商不能真的联网：DeepSeek 的检查由这里应答，其余走本机代理。
		await page.route('**/admin/models', route => {
			const body = JSON.parse(route.request().postData());
			if (!body.baseURL.startsWith('https://')) return route.continue();
			const good = body.apiKey === GOOD;
			return route.fulfill({ status: good ? 200 : 502, contentType: 'application/json', body: JSON.stringify(good ? { models: ['deepseek-chat', 'deepseek-reasoner'] } : { detail: 'x', upstreamStatus: 401 }) });
		});
		const open = async () => {
			await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-settings', { detail: 'model' })));
			await page.locator('[data-settings-page=model]').waitFor({ state: 'visible' });
		};
		const panel = page.locator('[data-settings-panel]');
		const reopen = async next => { mode = next; await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' }); await open(); };
		const shot = async name => { await page.mouse.move(2, 2); await page.waitForTimeout(350); await h.shot(panel, `models-${name}-${tag}.png`); };
		const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
		const modelRow = name => page.locator(`[data-model="${name}"]`);
		const group = key => page.locator(`[data-model-group^="${key}"]`);
		const mirror = async () => (await (await fetch(h.base + '/admin/models-config')).json()).models;

		await page.locator('#tour-llm-select').waitFor();
		await open();

		// ---------- 列表 ----------
		await modelRow('qwen3-32b').waitFor();
		assert.equal(await page.locator('[data-model-group]').count(), 4, '同一服务商和地址的模型合成一组');
		assert.equal(await group('deepseek').locator('[data-model]').count(), 2);
		assert.equal(await page.locator('[data-model-default]').count(), 1);
		assert.equal(await modelRow('deepseek-reasoner').locator('[data-model-default]').count(), 1, '第一个启用的模型是默认');
		assert.equal(await modelRow('claude-sonnet-4-5').locator('.text-destructive').count(), 1, '缺少密钥要标出');
		await shot('list');

		// 组内测试连接：正常与密钥无效。
		await button(c.test, group('custom')).click();
		await group('custom').getByRole('status').waitFor();
		await button(c.test, group('anthropic')).click();
		await group('anthropic').getByRole('alert').waitFor();
		await shot('list-tested');

		// 开关：成功写入；失败回滚并提示。
		await page.getByRole('switch', { name: c.enable('deepseek-chat') }).click();
		await modelRow('deepseek-chat').locator('[data-model-default]').waitFor();
		assert.deepEqual(writes.at(-1), { method: 'PATCH', id: 'm1', body: { enabled: true } });
		mode = 'readonly-fail';
		await page.getByRole('switch', { name: c.enable('deepseek-chat') }).click();
		await page.locator('[data-model-list] > [role=alert]').waitFor();
		assert.equal(await page.getByRole('switch', { name: c.enable('deepseek-chat') }).getAttribute('aria-checked'), 'true', '失败后恢复原状态');
		mode = 'ok';

		// ---------- 编辑：只提交改过的字段 ----------
		await modelRow('legacy-model').getByRole('button').first().click();
		const form = page.locator('[data-model-form]');
		await form.waitFor();
		assert.equal(await form.getByLabel(c.url, { exact: true }).inputValue(), 'https://legacy.example.com/api/v3', '预设之外的旧服务商保留自己的地址');
		assert.equal(await form.getByLabel(c.key, { exact: true }).inputValue(), '', '已保存的密钥不回显');
		await form.getByLabel(c.id, { exact: true }).fill('legacy-model-2');
		await shot('edit');
		await button(c.save, form).click();
		await modelRow('legacy-model-2').waitFor();
		assert.deepEqual(writes.at(-1), { method: 'PATCH', id: 'm5', body: { model: 'legacy-model-2' } });

		// ---------- 删除：先确认 ----------
		await button(c.more('legacy-model-2')).click();
		await page.getByRole('menuitem', { name: c.del }).click();
		const dialog = page.getByRole('dialog').filter({ hasText: 'legacy-model-2' }).last();
		await dialog.waitFor();
		assert.equal(writes.filter(write => write.method === 'DELETE').length, 0);
		await page.waitForTimeout(300);
		if (shotsEnabled()) await h.shot(page, `models-delete-${tag}.png`);
		await button(c.del, dialog).click();
		await modelRow('legacy-model-2').waitFor({ state: 'detached' });
		assert.equal(writes.at(-1).method, 'DELETE');

		// ---------- 添加：选择来源 ----------
		await button(c.add).click();
		await page.locator('[data-model-picker]').waitFor();
		await shot('picker');
		await page.getByLabel(c.search).fill('kimi');
		assert.deepEqual(await page.locator('[data-model-picker] .grid [data-provider]').evaluateAll(nodes => nodes.map(node => node.dataset.provider)), ['kimi-cn', 'kimi-global']);
		await page.getByLabel(c.search).fill('');

		// 自定义接口：地址格式、连不上、密钥无效、正常、多选。
		await page.locator('[data-provider=custom]').click();
		const url = form.getByLabel(c.url, { exact: true }), key = form.getByLabel(c.key, { exact: true });
		const status = form.locator('[data-connection]');
		await url.fill('llm.example.com');
		await button(c.test, form).click();
		await form.getByRole('alert').waitFor();
		await url.fill('http://127.0.0.1:9/v1');
		await button(c.test, form).click();
		await page.locator('[data-connection=failed]').waitFor();
		await url.fill(LOCAL);
		assert.equal(await status.getAttribute('data-connection'), 'idle', '改地址后旧结果作废');
		await key.fill('synthetic-wrong-key');
		await key.blur();
		await page.locator('[data-connection=failed]').waitFor();
		assert.equal(await key.getAttribute('aria-invalid'), 'true');
		await shot('key-invalid');
		await key.fill(GOOD);
		await button(c.test, form).click();
		await page.locator('[data-connection=ok]').waitFor();
		const options = form.locator('[data-model-options] label');
		assert.equal(await options.count(), 10);
		await form.getByLabel(c.filter).fill('qwen3');
		assert.equal(await options.count(), 3);
		await options.filter({ hasText: 'qwen3-8b' }).click();
		await options.filter({ hasText: 'qwen3-coder-30b' }).click();
		await form.getByLabel(c.filter).fill('');
		await form.getByLabel(c.id, { exact: true }).fill('my-finetune');
		await shot('add-custom');
		await page.getByTestId('model-advanced').getByRole('button').first().click();
		await shot('add-custom-advanced');
		await button(c.addN(3), form).click();
		await modelRow('my-finetune').waitFor();
		const added = writes.at(-1);
		assert.deepEqual([...added.body.models].sort(), ['my-finetune', 'qwen3-8b', 'qwen3-coder-30b']);
		assert.equal(added.body.baseURL, LOCAL);
		assert.equal(added.body.apiKey, GOOD);
		assert.equal(await group('custom').locator('[data-model]').count(), 4);

		// 在已有服务商下添加：沿用保存的密钥，自动读取列表，已添加的有标记；离线保存给出提示且不丢输入。
		await group('deepseek').getByRole('button').nth(1).click();
		await page.locator('[data-connection=ok]').waitFor();
		assert.equal(await options.count(), 2);
		await shot('add-saved-key');
		await form.getByLabel(c.id, { exact: true }).fill('deepseek-next');
		for (const box of await form.locator('[data-model-options] input:checked').all()) await box.uncheck();
		mode = 'offline';
		await button(c.add, form).click();
		await form.getByRole('alert').waitFor();
		assert.equal(await form.getByLabel(c.id, { exact: true }).inputValue(), 'deepseek-next');
		await shot('save-offline');
		mode = 'ok';
		await button(c.add, form).click();
		await modelRow('deepseek-next').waitFor();
		assert.equal('apiKey' in writes.at(-1).body, false, '沿用已保存的密钥时不重复发送');
		assert.deepEqual(writes.at(-1).body.models, ['deepseek-next']);

		// 本机运行时副本：密钥可用但接口不回显。
		await page.waitForTimeout(200);
		const local = await mirror();
		assert.equal(local.length, models.length);
		assert.ok(local.every(model => !('apiKey' in model)));
		assert.equal(local.find(model => model.model === 'claude-sonnet-4-5').protocol, 'anthropic_messages');

		// ---------- 离线 / 服务异常 / 过期 / 加载 / 空白 ----------
		await reopen('offline');
		await page.locator('[data-model-problem=offline]').waitFor();
		assert.equal(await page.locator('[data-model]').count(), models.length, '离线时显示本机保存的模型');
		assert.equal(await button(c.add).count(), 0);
		assert.equal(await page.getByRole('switch', { name: c.enable('deepseek-chat') }).isDisabled(), true);
		await shot('offline');
		mode = 'ok';
		await button(c.retry).click();
		await button(c.add).waitFor();
		assert.equal((await mirror()).length, models.length, '离线不改动本机副本');
		await reopen('server');
		await page.locator('[data-model-problem=server]').waitFor();
		await reopen('expired');
		await page.locator('[data-model-problem=expired]').waitFor();
		assert.equal(await page.locator('[data-model]').count(), 0);
		await shot('expired');
		await reopen('slow');
		await page.locator('[data-slot=skeleton]').first().waitFor();
		assert.equal(await page.locator('[data-model-empty]').count(), 0, '加载时不闪空白页');
		await shot('loading');
		await page.locator('[data-model]').first().waitFor();
		models = [];
		await reopen('ok');
		await page.locator('[data-model-empty]').waitFor();
		await shot('empty');

		// 密钥不出现在页面文字和控制台。
		assert.ok(!(await page.locator('body').innerText()).includes('synthetic-'));
		assert.ok(logs.every(text => !text.includes('synthetic-')));
		assert.deepEqual(errors, []);
		await page.close();
		console.log('ok', tag);
	}
	console.log('custom models UI: ok');
} finally {
	await h.close();
	await new Promise(resolve => upstream.close(resolve));
}
function shotsEnabled() { return !!process.env.TORA_SCREENSHOT_DIR; }
