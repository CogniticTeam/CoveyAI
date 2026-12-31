// Headless check of the plan: made in one call, the step under way next to the running time, and a stopped task that goes
// on knowing what is left. The local service and the interface are real, the model is scripted. No window, nothing leaves
// this computer. Needs local ports. Build the frontend first.
import assert from 'node:assert/strict';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('plan-progress', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
saveConfig({ hooksEnabled: false, injectProjectContext: false, mcpServers: {}, permissionRules: [] });
const made = await (await fetch(`${h.base}/credential/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } }) })).json();
const chosen = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model', parameters: { contextSize: 131072 } };
const agent = await h.agent();
let page = null, serial = 0;
const use = (name, args) => ({ tool_calls: [{ id: `p${++serial}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
try {
	for (const [name, options, steps] of [
		['zh-light', { locale: 'zh', theme: 'light' }, ['整理需求', '修改登录页面', '更新测试并确认结果']],
		['en-dark', { locale: 'en', theme: 'dark' }, ['Collect the requirements', 'Change the sign-in page', 'Update the tests and check the result']],
		['ar', { locale: 'zh', theme: 'light', storage: { tora_language_preference: 'ar' } }, ['Collect the requirements', 'Change the sign-in page', 'Update the tests']],
	]) {
		const seen = [];
		setModelFetcher(async (_url, init) => {
			const body = JSON.parse(init.body), reply = message => Response.json({ choices: [{ message: { role: 'assistant', content: '', ...message } }] });
			if (!body.messages.some(m => m.role === 'system')) return reply({ content: '[]' });
			seen.push(body);
			if (seen.length === 1) return reply(use('TaskCreate', { tasks: steps.map(subject => ({ subject })) }));
			if (seen.length === 2) return reply(use('TaskUpdate', { updates: [{ taskId: 'T1', state: 'completed' }, { taskId: 'T2', state: 'in_progress' }] }));
			if (seen.length === 3) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('gone'))));
			return reply({ content: 'OK' });
		});
		const id = await h.seedSession({ agentId: agent.id, name, config: { chat_model_config: chosen, model_source: 'custom' } });
		const record = h.store.loadSessionRecord(id); record.state.permission_mode = 'auto'; h.store.saveSessionRecord(record);
		let errors; ({ page, errors } = await h.openPage(options));
		page.setDefaultTimeout(12_000);
		await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
		const box = page.locator('#tour-chat-textarea'); await box.waitFor();
		await box.fill('go'); await page.locator('#tour-send-button').click();
		const step = page.locator('[data-plan-step]'); await step.waitFor();
		assert.ok((await step.textContent()).includes(`2/3 ${steps[1]}`));
		await page.waitForTimeout(400); await h.shot(page, `plan-${name}.png`);
		await fetch(`${h.base}/sessions/${id}/interrupt`, { method: 'POST' });
		const go = page.getByTestId('resume-task'); await go.waitFor(); await step.waitFor({ state: 'detached' });
		await go.click(); await page.getByText('OK', { exact: true }).first().waitFor();
		const resumed = JSON.stringify(seen[3].messages.findLast(m => m.role === 'user').content);
		assert.match(resumed, /#T2 \[in_progress\]/); assert.match(resumed, /#T3 \[pending\]/); assert.doesNotMatch(resumed, /#T1 /);
		assert.deepEqual(errors, []); await page.close();
	}
	console.log('plan progress: ok');
} catch (error) { if (page) await h.shot(page, 'failed.png')?.catch(() => {}); throw error; }
finally { await h.close(); }
