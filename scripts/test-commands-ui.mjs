// Headless check of the network approval and of background commands, from the model's call to the process: the local
// service, the sandbox and the server the command starts are real, the model is scripted. No window, nothing leaves this
// computer. Needs local ports and the macOS sandbox, so run it outside a sandbox. Build the frontend first.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('commands', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { stopAllJobs } = await import('../packages/core/src/tools/background.js');
saveConfig({ hooksEnabled: false, injectProjectContext: false, mcpServers: {}, permissionRules: [] });
const made = await (await fetch(`${h.base}/credential/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } }) })).json();
const chosen = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model', parameters: { contextSize: 131072 } };
const work = realpathSync(mkdtempSync(join(tmpdir(), 'covey-ui-work-')));
writeFileSync(join(work, 'server.mjs'), `import { createServer } from 'node:http';\ncreateServer((q, s) => { console.log(q.method + ' ' + q.url + ' 200'); s.end('hello'); }).listen(0, '127.0.0.1', function () { console.log('ready on http://127.0.0.1:' + this.address().port); });\n`);
writeFileSync(join(work, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.mjs' } }));

let serial = 0;
const textOf = message => typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? '');
const use = (name, args) => ({ tool_calls: [{ id: `c${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
function model(respond) {
	const seen = [];
	setModelFetcher(async (_url, init) => {
		const body = JSON.parse(init.body);
		if (!body.messages.some(m => m.role === 'system')) return Response.json({ choices: [{ message: { role: 'assistant', content: '[]' } }] });
		seen.push(body);
		return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...respond(seen.length, textOf(body.messages.at(-1)), body) } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
	});
	return seen;
}
const agent = await h.agent();
async function chat(name, options, mode = 'auto') {
	const id = await h.seedSession({ agentId: agent.id, name, config: { cwd: work, chat_model_config: chosen, model_source: 'custom' } });
	const record = h.store.loadSessionRecord(id); record.state.permission_mode = mode; h.store.saveSessionRecord(record);
	const { page, errors } = await h.openPage(options);
	page.setDefaultTimeout(12_000);
	await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
	const box = page.locator('#tour-chat-textarea'); await box.waitFor();
	return { id, page, errors, send: async text => { await box.fill(text); await page.locator('#tour-send-button').click(); } };
}
let page = null;
try {
	for (const [name, options, ask, done] of [
		['zh-light', { locale: 'zh', theme: 'light' }, '启动这个项目', '网页服务已经启动。'],
		['en-dark', { locale: 'en', theme: 'dark' }, 'Start this project', 'The web server is running.'],
		...['zh-TW', 'fr', 'es', 'ru', 'ar'].map((language, i) => [language, { locale: 'zh', theme: i % 2 ? 'light' : 'dark', storage: { tora_language_preference: language } }, 'Start', 'OK']),
	]) {
		const seen = model((n, last) => n === 1 ? use('Bash', { command: 'npm run dev', background: true, network: 'local' })
			: n === 2 ? use('Bash', { command: `curl -s ${/http:\/\/[\d.:]+/.exec(last)[0]}/`, network: 'local' }) : { content: done });
		const c = await chat(name, options); page = c.page;
		await c.send(ask);
		const card = page.locator('[data-confirm-card]'); await card.waitFor();
		assert.equal(await card.locator('[data-confirm-caution]').getAttribute('data-confirm-caution'), 'networkLocal');
		assert.equal(await card.locator('[data-choice-option]').count(), 3, 'no "always in this folder" for the network');
		await page.waitForTimeout(300); await h.shot(page, `card-local-${name}.png`);
		await card.locator('[data-choice-option="2"]').click(); // for this conversation: the second command does not ask
		const strip = page.getByTestId('running-commands'); await strip.waitFor();
		await page.getByText(done, { exact: true }).waitFor();
		assert.match(textOf(seen[2].messages.at(-1)), /^exit_code: 0\nhello/, 'the agent reaches the server it started');
		await strip.getByTestId('running-command').locator('button').first().click();
		await strip.getByText(/GET \/ 200/).waitFor();
		await page.waitForTimeout(300); await h.shot(page, `running-${name}.png`);
		await strip.getByTestId('running-command').locator('button').last().click();
		await strip.waitFor({ state: 'detached' });
		assert.deepEqual(c.errors, []); await page.close();
	}
	// Refused: nothing goes online, the task goes on, and the same command without the network still works.
	{
		const seen = model(n => n === 1 ? use('Bash', { command: 'npm install left-pad', network: 'internet' }) : { content: '没有安装依赖，其余部分已完成。' });
		const c = await chat('refused', { locale: 'zh', theme: 'light' }); page = c.page;
		await c.send('安装依赖'); const card = page.locator('[data-confirm-card]'); await card.waitFor();
		assert.equal(await card.locator('[data-confirm-caution]').getAttribute('data-confirm-caution'), 'networkInternet');
		await page.waitForTimeout(300); await h.shot(page, 'card-internet-zh.png');
		await card.locator('[data-choice-option="3"]').click(); await page.getByText('没有安装依赖，其余部分已完成。').waitFor();
		assert.match(textOf(seen[1].messages.at(-1)), /用户没有允许这条命令使用网络/); await page.close();
	}
	// Stopping the reply ends what it started.
	{
		model(n => n === 1 ? use('Bash', { command: 'sleep 300', background: true }) : use('Bash', { command: 'sleep 200' }));
		const c = await chat('stopped', { locale: 'zh', theme: 'light' }); page = c.page;
		await c.send('运行'); await page.getByTestId('running-commands').waitFor();
		await fetch(`${h.base}/sessions/${c.id}/interrupt`, { method: 'POST' });
		await page.getByTestId('running-commands').waitFor({ state: 'detached' }); await page.close();
	}
	console.log('commands: ok');
} catch (error) { if (page) await h.shot(page, 'failed.png').catch?.(() => {}); throw error; }
finally { await stopAllJobs(); await h.close(); rmSync(work, { recursive: true, force: true }); }
