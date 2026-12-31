// Headless pictures and checks of a conversation that was closed for abusing the assistant. The local service is real; the
// account service and the model are scripted. No window, no network. Build the frontend first; needs local ports.
import assert from 'node:assert/strict';
import { startHarness } from './lib/desktop-ui-harness.mjs';

const h = await startHarness('conversation-lock', { desktopHarness: true });
const { setModelFetcher } = await import('../packages/core/src/model-transport.js');
const { setBuiltinAuth } = await import('../packages/core/src/builtin-models.js');
let row = 2;
setModelFetcher(async (url, init) => {
	const body = JSON.parse(init.body);
	if (String(url).endsWith('/tochat/conduct')) { row++; return Response.json({ closed: row > 3, inARow: row, total: row }); }
	return Response.json({ choices: [{ message: { role: 'assistant', content: body.messages.length > 2 ? '我在听。具体是哪一步出错了？' : '标题' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
});
setBuiltinAuth({ baseURL: 'https://account.invalid', authToken: 'session' });
const text = (role, value, i) => ({ id: `${role}-${i}-fixture`, role, name: role, created_at: new Date().toISOString(), finished_at: new Date().toISOString(), finished_reason: role === 'assistant' ? 'completed' : undefined, metadata: {}, content: [{ type: 'text', id: `t${role}${i}`, text: value }] });
try {
	const agent = await h.agent();
	const seed = (name, conduct) => h.seedSession({ agentId: agent.id, name, display: [text('user', '帮我把这段代码改成异步的', 1), text('assistant', '已经改好了，主要是把读取文件的部分换成了 `await readFile()`。', 2)],
		config: { model_source: 'official', chat_model_config: { type: 'x', credential_id: 'tora-official', model: 'deepseek-flash', parameters: {} }, conduct } });
	const locked = { id: 'x', in_a_row: 4, total: 4, locked_at: new Date().toISOString() };
	for (const [locale, theme, viewport] of [['zh', 'light'], ['en', 'dark'], ['zh', 'dark', { width: 420, height: 760 }]]) {
		const id = await seed(`closed-${locale}-${theme}`, locked);
		const { page, errors } = await h.openPage({ locale, theme, ...(viewport ? { viewport } : {}) });
		page.setDefaultTimeout(10_000);
		await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
		const notice = page.getByTestId('conversation-closed');
		await notice.waitFor();
		assert.equal(await page.locator('#tour-chat-textarea').count(), 0);
		assert.equal(await page.locator('[data-message-action="edit"], [data-message-action="regenerate"], [data-message-action="branch"]').count(), 0);
		assert.ok(await notice.locator('p').evaluate(node => node.getBoundingClientRect().left >= node.parentElement.getBoundingClientRect().left), 'the text stays inside');
		await page.waitForTimeout(400);
		await h.shot(page, `closed-${locale}-${theme}${viewport ? '-narrow' : ''}.png`);
		await notice.getByRole('button').click();
		await page.locator('#tour-chat-textarea').waitFor({ state: 'attached' });
		assert.equal(await notice.count(), 0);
		assert.deepEqual(errors, []);
		await page.close();
	}
	// Closing while the page is open: the last message stays, no error card, the composer gives way.
	const id = await seed('closing', { id: 'y', in_a_row: 2, total: 2 });
	const { page, errors } = await h.openPage({});
	await page.goto(`${h.base}/chat/${agent.id}/${id}`, { waitUntil: 'domcontentloaded' });
	await page.locator('#tour-chat-textarea').waitFor({ state: 'attached' });
	const send = words => fetch(`${h.base}/chat/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent.id, session_id: id, input: { role: 'user', content: [{ type: 'text', id: 't', text: words }] } }) });
	assert.equal((await send('第一条')).status, 200);
	while ((await (await fetch(`${h.base}/sessions/${id}/messages`)).json()).is_running) await page.waitForTimeout(50);
	await page.waitForTimeout(300);
	assert.equal(await page.getByTestId('conversation-closed').count(), 0);
	assert.equal((await send('最后一条')).status, 200);
	await page.getByTestId('conversation-closed').waitFor({ timeout: 10_000 });
	await page.waitForTimeout(500);
	assert.equal(await page.getByRole('alert').count(), 0);
	// Sent from outside the page, so its history is read again: both messages are there, the unanswered one without an error.
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.getByTestId('conversation-closed').waitFor();
	for (const words of ['第一条', '最后一条']) await page.getByText(words, { exact: true }).waitFor();
	assert.equal(await page.getByRole('alert').count(), 0);
	await page.waitForTimeout(400);
	await h.shot(page, 'closing.png');
	assert.deepEqual(errors, []);
	console.log('conversation lock: ok');
} finally { await h.close(); }
