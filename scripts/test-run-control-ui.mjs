// Headless check of what a person can do to a running task: add to it, pause, continue, and see sub-agents
// and scoped permissions. The local service is real, the model is scripted. No window, no network.
// Needs local ports, so run it outside a sandbox. Build the frontend first.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('run-control', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
saveConfig({ hooksEnabled: false, injectProjectContext: false, persistentShell: false, mcpServers: {}, permissionRules: [] });
const made = await (await fetch(`${h.base}/credential/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } }) })).json();
const chosen = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model', parameters: { contextSize: 131072 } };

let serial = 0;
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `c${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
const say = content => ({ content });
const textOf = message => typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? '');
const all = body => body.messages.map(textOf).join('\n');
function gate() { let open; const promise = new Promise(done => { open = done; }); return { promise, open }; }
function model(respond) {
	const requests = { main: [], child: [] };
	setModelFetcher(async (_url, init) => {
		const body = JSON.parse(init.body);
		if (!body.messages.some(m => m.role === 'system') || /记忆提炼器/.test(textOf(body.messages[0]))) return Response.json({ choices: [{ message: { role: 'assistant', content: '[]' } }] });
		const who = textOf(body.messages.find(m => m.role === 'user')).startsWith('CHILD') ? 'child' : 'main';
		requests[who].push(body);
		return Response.json({ choices: [{ message: { role: 'assistant', content: '', ...await respond(body, requests[who].length, who) } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
	});
	return requests;
}

let open = null; // for a picture of what was on screen when a check fails
const work = realpathSync(mkdtempSync(join(tmpdir(), 'covey-ui-work-')));
writeFileSync(join(work, 'greeting.js'), 'export const hello = () => "hi";\n');
execFileSync('git', ['init', '-q'], { cwd: work });
try {
	const agent = await h.agent();
	const chat = async (name, mode, options = {}) => {
		const id = await h.seedSession({ agentId: agent.id, name, config: { cwd: work, chat_model_config: chosen, model_source: 'custom' } });
		const record = h.store.loadSessionRecord(id);
		record.state.permission_mode = mode;
		h.store.saveSessionRecord(record);
		const { page, errors } = await h.openPage(options);
		page.setDefaultTimeout(10_000);
		open = page;
		await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
		const box = page.locator('#tour-chat-textarea');
		await box.waitFor();
		return { id, page, errors, type: async text => { await box.fill(text); await page.locator('#tour-send-button, [data-testid=queue-send]').click(); } };
	};

	for (const [locale, theme] of [['zh', 'light'], ['en', 'dark']]) {
		const zh = locale === 'zh';
		const first = gate();
		const requests = model(async (body, n) => {
			if (n === 1) return { ...use(['Read', { path: 'greeting.js' }]), content: zh ? '先看一下现有的写法。' : 'Let me look at the current code first.' };
			if (n === 2) { await first.promise; return use(['Write', { path: 'a.txt', content: 'a' }]); }
			if (n === 3) return use(['Write', { path: 'b.txt', content: all(body).includes('zh-only') ? 'zh' : 'x' }]);
			return say(zh ? '两个文件都写好了。' : 'Both files are written.');
		});
		const c = await chat(`control-${locale}`, 'accept_edits', { locale, theme });
		await c.type(zh ? '写 a.txt 和 b.txt' : 'Write a.txt and b.txt');
		await c.page.getByTestId('pause-run').waitFor();
		await c.type(zh ? '第二个文件只写中文 zh-only' : 'The second file is zh-only');
		await c.page.getByTestId('queued-message').waitFor();
		await c.page.getByTestId('queued-message').hover();
		await h.shot(c.page, `queued-${locale}.png`);
		await c.page.getByTestId('queue-steer').click();
		await c.page.getByTestId('queued-message').waitFor({ state: 'detached' });
		await c.page.getByTestId('pause-run').click();
		await c.page.locator('[data-run-stage="pausing"]').waitFor();
		first.open();
		await c.page.locator('[data-run-stage="paused"]').waitFor();
		assert.equal(requests.main.length, 2, 'nothing is asked of the model while paused');
		await h.shot(c.page, `paused-${locale}.png`);
		await c.page.getByTestId('pause-run').click();
		await c.page.locator('[data-steer-message]').waitFor();
		await c.page.getByText(zh ? '两个文件都写好了。' : 'Both files are written.').waitFor();
		assert.equal(readFileSync(join(work, 'b.txt'), 'utf8'), 'zh');
		await c.page.locator('#tour-send-button').waitFor();
		assert.equal(await c.page.getByTestId('pause-run').count(), 0);
		assert.equal(await c.page.locator('[data-steer-message]').count(), 1, 'the added message stays readable with the steps folded');
		await h.shot(c.page, `finished-${locale}.png`);
		await c.page.reload({ waitUntil: 'domcontentloaded' });
		await c.page.locator('[data-steer-message]').waitFor();
		assert.deepEqual(c.errors, []);
		await c.page.close();
	}

	// Sub-agents: what they are doing, and their changes before and after they are taken over.
	const busy = gate();
	model(async (body, n, who) => {
		if (who === 'child') {
			const developer = all(body).includes('CHILD 改');
			if (body.messages.some(m => m.role === 'tool')) { await busy.promise; return say(developer ? '改好了，语法检查通过。' : 'greeting.js:1 导出 hello。'); }
			return developer ? use(['Edit', { path: 'greeting.js', old_string: '"hi"', new_string: '"你好"' }]) : use(['Grep', { pattern: 'hello' }]);
		}
		if (n === 1) return use(['Subagent', { role: 'explorer', name: '找调用方', prompt: 'CHILD 查 hello 在哪里用到' }], ['Subagent', { role: 'developer', name: '改问候语', prompt: 'CHILD 改问候语为中文' }]);
		if (n === 2) return use(['ApplyChanges', { id: /变更 (chg_\w+)/.exec(all(body))[1] }]);
		return say('问候语已改成中文。');
	});
	const s = await chat('agents', 'auto');
	await s.type('把问候语改成中文');
	await s.page.locator('[data-subagent-step]').nth(1).waitFor();
	await s.page.waitForTimeout(700); // the words fade in
	assert.doesNotMatch(await s.page.locator('body').innerText(), /tool\.display/i, 'every label is translated');
	await h.shot(s.page, 'subagents-running.png');
	busy.open();
	await s.page.getByText('问候语已改成中文。').waitFor();
	assert.match(readFileSync(join(work, 'greeting.js'), 'utf8'), /你好/);
	await s.page.locator('[data-task-process] button').first().click();
	for (const row of await s.page.locator('[data-tool-call-group] button').all()) await row.click();
	await s.page.waitForTimeout(700);
	assert.doesNotMatch(await s.page.locator('body').innerText(), /tool\.display/i);
	await h.shot(s.page, 'subagents-done.png');
	assert.deepEqual(s.errors, []);
	await s.page.close();

	// The card says how far an answer reaches, and it reaches exactly that far.
	model((_body, n) => n === 1 ? use(['Bash', { command: 'touch made.txt' }]) : say('建好了。'));
	const p = await chat('permission', 'default');
	await p.type('建一个文件');
	const card = p.page.locator('[data-confirm-card]');
	await card.waitFor();
	assert.equal(await card.getByText('在这个文件夹里始终允许').count(), 1);
	await h.shot(p.page, 'confirm-scope.png');
	await card.getByText('在这个文件夹里始终允许').click();
	await p.page.getByText('建好了。').waitFor();
	const { rules } = await (await fetch(`${h.base}/permission/rules`)).json();
	assert.deepEqual(rules.map(rule => [rule.rule_content, rule.cwd]), [['touch made.txt', work]]);
	assert.deepEqual(p.errors, []);
	console.log('run control UI: ok');
} catch (error) {
	if (open && !open.isClosed()) await h.shot(open, 'failed.png');
	throw error;
} finally {
	setModelFetcher(null);
	await h.close();
	rmSync(work, { recursive: true, force: true });
}
