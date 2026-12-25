// 聊天和输入框的密钥打码：真实前端 + 真实本地核心 + 假模型，全部使用运行时生成的假密钥。
// 重点：界面任何地方（文字、属性、输入框的值）都没有明文；模型收到的请求和本地保存的内容与输入完全一致。
// 先构建前端：npm --prefix packages/desktop/frontend run build。TORA_SCREENSHOT_DIR 可保存截图。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHarness } from './lib/desktop-ui-harness.mjs';

const hex = n => randomBytes(n).toString('hex').slice(0, n);
const mix = n => `aB3${randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '')}`.slice(0, n);
const h = await startHarness('secret-mask');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { saveConfig } = await import('../packages/core/src/config.js');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');

// ---- 假模型：记录请求体，按脚本逐段回答 ----
const requests = [];
let script = () => [{ content: '好的。' }];
setModelFetcher(async (url, init) => {
	const body = String(init?.body ?? '');
	requests.push({ url: String(url), body });
	const parsed = JSON.parse(body);
	if (!parsed.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: '测试对话' } }] });
	const parts = script(parsed);
	const encoder = new TextEncoder();
	return new Response(new ReadableStream({
		async start(controller) {
			const send = value => controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
			for (const { wait = 15, finish, ...delta } of parts) {
				if (finish) { send({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }); continue; }
				send({ choices: [{ index: 0, delta }] });
				await new Promise(resolve => setTimeout(resolve, wait));
			}
			if (!parts.some(part => part.finish)) send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		},
	}), { headers: { 'content-type': 'text/event-stream' } });
});
const model = { id: 'mask-model', provider: 'custom', label: 'Mask fixture', model: 'mask-model', baseURL: 'https://model.fixture.invalid/v1', apiKey: 'fixture-key', enabled: true, vision: false };
saveConfig({ modelList: [model] });
const modelConfig = { type: 'openai_compatible', credential_id: 'cocode-models', model: 'mask-model', parameters: { thinking: false } };

const at = '2026-12-21T12:00:00.000Z', done = '2026-12-21T12:00:04.000Z';
const text = (id, value) => ({ id, type: 'text', text: value, created_at: at, finished_at: done });
const thinking = (id, value) => ({ id, type: 'thinking', thinking: value, created_at: at, finished_at: done });
const call = (id, name, input) => ({ id, type: 'tool_call', name, input: JSON.stringify(input), state: 'finished', created_at: at, finished_at: done });
const result = (id, name, output, metadata) => ({ id, type: 'tool_result', name, output: [text(`${id}-out`, output)], state: 'success', created_at: at, finished_at: done, ...(metadata && { metadata }) });
const reply = (id, content) => Object.assign(assistantMsgShell(id), { created_at: at, finished_at: done, finished_reason: 'completed', content });

const K = { openai: `sk-proj-${mix(48)}`, deepseek: `sk-${hex(32)}`, github: `ghp_${mix(36)}`, password: mix(12), db: mix(14), jwt: `eyJ${mix(30)}.eyJ${mix(40)}.${mix(43)}`, title: `sk-${hex(24)}`, think: `glpat-${mix(20)}`, mcp: mix(28), link: mix(32), sent: `sk-${hex(32)}`, stream: `sk-${hex(40)}`, streamPassword: mix(16), command: `ghp_${mix(36)}` };
const history = [
	userMsg(`帮我看看这个配置能不能用：\nOPENAI_API_KEY=${K.openai}\n数据库密码：${K.password}`),
	reply('r1', [
		thinking('t1', `用户给了一个 key。先用 ${K.think} 拉仓库，再检查配置。`),
		call('c1', 'Bash', { command: `curl -H "Authorization: Bearer ${K.jwt}" https://api.example.com/v1/me` }),
		result('c1', 'Bash', `exit_code: 0\n{"ok":true,"token":"${K.github}"}`),
		call('c2', 'mcp__vault__read_secret', { path: 'prod/db', password: K.db }),
		result('c2', 'mcp__vault__read_secret', JSON.stringify({ client_secret: K.mcp, region: 'cn' })),
		call('c3', 'Edit', { path: 'config.env', old_string: 'A=1', new_string: `API_KEY=${K.deepseek}` }),
		result('c3', 'Edit', 'ok', { diff: `--- a/config.env\n+++ b/config.env\n@@ -1,1 +1,1 @@\n-A=1\n+API_KEY=${K.deepseek}`, added: 1, removed: 1 }),
		text('a1', `配置可以用。建议写成这样：\n\n\`\`\`bash\nexport DEEPSEEK_API_KEY=${K.deepseek}\nexport DATABASE_URL=postgres://admin:${K.db}@db.internal:5432/app\n\`\`\`\n\n也可以直接打开[回调地址](https://example.com/cb?access_token=${K.link})。\n\n提交 \`3f2a9c1d8e7b6a5f4c3d2e1f0a9b8c7d6e5f4a3b\` 里没有密钥。`),
	]),
];
const agentId = (await h.agent()).id;
const project = mkdtempSync(join(tmpdir(), 'covey-secret-mask-project-'));
const seeded = await h.seedSession({ agentId, name: `检查密钥 ${K.title}`, display: history, config: { chat_model_config: modelConfig, cwd: project } });
const secrets = Object.values(K);

