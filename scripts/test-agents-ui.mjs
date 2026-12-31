// Headless check of sub-agents in the background: the list above the composer, their step, stopping one, and the end. The
// local service and the interface are real, the model is scripted. No window, nothing leaves this computer. Needs local
// ports. Build the frontend first.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('agents', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
saveConfig({ hooksEnabled: false, injectProjectContext: false, mcpServers: {}, permissionRules: [] });
const made = await (await fetch(`${h.base}/credential/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } }) })).json();
const chosen = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model', parameters: { contextSize: 131072 } };
const agent = await h.agent();
const work = realpathSync(mkdtempSync(join(tmpdir(), 'covey-ui-agents-')));
const textOf = m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
let page = null, serial = 0;
const use = (...calls) => ({ tool_calls: calls.map(([name, args]) => ({ id: `a${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
try {
	for (const [name, options, names, done] of [
		['zh-light', { locale: 'zh', theme: 'light' }, ['核对接口文档', '检查登录流程'], '两部分都核对过了。'],
		['en-dark', { locale: 'en', theme: 'dark' }, ['Check the API docs', 'Review the sign-in flow'], 'Both parts are checked.'],
		...['zh-TW', 'es', 'fr', 'ru', 'ar'].map(language => [language, { locale: 'zh', theme: 'light', storage: { tora_language_preference: language } }, ['Docs', 'Sign-in'], 'OK then']),
	]) {
		let n = 0, release; const free = new Promise(go => { release = go; });
		setModelFetcher(async (_url, init) => {
			const body = JSON.parse(init.body), reply = message => Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }] });
			if (!body.messages.some(m => m.role === 'system')) return reply({ content: '[]' });
			const first = textOf(body.messages.find(m => m.role === 'user')), gone = new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('gone')), { once: true })); gone.catch(() => {});
			if (first.startsWith('CHILD')) {
				if (!body.messages.some(m => m.role === 'tool')) return reply(use(['WebSearch', { query: 'covey' }]));
				await Promise.race([free, gone]); return reply({ content: 'checked' });
			}
			n++;
			if (n === 1) return reply(use(...names.map(who => ['Subagent', { name: who, prompt: `CHILD ${who}`, background: true, role: 'researcher' }])));
			if (n === 2) return reply(use(['SubagentControl', { action: 'message', id: /agent_\w+/.exec(textOf(body.messages.findLast(m => m.role === 'tool')))[0], message: names[1] }]));
			if (n === 3) return reply(use(['SubagentControl', { action: 'wait', all: true }]));
			return reply({ content: done });
		});
		const id = await h.seedSession({ agentId: agent.id, name, config: { cwd: work, chat_model_config: chosen, model_source: 'custom' } });
		const record = h.store.loadSessionRecord(id); record.state.permission_mode = 'auto'; h.store.saveSessionRecord(record);
		let errors; ({ page, errors } = await h.openPage(options));
		page.setDefaultTimeout(15_000);
		await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
		const box = page.locator('#tour-chat-textarea'); await box.waitFor();
		await box.fill('go'); await page.locator('#tour-send-button').click();
		const strip = page.getByTestId('running-agents'), rows = strip.getByTestId('running-agent'); await strip.waitFor();
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="running-agent"]').length === 2);
		await page.waitForTimeout(500); await h.shot(page, `agents-${name}.png`);
		await rows.first().locator('button').click();
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="running-agent"]').length === 1);
		release();
		await page.getByText(done, { exact: true }).waitFor(); await strip.waitFor({ state: 'detached' });
		await page.waitForTimeout(300); await h.shot(page, `agents-done-${name}.png`);
		assert.deepEqual(errors, []); await page.close();
	}
	console.log('agents: ok');
} catch (error) { console.error(error); if (page) await h.shot(page, 'failed.png')?.catch(() => {}); throw error; }
finally { rmSync(work, { recursive: true, force: true }); await h.close(); }
