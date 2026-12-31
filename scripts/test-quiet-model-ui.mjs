// Headless check of a model that stops sending: the notice above the composer, stopping, going on from the same place,
// and a connection that died. The local service and the interface are real, the model is scripted and the waiting times
// are shortened. No window, nothing leaves this computer. Needs local ports. Build the frontend first.
import assert from 'node:assert/strict';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('quiet-model', { desktopHarness: true });
const { saveConfig } = await import('../packages/core/src/config.js');
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const quick = (limitMs, modelRetries = 3) => saveConfig({ modelRetries, resumeWaitMs: 1500, hooksEnabled: false, injectProjectContext: false, mcpServers: {}, permissionRules: [], quietClock: { tickMs: 50, noticeMs: 400, limitMs } });
const made = await (await fetch(`${h.base}/credential/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { type: 'openai_compatible', name: 'Fixture', base_url: 'https://model.invalid/v1', api_key: 'fixture-key' } }) })).json();
const chosen = { credential_id: made.credential_id ?? made.id, type: 'openai_compatible', model: 'my-model', parameters: { contextSize: 131072 } };
const line = content => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);

/** The first answer stops after a few words; the one after it is complete. */
function model(first, rest) {
	const seen = [];
	setModelFetcher(async (_url, init) => {
		const body = JSON.parse(init.body);
		if (!body.messages.some(m => m.role === 'system')) return Response.json({ choices: [{ message: { role: 'assistant', content: '[]' } }] });
		seen.push(body);
		if (seen.length > 1) return Response.json({ choices: [{ message: { role: 'assistant', content: rest } }] });
		return new Response(new ReadableStream({ start(c) { c.enqueue(line(first)); init.signal.addEventListener('abort', () => c.error(new Error('gone'))); } }), { headers: { 'content-type': 'text/event-stream' } });
	});
	return seen;
}
const agent = await h.agent();
let page = null;
try {
	for (const [name, options, ends] of [
		['zh-light', { locale: 'zh', theme: 'light' }, false], ['en-dark', { locale: 'en', theme: 'dark' }, false], ['dead-zh', { locale: 'zh', theme: 'light' }, 'manual'], ['auto-zh', { locale: 'zh', theme: 'light' }, 'auto'],
		...['zh-TW', 'fr', 'es', 'ru', 'ar'].map(language => [language, { locale: 'zh', theme: 'light', storage: { tora_language_preference: language } }, false]),
	]) {
		quick(ends ? 1500 : 600_000, ends === 'manual' ? 0 : 3);
		const seen = model('第一点已经说明。', '第二点接着说明。');
		const id = await h.seedSession({ agentId: agent.id, name, config: { chat_model_config: chosen, model_source: 'custom' } });
		let errors; ({ page, errors } = await h.openPage(options));
		page.setDefaultTimeout(12_000);
		await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
		const box = page.locator('#tour-chat-textarea'); await box.waitFor();
		await box.fill('说明两点'); await page.locator('#tour-send-button').click();
		const notice = page.getByTestId('quiet-model'); await notice.waitFor();
		await page.waitForTimeout(250);
		if (ends === 'auto') { // the connection of a model the person connected died: Covey goes on by itself
			await page.getByText(/连接中断，\d+ 秒后从断开处接着写/).waitFor(); await h.shot(page, `resume-${name}.png`);
			await page.getByText('第二点接着说明。').waitFor();
			assert.equal(seen.length, 2); assert.equal(await page.getByTestId('resume-task').count(), 0);
			assert.deepEqual(errors, []); await page.close(); continue;
		}
		if (!ends) { await h.shot(page, `quiet-${name}.png`); await notice.locator('button').click(); }
		const go = page.getByTestId('resume-task'); await go.waitFor(); await notice.waitFor({ state: 'detached' });
		await page.waitForTimeout(250); await h.shot(page, `after-${name}.png`);
		assert.equal(seen.length, 1, 'nothing is sent again by itself');
		await go.click(); await page.getByText('第二点接着说明。').waitFor();
		const [written, resume] = seen[1].messages.slice(-2);
		assert.deepEqual([written.role, written.content], ['assistant', '第一点已经说明。']);
		assert.match(typeof resume.content === 'string' ? resume.content : JSON.stringify(resume.content), /从断开的地方接着写/);
		assert.deepEqual(errors, []); await page.close();
	}
	console.log('quiet model: ok');
} catch (error) { console.error(error); if (page) await h.shot(page, 'failed.png').catch?.(() => {}); throw error; }
finally { await h.close(); }
