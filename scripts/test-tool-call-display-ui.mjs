// 隔离本地会话验证工具调用的分组折叠、子条目折叠和各类详情卡片（命令、网页搜索、文件创建/编辑、
// MCP、看图、失败、中断、遗留的未完成调用），并截取深浅色截图。不调用真实模型，不访问任何外部网络。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const chrome = [process.env.TORA_CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(path => path && existsSync(path));
if (!chrome) throw new Error('找不到 Chrome/Chromium');
const shots = process.env.TOOL_SHOTS || join(tmpdir(), 'covey-tool-call-shots');
mkdirSync(shots, { recursive: true });
const testHome = mkdtempSync(join(tmpdir(), 'tora-tool-display-'));
process.env.TORA_HOME = testHome;
const { startASAPIServer } = await import('../packages/core/src/asapi/server.js');
const { loadSessionRecord, saveSessionRecord } = await import('../packages/core/src/asapi/store.js');
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
const server = await startASAPIServer({ port: 0 });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });

/** 一张能看清的计算器小图，用来代替真实截图。 */
async function sampleImage(label) {
	const page = await browser.newPage({ viewport: { width: 160, height: 160 } });
	await page.setContent(`<div style="width:160px;height:160px;display:grid;place-items:center;background:linear-gradient(135deg,#dfe3ea,#c9ced8)"><div style="width:96px;height:120px;border-radius:14px;background:#4f6d93;display:grid;grid-template-rows:34px 1fr;padding:8px;box-sizing:border-box"><div style="background:#cfe3c4;border-radius:4px;font:600 18px monospace;text-align:right;padding:4px 6px">${label}</div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:6px">${'<span style="background:#eef1f5;border-radius:3px;height:12px"></span>'.repeat(12)}</div></div></div>`);
	const png = await page.screenshot({ type: 'png' });
	await page.close();
	return png.toString('base64');
}