const { good, bad, submit } = JSON.parse(readFileSync(new URL('../packages/desktop/frontend/src/i18n/locales/zh.json', import.meta.url), 'utf8')).messageBubble.feedback;
const t = { good, bad, submit };

const steps = [];
const step = async (name, run) => { const t = Date.now(); await run(); steps.push(name); console.log(`✔ ${name} (${Date.now() - t} ms)`); };
/** 页面里任何位置出现的明文（密钥中段的 8 个字符就算）。 */
const leaks = (page, values = secrets) => page.evaluate(list => {
	const html = document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea')].map(field => `\n${field.value}`).join('');
	return list.filter(value => html.includes(value.slice(6, 14)) || html.includes(encodeURIComponent(value.slice(6, 14))));
}, values);
const open = async options => {
	const opened = await h.openPage({ ...options, path: `/chat/${agentId}/${options.session ?? seeded}` });
	await opened.page.route('https://api.cogniticteam.com/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models: [model] }) }));
	await opened.page.addInitScript(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.__copied.push(value); } } }); });
	await opened.page.reload({ waitUntil: 'domcontentloaded' });
	await opened.page.locator('[data-role="assistant"]').first().waitFor({ state: 'visible' }).catch(() => {});
	return opened;
};

let failed = null;
let current = null;
try {
	const { page, errors } = await open({ locale: 'zh', theme: 'light' });
	current = page;
	const user = page.locator('[data-role="user"]').first();
	const answer = page.locator('[data-role="assistant"]').first();
	const composer = page.locator('#tour-chat-textarea').first();
	const box = page.locator('#tour-chat-input').first();
	await answer.getByText('配置可以用').waitFor();

	await step('历史消息、标题、侧栏、顶栏没有明文，普通哈希不受影响', async () => {
		assert.deepEqual(await leaks(page), []);
		assert.match(await user.innerText(), /OPENAI_API_KEY=sk-p••••••/);
		assert.match(await answer.innerText(), /3f2a9c1d8e7b6a5f4c3d2e1f0a9b8c7d6e5f4a3b/);
		await h.shot(page, 'light-zh-chat.png');
	});

	await step('展开思考、命令、MCP 参数与结果、文件改动：全部遮盖', async () => {
		await answer.locator('[data-task-process] > button').first().click();
		await answer.locator('[data-thinking-block] [data-slot="collapsible-trigger"]').first().click();
		const group = answer.locator('[data-tool-call-group]').first();
		if (await group.locator('[data-tool-call-row]').count() === 0) await group.locator('button').first().click();
		for (const row of await group.locator('[data-tool-call-row] > button').all()) await row.click();
		await group.getByText('client_secret').waitFor();
		assert.deepEqual(await leaks(page), []);
		assert.ok((await group.innerText()).includes('••••••'));
		await h.shot(page, 'light-zh-tools.png');
	});

	await step('复制按钮默认给遮盖后的内容；点「显示密钥」后显示并复制原文', async () => {
		await user.hover();
		await user.getByRole('button', { name: '复制', exact: true }).click();
		assert.ok(!(await page.evaluate(() => window.__copied.at(-1))).includes(K.openai));
		const toggle = user.locator('[data-secret-reveal]');
		assert.equal((await toggle.innerText()).trim(), '显示密钥');
		await toggle.click();
		assert.ok((await user.innerText()).includes(K.openai));
		await h.shot(page, 'light-zh-revealed.png');
		await user.getByRole('button', { name: '复制', exact: true }).click();
		assert.ok((await page.evaluate(() => window.__copied.at(-1))).includes(K.openai));
		assert.deepEqual((await leaks(page, [K.deepseek, K.jwt])), [], '只显示这一条消息的');
	});

	await step('评价：上传的回答、问题和留言都遮住密钥，点赞点踩照常', async () => {
		const sent = [];
		await page.route('https://api.cogniticteam.com/tochat/feedback', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
		await answer.hover();
		const up = answer.getByRole('button', { name: t.good, exact: true });
		const down = answer.getByRole('button', { name: t.bad, exact: true });
		await up.click();
		await answer.locator(`button[aria-label="${t.good}"][aria-pressed="true"]`).waitFor();
		await down.click();
		const dialog = page.getByTestId('reply-feedback-dialog');
		await dialog.locator('textarea').fill(`密码：${K.password} 不该写出来`);
		await dialog.getByRole('button', { name: t.submit, exact: true }).click();
		await answer.locator(`button[aria-label="${t.bad}"][aria-pressed="true"]`).waitFor();
		assert.deepEqual(sent.map(item => item.rating), [1, -1]);
		assert.equal(sent[0].version_id, sent[1].version_id, '改评价仍更新同一条记录');
		assert.match(sent[1].question, /OPENAI_API_KEY=••••••/);
		assert.match(sent[1].answer, /DEEPSEEK_API_KEY=••••••/);
		assert.equal(sent[1].comment, '密码：•••••• 不该写出来');
		assert.deepEqual(secrets.filter(value => JSON.stringify(sent).includes(value.slice(6, 14))), []);
		await page.unroute('https://api.cogniticteam.com/tochat/feedback');
	});

	await step('鼠标离开后重新遮盖；窗口失去焦点立即遮盖；键盘可以操作', async () => {
		await page.mouse.move(5, 5);
		await page.waitForTimeout(2600);
		assert.deepEqual(await leaks(page), []);
		const toggle = user.locator('[data-secret-reveal]');
		await toggle.focus();
		await page.keyboard.press('Enter');
		assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
		assert.ok((await user.innerText()).includes(K.password));
		await page.evaluate(() => window.dispatchEvent(new Event('blur')));
		await page.waitForTimeout(100);
		assert.deepEqual(await leaks(page), []);
	});

	await step('选中复制拿到的也是遮盖后的内容', async () => {
		const copied = await user.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return selection.toString(); });
		assert.ok(copied.includes('••••••') && !copied.includes(K.openai));
	});

	await step('链接里的密钥被遮住时不会打开错误的地址', async () => {
		await answer.getByText('回调地址').click();
		await page.getByText('链接里的密钥已遮盖').waitFor();
		assert.equal(await page.getByRole('dialog').count(), 0);
	});

	await step('搜索结果和重命名：标题与摘要遮盖，重命名不破坏原标题', async () => {
		await page.keyboard.press('Meta+k').catch(() => {});
		const palette = page.getByTestId('conversation-search');
		if (!await palette.isVisible().catch(() => false)) await page.getByRole('button', { name: '搜索' }).first().click();
		await palette.locator('input').fill('回调地址');
		await palette.locator('[role="option"]').first().waitFor();
		await page.waitForTimeout(500);
		assert.deepEqual(await leaks(page), []);
		await h.shot(page, 'light-zh-search.png');
		await page.keyboard.press('Escape');
		const row = page.locator('[data-session-delete]').first();
		await row.click({ button: 'right' });
		await page.getByRole('menuitem', { name: '重命名' }).click();
		const field = page.getByRole('dialog').locator('input');
		assert.deepEqual(await leaks(page), []);
		await page.waitForTimeout(400); // 弹窗打开时会自动全选
		await field.press('End');
		await field.pressSequentially(' 已完成');
		assert.match(await field.inputValue(), /•••••• 已完成$/);
		await page.getByRole('dialog').getByRole('button', { name: '确认' }).click();
		await page.getByRole('dialog').waitFor({ state: 'detached' });
		await page.locator('[data-session-delete]').filter({ hasText: '已完成' }).waitFor({ timeout: 5000 });
		assert.equal(h.store.loadSessionRecord(seeded).config.name, `检查密钥 ${K.title} 已完成`);
	});

	await step('分享页标题、正文和导出文件名都不带明文', async () => {
		let shared = null;
		await page.route('https://api.cogniticteam.com/shares', route => {
			shared = route.request().postData();
			return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'x', url: 'https://example.com/s/x', title: 't', message_count: 2, created_at: 1 }) });
		});
		const row = page.locator('[data-session-delete]').first();
		await row.click({ button: 'right' });
		await page.getByRole('menuitem', { name: '分享链接…', exact: true }).click();
		await page.getByTestId('share-link-create').click();
		await page.getByTestId('share-link-url').waitFor();
		assert.match(JSON.parse(shared).title, /^检查密钥 •••••• 已完成$/);
		assert.deepEqual(secrets.filter(value => shared.includes(value.slice(6, 14))), []);
		await page.getByRole('button', { name: '完成', exact: true }).click();
		await page.evaluate(() => { window.toraWindow.exportConversation = async payload => { window.__export = payload; return { status: 'saved', name: payload.fileBase }; }; });
		await row.click({ button: 'right' });
		await page.getByTestId('session-export').click();
		await page.getByRole('menuitem', { name: /Markdown/ }).click();
		await page.waitForFunction(() => window.__export);
		const exported = await page.evaluate(() => window.__export);
		assert.equal(exported.fileBase, '检查密钥 •••••• 已完成');
		assert.deepEqual(secrets.filter(value => JSON.stringify(exported).includes(value.slice(6, 14))), []);
	});

	const paste = value => composer.evaluate((field, data) => { field.focus(); document.execCommand('insertText', false, data); }, value);
	await step('智能补全：有密钥时不请求，移除后恢复，请求里没有对话中的密钥', async () => {
		// 在页面里接住补全请求，记下请求体并给出固定建议。
		await page.evaluate(() => {
			window.__asked = [];
			window.__fetch = window.fetch;
			window.fetch = async (input, init) => {
				if (!String(input?.url ?? input).endsWith('/chat/suggest')) return window.__fetch.call(window, input, init);
				window.__asked.push(String(init?.body ?? ''));
				return new Response(JSON.stringify({ suggestion: '并说明原因' }), { status: 200, headers: { 'content-type': 'application/json' } });
			};
		});
		const asked = () => page.evaluate(() => window.__asked);
		// 上一步的菜单收起后会把焦点还给会话行，等它结束再点输入框。
		await page.locator('[role="menu"]').first().waitFor({ state: 'detached' });
		await page.waitForTimeout(300);
		await composer.click();
		await page.keyboard.type('帮我检查一下配置');
		await page.getByTestId('composer-ghost-text').waitFor({ timeout: 5000 });
		const first = await asked();
		assert.equal(first.length, 1, '正常输入照常补全');
		assert.match(first[0], /帮我检查一下配置/);
		assert.match(first[0], /••••••/);
		assert.deepEqual(secrets.filter(value => first[0].includes(value.slice(6, 14))), [], '上下文里的密钥已遮住');
		// 逐字输入到一半停下，也不能把半截密钥发出去
		await page.keyboard.type(` ${K.sent.slice(0, 12)}`);
		await page.waitForTimeout(700);
		await paste(K.sent.slice(12));
		await page.waitForTimeout(700);
		assert.equal(await page.getByTestId('composer-ghost-text').count(), 0);
		assert.ok((await asked()).every(body => !body.includes(K.sent.slice(3, 9))), '草稿里的密钥没有发出');
		const before = (await asked()).length;
		await page.keyboard.press('Backspace');
		await page.keyboard.type('和日志');
		await page.getByTestId('composer-ghost-text').waitFor({ timeout: 5000 });
		assert.ok((await asked()).length > before, '移除密钥后恢复补全');
		await page.evaluate(() => { window.fetch = window.__fetch; });
		await composer.fill('');
	});

	await step('输入框：粘贴后立即遮盖，光标、撤销、重做、剪切粘回都正常', async () => {
		await composer.click();
		await page.keyboard.type('用这个 ');
		await paste(K.sent);
		assert.equal(await composer.inputValue(), `用这个 sk-${K.sent[3]}••••••`);
		assert.deepEqual(await leaks(page), []);
		await page.keyboard.type(' 测试');
		assert.equal(await composer.inputValue(), `用这个 sk-${K.sent[3]}•••••• 测试`);
		assert.match(await box.getByRole('status').innerText(), /已遮盖 1 处/);
		await h.shot(page, 'light-zh-composer.png');
		// 光标移到密钥前插入文字
		await page.keyboard.press('Home');
		await page.keyboard.type('请');
		assert.equal(await composer.evaluate(field => field.selectionStart), 1);
		// 方向键一次越过整个密钥
		for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
		await page.keyboard.press('ArrowRight');
		assert.equal(await composer.evaluate(field => field.selectionStart), 5 + 4 + 6);
		// 退格删掉整个密钥，撤销恢复
		await page.keyboard.press('Backspace');
		assert.equal(await composer.inputValue(), '请用这个  测试');
		await page.keyboard.press('Meta+z');
		assert.match(await composer.inputValue(), /•••••• 测试$/);
		await page.keyboard.press('Meta+Shift+z');
		assert.equal(await composer.inputValue(), '请用这个  测试');
		await page.keyboard.press('Meta+z');
		assert.deepEqual(await leaks(page), []);
	});

	await step('输入框：输入法组字期间不改动内容，上屏后正常', async () => {
		await page.keyboard.press('End');
		const cdp = await page.context().newCDPSession(page);
		for (const part of ['w', 'wo', 'wo m']) await cdp.send('Input.imeSetComposition', { text: part, selectionStart: part.length, selectionEnd: part.length });
		assert.match(await composer.inputValue(), /测试wo m$/);
		await cdp.send('Input.insertText', { text: '我们' });
		assert.match(await composer.inputValue(), /测试我们$/);
		assert.equal(await composer.evaluate(field => field.selectionStart === field.value.length), true);
		assert.deepEqual(await leaks(page), []);
	});

	await step('输入框：点「显示密钥」临时显示，离开输入框后恢复', async () => {
		const toggle = box.locator('[data-secret-reveal]');
		await toggle.click();
		assert.ok((await composer.inputValue()).includes(K.sent));
		assert.equal(await composer.evaluate(field => document.activeElement === field), true, '焦点还在输入框');
		await h.shot(page, 'light-zh-composer-revealed.png');
		await composer.evaluate(field => field.blur());
		await page.waitForTimeout(50);
		assert.deepEqual(await leaks(page), []);
	});

	const expected = `请用这个 ${K.sent} 测试我们`;
	await step('发送：模型收到的请求和本地保存的内容与输入完全一致，流式回复全程不出现明文', async () => {
		const body = `好的，你的 key 是 ${K.stream}，\n\n配置：\n\n\`\`\`env\nDB_PASSWORD=${K.streamPassword}\n\`\`\`\n\n已经检查完了，可以使用。`;
		script = () => { const parts = []; for (let i = 0; i < body.length; i += 3) parts.push({ content: body.slice(i, i + 3), wait: 12 }); return parts; };
		await page.evaluate(values => {
			window.__seen = [];
			const heads = values.map(value => value.slice(3, 11));
			const check = () => { const now = document.body.textContent; for (const head of heads) if (now.includes(head)) window.__seen.push(head); };
			new MutationObserver(check).observe(document.body, { subtree: true, childList: true, characterData: true });
		}, [K.stream, K.streamPassword, K.sent]);
		requests.length = 0;
		await composer.click();
		await page.keyboard.press('Enter');
		await page.getByText('已经检查完了').last().waitFor({ timeout: 30000 });
		await page.waitForTimeout(700);
		assert.deepEqual(await page.evaluate(() => window.__seen), [], '流式过程中没有闪出明文');
		assert.deepEqual(await leaks(page), []);
		const main = requests.map(item => JSON.parse(item.body)).find(item => item.stream);
		const lastUser = main.messages.filter(message => message.role === 'user').at(-1);
		const flat = typeof lastUser.content === 'string' ? lastUser.content : lastUser.content.map(part => part.text ?? '').join('');
		assert.ok(flat.includes(expected), '模型收到原文');
		// 打码后的文字只允许出现在智能补全的请求里（它的上下文是故意遮住的），对话和标题请求都用原文。
		const completion = item => item.url.endsWith('/tochat/suggest') || item.body.includes('智能输入补全助手');
		assert.deepEqual(requests.filter(item => !completion(item) && item.body.includes('••••••')).map(item => item.url), [], '对话请求里没有打码后的文字');
		assert.deepEqual(requests.filter(item => completion(item) && secrets.some(value => item.body.includes(value.slice(6, 14)))).map(item => item.url), [], '补全请求里没有明文');
		const saved = h.store.loadSessionRecord(seeded);
		assert.equal(saved.display.filter(message => message.role === 'user').at(-1).content.find(block => block.type === 'text').text, expected);
		assert.equal(saved.display.at(-1).content.filter(block => block.type === 'text').map(block => block.text).join(''), body);
		assert.ok(!JSON.stringify(saved).includes('••••••'), '保存的内容里没有打码后的文字');
		assert.deepEqual(saved.display.slice(0, 2).map(message => message.content), JSON.parse(JSON.stringify(history)).map(message => message.content), '原有消息没有改动');
		await h.shot(page, 'light-zh-stream-done.png');
	});

	await step('权限确认卡：命令里的密钥遮盖，可以显示；批准后执行的是原命令', async () => {
		const file = join(project, 'mask-proof.txt');
		let turn = 0;
		script = () => turn++ === 0
			? [{ tool_calls: [{ index: 0, id: 'call_mask', type: 'function', function: { name: 'Bash', arguments: JSON.stringify({ command: `printf %s "${K.command}" > mask-proof.txt` }) } }] }, { finish: 'tool_calls' }]
			: [{ content: '写好了。' }];
		await composer.click();
		await page.keyboard.type('写入文件');
		await page.keyboard.press('Enter');
		const card = page.locator('[data-confirm-card]');
		await card.waitFor({ timeout: 20000 });
		assert.deepEqual(await leaks(page), []);
		await h.shot(page, 'light-zh-confirm.png');
		await card.locator('[data-secret-reveal]').click();
		assert.ok((await card.innerText()).includes(K.command));
		await card.locator('[data-secret-reveal]').click();
		// 回复框同样打码，数字键仍能作答
		await card.locator('[data-choice-reply]').fill(`密码：${K.password}`);
		assert.deepEqual(await leaks(page), []);
		await card.locator('[data-choice-reply]').fill('');
		await card.locator('[data-choice-option="1"]').click();
		await page.getByText('写好了').last().waitFor({ timeout: 20000 });
		assert.ok(existsSync(file), `命令已执行：${JSON.stringify(h.store.loadSessionRecord(seeded).display.at(-1).content.filter(block => block.type === 'tool_result'))}`);
		assert.equal(readFileSync(file, 'utf8'), K.command);
		assert.deepEqual(await leaks(page), []);
	});
	assert.deepEqual(errors, []);
	await page.close();

	for (const [locale, theme, name, width] of [['zh', 'dark', '显示密钥', 1280], ['en', 'light', 'Show key', 1280], ['en', 'dark', 'Show key', 760]]) {
		await step(`${locale} / ${theme} / ${width}px`, async () => {
			const opened = await open({ locale, theme, viewport: { width, height: 800 } });
			current = opened.page;
			await opened.page.locator('[data-secret-reveal]').first().waitFor();
			assert.equal((await opened.page.locator('[data-secret-reveal]').first().innerText()).trim(), name);
			await opened.page.locator('#tour-chat-textarea').first().click();
			await opened.page.locator('#tour-chat-textarea').first().evaluate((field, value) => { field.focus(); document.execCommand('insertText', false, value); }, `password: ${K.password}`);
			assert.deepEqual(await leaks(opened.page), []);
			assert.equal(await opened.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '没有横向溢出');
			await h.shot(opened.page, `${theme}-${locale}-${width}.png`);
			assert.deepEqual(opened.errors, []);
			await opened.page.close();
		});
	}
	console.log(`全部通过：${steps.length} 项`);
} catch (error) {
	failed = error;
	console.error(error);
	await h.shot(current, 'failure.png')?.catch(() => {});
} finally {
	await h.close();
	rmSync(project, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