try {
	const agentId = (await (await fetch(`${base}/agent/`)).json()).agents[0].id;
	const { session_id: sessionId } = await (await fetch(`${base}/sessions/`, {
		method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ agent_id: agentId }),
	})).json();
	const record = loadSessionRecord(sessionId);
	const start = '2026-12-21T12:00:00.000Z';
	const end = '2026-12-21T12:00:41.000Z';
	const text = (id, value) => ({ id, type: 'text', text: value, created_at: start, finished_at: end });
	const call = (id, name, input, at = start) => ({ id, type: 'tool_call', name, input: JSON.stringify(input), state: 'finished', created_at: at, finished_at: at });
	const result = (id, name, output, extra = {}) => ({ id, type: 'tool_result', name, output: typeof output === 'string' ? [text(`${id}-out`, output)] : output, state: 'success', created_at: start, finished_at: end, ...extra });
	const image = async (id, label) => ({ id: `${id}-img`, type: 'data', name: `calc-${label}.png`, source: { type: 'base64', media_type: 'image/png', data: await sampleImage(label) }, created_at: start });

	const shellCommand = `pwd && uname -srm && date '+%Y-%m-%d %H:%M:%S %Z' && printf 'shell test: %s\\n' "$((6*7))" && ls -A`;
	const search = `搜索「octocat Hello-World example」共 4 条：\n\n1. Example Domains\n   https://example.com/\n   This domain is for use in documentation examples.\n\n2. GitHub - octocat/Hello-World: My first repository\n   https://github.com/octocat/Hello-World\n   My first repository on GitHub!\n\n3. IANA-managed Reserved Domains\n   https://www.iana.org/domains/reserved\n\n4. octocat’s gists · GitHub\n   https://gist.github.com/octocat`;
	const mcpJson = JSON.stringify({ total_count: 1, incomplete_results: false, items: [{ id: 1296269, full_name: 'octocat/Hello-World', private: false, stargazers_count: 3100, description: 'My first repository on GitHub!' }] });

	const reply = assistantMsgShell('tool-display-reply');
	reply.created_at = start;
	reply.finished_at = end;
	reply.content = [
		text('progress', '我先在终端里确认环境，再搜索示例仓库。'),
		call('bash-ok', 'Bash', { command: shellCommand, description: '检查环境' }),
		result('bash-ok', 'Bash', 'exit_code: 0\n/Users/demo/Documents/new-chat-5\nDarwin 27.3.0 arm64\n2026-12-21 22:40:39 +08\nshell test: 42\noutputs\nwork'),
		call('web', 'WebSearch', { query: 'octocat Hello-World example GitHub test repository' }),
		result('web', 'WebSearch', search),
		call('mcp', 'mcp__github__search_repositories', { query: 'Hello-World in:name user:octocat' }),
		result('mcp', 'mcp__github__search_repositories', mcpJson),
		call('write', 'Write', { path: 'work/tool-probe-7a31.txt', content: '工具测试 6 × 7 = 42\n' }),
		result('write', 'Write', '已创建 work/tool-probe-7a31.txt', { metadata: { diff: '--- /dev/null\n+++ b/work/tool-probe-7a31.txt\n@@ -0,0 +1 @@\n+工具测试 6 × 7 = 42', added: 1, removed: 0 } }),
		call('edit', 'Edit', { path: 'src/calc.ts', old_string: 'return a + b;', new_string: 'return a * b;' }),
		result('edit', 'Edit', '已修改 src/calc.ts', { metadata: { diff: '--- a/src/calc.ts\n+++ b/src/calc.ts\n@@ -1,3 +1,3 @@\n export function calc(a: number, b: number) {\n-\treturn a + b;\n+\treturn a * b;\n }', added: 1, removed: 1 } }),
		call('img-1', 'Read', { path: 'outputs/calc-1.png' }),
		result('img-1', 'Read', [text('img-1-meta', '图片 outputs/calc-1.png（PNG，160×160）'), await image('img-1', '42')]),
		call('img-2', 'Read', { path: 'outputs/calc-2.png' }),
		result('img-2', 'Read', [text('img-2-meta', '图片 outputs/calc-2.png（PNG，160×160）'), await image('img-2', '6×7')]),
		call('bash-fail', 'Bash', { command: 'ls missing-folder' }),
		result('bash-fail', 'Bash', 'exit_code: 1\nls: missing-folder: No such file or directory'),
		call('bash-stop', 'Bash', { command: 'sleep 30' }),
		result('bash-stop', 'Bash', '命令已被用户中止。\nexit_code: -1\n[命令已被用户中止]', { state: 'interrupted' }),
		text('conclusion', '工具检查完成：命令、搜索、文件和图片都正常。'),
	];

	const now = new Date().toISOString();
	const running = assistantMsgShell('tool-display-running');
	running.created_at = now;
	running.content = [
		call('run-read', 'Read', { path: 'README.md' }, now),
		result('run-read', 'Read', '     1\t# Demo\n     2\tA sample project.'),
		{ ...call('run-bash', 'Bash', { command: 'npm test -- --watch=false' }, now), finished_at: null },
	];
	record.display = [userMsg('测试一下各种工具调用'), reply, userMsg('再跑一次测试'), running];
	saveSessionRecord(record);

	const page = await browser.newPage({ viewport: { width: 1180, height: 1500 }, locale: 'zh-CN', deviceScaleFactor: 2 });
	// 只允许本地服务：任何外部请求（包括来源站点图标）都在测试里就地返回 404。
	await page.context().route(url => !/^(127\.0\.0\.1|localhost)$/.test(url.hostname) && !/^(data|blob):/.test(url.protocol) && url.hostname !== 'api.cogniticteam.com', route => route.fulfill({ status: 404, body: '' }));
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.addInitScript(() => {
		window.toraWindow = {
			isMaximized: () => false, onMaximizeChange: () => {}, getSystemLocale: () => 'zh-CN',
			reportLanguage: () => {}, reportTheme: () => {}, getRequiredUpdate: () => null,
			onRequiredUpdate: () => () => {}, refreshAccount: async () => {},
			openFolderDialog: async () => null, onMenuCommand: () => () => {}, getAppVersion: () => '1.0.0',
		};
		Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.__copiedText = value; } } });
	});
	await page.goto(base + '/', { waitUntil: 'commit' });
	// 后注册的路由优先：先放兜底 404，再放具体的模拟接口。
	await page.route(url => url.hostname === 'api.cogniticteam.com', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"not mocked in tests"}' }));
	for (const path of ['/auth/me', '/models', '/polls/config', '/account/messages', '/account/events-ticket']) {
		const value = path === '/auth/me' ? { id: 'tool-test', username: 'tool-test' }
			: path === '/models' ? { models: [] }
			: path === '/polls/config' ? { enabled: true, entryVisible: true }
			: path === '/account/messages' ? { messages: [], unread: 0 }
			: { ticket: 'tool-test-ticket' };
		await page.route(`https://api.cogniticteam.com${path}`, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) }));
	}
	await page.routeWebSocket('wss://api.cogniticteam.com/account/events*', socket => { socket.onMessage(message => { if (message === 'ping') socket.send('pong'); }); });
	const setup = async (theme, language) => page.evaluate(({ serverUrl, theme, language }) => {
		localStorage.setItem('server_url', serverUrl);
		localStorage.setItem('tora_auth_token', 'tool-test-token');
		localStorage.setItem('username', 'tool-test');
		localStorage.setItem('tora.theme', theme);
		localStorage.setItem('tora_language_preference', language);
		localStorage.setItem('tora:first-run:intro:v1', '1');
		localStorage.setItem('tora:first-run:tour:v1', '1');
		localStorage.setItem('tora:first-use-consent:v1', JSON.stringify({ terms: true, privacy: true, crossBorder: true }));
	}, { serverUrl: base, theme, language });

	const openAll = async () => {
		const assistant = page.locator('[data-role="assistant"]').filter({ hasText: '工具检查完成' }).first();
		await assistant.waitFor({ state: 'visible', timeout: 15000 }).catch(async error => {
			await page.screenshot({ path: join(shots, 'failure.png') });
			throw new Error(`${error.message}\n页面错误：${errors.join(' | ')}`);
		});
		await assistant.locator('[data-task-process] > button').first().click();
		const group = assistant.locator('[data-tool-call-group]');
		await group.waitFor({ state: 'visible' });
		return { assistant, group };
	};

	// 1. 简体中文 · 浅色
	await setup('light', 'zh-CN');
	await page.goto(`${base}/chat/${agentId}/${sessionId}`, { waitUntil: 'domcontentloaded' });
	const { assistant, group } = await openAll();
	assert.equal(await group.getAttribute('data-state'), 'closed', '历史记录的工具组默认折叠');
	const header = group.locator('> button');
	const title = (await header.innerText()).replace(/\s+/g, ' ');
	assert.match(title, /运行了 3 条命令/);
	assert.match(title, /搜索了 1 次网页|搜索了网页/);
	assert.match(title, /使用了 GitHub 集成/);
	assert.match(title, /编辑了 2 个文件/);
	assert.match(title, /查看了 2 张图像/);
	assert.match(title, /1 项失败/);
	assert.match(title, /\+2 -1/);
	await header.click();
	const details = group.locator('[data-tool-call-details]');
	await details.waitFor({ state: 'visible' });
	const rowText = async id => (await details.locator(`[data-tool-call-id="${id}"]`).first().innerText()).replace(/\s+/g, ' ');
	assert.match(await rowText('bash-ok'), /^已运行 pwd && uname/);
	assert.match(await rowText('web'), /已搜索网页：\s*octocat Hello-World/);
	assert.match(await rowText('mcp'), /Search repositories GitHub/);
	assert.match(await rowText('write'), /已创建 tool-probe-7a31\.txt \+1 -0/);
	assert.match(await rowText('edit'), /已编辑 calc\.ts \+1 -1/);
	assert.match(await rowText('img-1'), /已查看 2 张图像/);
	assert.match(await rowText('bash-fail'), /失败/);
	assert.match(await rowText('bash-stop'), /已中断/);
	assert.equal(await details.locator('[data-testid="tool-result-media"] img').count(), 2, '连续看图合并为一行并显示缩略图');

	for (const id of ['bash-ok', 'web', 'write', 'mcp']) await details.locator(`[data-tool-call-id="${id}"]`).click();
	const shell = details.locator('[data-tool-detail]').filter({ hasText: 'Shell' }).first();
	await shell.waitFor({ state: 'visible' });
	assert.match(await shell.innerText(), /\$ pwd/);
	assert.match(await shell.innerText(), /shell test: 42/);
	assert.match(await shell.innerText(), /成功/);
	assert.equal(await details.locator('[data-web-sources] a').count(), 4, '网页搜索显示来源胶囊');
	assert.equal(await details.locator('[data-web-sources] a').first().getAttribute('href'), 'https://example.com/');
	const fileCard = details.locator('[data-tool-detail]').filter({ hasText: 'tool-probe-7a31.txt' }).first();
	assert.match(await fileCard.innerText(), /工具测试 6 × 7 = 42/);
	await fileCard.getByRole('button', { name: '复制' }).click();
	assert.equal(await page.evaluate(() => window.__copiedText), '工具测试 6 × 7 = 42\n', '复制文件内容');
	assert.ok(await details.locator('[data-json-block]').filter({ hasText: '"full_name": "octocat/Hello-World"' }).count() > 0, 'MCP 结果以 JSON 代码块显示');
	await page.waitForTimeout(350);
	await assistant.screenshot({ path: join(shots, 'tool-calls-zh-light.png') });
	await header.evaluate(element => element.scrollIntoView({ block: 'center' }));
	await page.waitForTimeout(300);
	await page.screenshot({ path: join(shots, 'tool-calls-zh-light-top.png') });

	await details.locator('[data-tool-call-id="bash-fail"]').click();
	const failCard = details.locator('[data-tool-detail]').filter({ hasText: 'missing-folder' }).last();
	assert.match(await failCard.innerText(), /退出码 1/);

	// 回复已结束但没有结果的调用（中途关闭、旧记录）按已中断显示，不再一直转圈。
	const stale = page.locator('[data-role="assistant"]').last();
	await stale.locator('[data-task-process] > button').first().click();
	await stale.locator('[data-tool-call-group] > button').click();
	assert.match(await stale.locator('[data-tool-call-id="run-bash"]').innerText(), /已中断/);
	assert.equal(await stale.locator('[data-tool-call-group] .animate-spin').count(), 0);

	// 2. 简体中文 · 深色
	await setup('dark', 'zh-CN');
	await page.reload({ waitUntil: 'domcontentloaded' });
	const dark = await openAll();
	await dark.group.locator('> button').click();
	const darkDetails = dark.group.locator('[data-tool-call-details]');
	for (const id of ['bash-ok', 'web', 'write', 'mcp']) await darkDetails.locator(`[data-tool-call-id="${id}"]`).click();
	await page.waitForTimeout(350);
	await dark.assistant.screenshot({ path: join(shots, 'tool-calls-zh-dark.png') });
	await dark.group.locator('> button').evaluate(element => element.scrollIntoView({ block: 'center' }));
	await page.waitForTimeout(300);
	await page.screenshot({ path: join(shots, 'tool-calls-zh-dark-top.png') });

	// 3. 英文与繁体中文文案
	for (const [language, expected] of [['en-US', /Ran 3 commands, searched the web, used GitHub, edited 2 files, viewed 2 images/], ['zh-TW', /執行了 3 條命令，搜尋了 1 次網頁，使用了 GitHub 整合，編輯了 2 個檔案，檢視了 2 張圖像/]]) {
		await setup('dark', language);
		await page.reload({ waitUntil: 'domcontentloaded' });
		const done = page.locator('[data-role="assistant"]').filter({ hasText: '工具检查完成' }).first();
		await done.waitFor({ state: 'visible' });
		await done.locator('[data-task-process] > button').first().click();
		const localized = done.locator('[data-tool-call-group]');
		assert.match((await localized.locator('> button').innerText()).replace(/\s+/g, ' '), expected);
		await localized.locator('> button').click();
		if (language === 'en-US') {
			assert.match((await localized.locator('[data-tool-call-id="bash-ok"]').innerText()).replace(/\s+/g, ' '), /^Ran pwd/);
			await localized.locator('[data-tool-call-id="bash-ok"]').click();
			await page.waitForTimeout(300);
			await localized.locator('> button').evaluate(element => element.scrollIntoView({ block: 'start' }));
			await page.waitForTimeout(300);
			await page.screenshot({ path: join(shots, 'tool-calls-en-dark.png') });
		}
	}

	assert.deepEqual(errors, []);
	console.log(`工具调用分组折叠、子条目折叠、Shell/网页来源/文件 diff/MCP JSON/看图卡片、失败中断与进行中状态、三语文案：通过\n截图：${shots}`);
} finally {
	await browser.close();
	server.closeAllConnections?.();
	await Promise.race([new Promise(resolve => server.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
	rmSync(testHome, { recursive: true, force: true });
}
