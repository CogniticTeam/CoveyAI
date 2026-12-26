// The real desktop app queues messages while a stand-in model answers: they go out in order, each with its own
// attachment and model; Stop, a failed reply and a restart keep them until the user decides; they wait for a
// permission; edit, delete and reorder work; a queue goes on while another conversation is open.
// Isolated data folder, invisible window, no real model and no account request leaves the app.
// Usage: node scripts/test-message-queue-electron.mjs   (needs packages/desktop/frontend/dist)
import { strict as assert } from 'node:assert';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { shots, walkthrough } from './lib/walkthrough-electron.mjs';

// 慢 = about 4 s (甲 11 s), 错 = the service refuses, 权 = asks to run a command first; anything else answers at once.
const { open: start, close, home, errors } = walkthrough(`globalThis.__asked = [];
function reply(init) {
  const body = JSON.parse(String(init.body)), last = body.messages.at(-1), user = body.messages.findLast(m => m.role === 'user');
  const said = Array.isArray(user.content) ? user.content.filter(p => p.type === 'text').map(p => p.text).join(' ') : String(user.content);
  const name = (said.match(/#[慢快错权][^\\s"<]*/g) || ['']).at(-1), encoder = new TextEncoder();
  // Titles and other side requests carry no tools.
  if (body.tools?.length && last.role === 'user') globalThis.__asked.push({ name, model: body.model, image: JSON.stringify(user.content).includes('image_url') });
  if (name[1] === '错') return new Response(JSON.stringify({ error: { message: 'fixture refusal' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  const call = name[1] === '权' && last.role === 'user' && body.tools?.length;
  return new Response(new ReadableStream({ async start(controller) {
    let open = true; init.signal?.addEventListener('abort', () => { if (open) { open = false; try { controller.error(new DOMException('aborted', 'AbortError')); } catch {} } });
    const send = value => open && controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\\n\\n'));
    if (call) send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'Bash', arguments: JSON.stringify({ command: 'mkdir -p queue-fixture && touch queue-fixture/a', description: 'fixture' }) } }] } }] });
    else for (let i = 0; i < (name[1] !== '慢' ? 1 : name[2] === '甲' ? 110 : 40) && open; i++) { send({ choices: [{ index: 0, delta: { content: i ? '回答还在继续。' : '回答 ' + name.slice(2) + '：' } }] }); await new Promise(r => setTimeout(r, 100)); }
    if (!open) return; send({ choices: [{ index: 0, delta: call ? {} : { content: ' 完成' + name.slice(2) }, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }); controller.enqueue(encoder.encode('data: [DONE]\\n\\n')); open = false; controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}`);
let app, page, base;
const open = async () => { ({ app, page, base } = await start()); };

try {
	await open();
	const input = () => page.locator('#tour-chat-textarea'), rows = () => page.getByTestId('queued-message'), view = () => page.locator('[data-slot="message-scroller-viewport"]');
	const shot = name => shots ? page.screenshot({ path: join(shots, name) }) : null;
	const asked = () => app.evaluate(() => globalThis.__asked);
	const idle = () => page.waitForFunction(() => !document.querySelector('button[aria-label="停止生成"]') && !document.querySelector('button[aria-label^="停止中"]'));
	const done = name => page.waitForFunction(text => document.querySelector('[data-slot="message-scroller-viewport"]')?.innerText.includes(text), '完成' + name, { timeout: 25000 });
	const type = async words => { await page.waitForFunction(() => !document.querySelector('#tour-chat-textarea').disabled); await input().fill(words); await input().press('Enter'); await page.waitForFunction(() => document.querySelector('#tour-chat-textarea').value === ''); };
	const waiting = count => page.waitForFunction(count => document.querySelectorAll('[data-testid="queued-message"]').length === count, count);
	const fresh = async (keepModel = true) => {
		await page.goto(base + '/chat?new=1'); await page.waitForTimeout(900);
		await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select'); return b && !b.disabled; });
		if (!keepModel) await pick('model-one');
	};
	const pick = async name => {
		const trigger = page.locator('#tour-llm-select');
		if ((await trigger.innerText()).includes(name)) return;
		await trigger.click(); await page.getByTestId('model-picker').waitFor();
		await page.getByTestId('model-picker').getByRole('button', { name, exact: true }).click(); await page.keyboard.press('Escape');
	};

	// 1. In order, each with its own attachment and model; edit, reorder, delete.
	await fresh(false);
	await type('#慢甲 整理这份会议记录');
	await page.getByRole('button', { name: '停止生成' }).waitFor();
	await page.waitForURL(/\/chat\/[^/]+\/[\w-]+/);
	await type('#快乙 再写一封跟进邮件'); await waiting(1);
	const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGElEQVR4nGNkaGhgIAUwkaR6VMOohiGlAQDkSgEgNvnyqgAAAABJRU5ErkJggg==', 'base64');
	await page.locator('input[type=file]').first().setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: png });
	await page.locator('.composer-shell [data-kind="image"][data-state="done"]').waitFor();
	await pick('model-two');
	await input().fill('#快丙 参考这张图改一版'); await shot('light-typing.png');
	await page.getByTestId('queue-send').click(); await waiting(2);
	await type('#快丁 这条会删掉'); await waiting(3); await page.waitForTimeout(400); await shot('light-queue.png');
	await rows().nth(2).getByRole('button', { name: '删除' }).click(); await waiting(2);
	await rows().nth(0).getByRole('button', { name: '调整顺序' }).press('ArrowDown');
	await page.waitForFunction(() => document.querySelector('[data-testid="queued-message"]').innerText.includes('快丙'));
	await rows().nth(1).getByRole('button', { name: '编辑' }).click();
	const editor = page.getByTestId('queued-message-editor'); await editor.waitFor(); await editor.fill('#快戊 改过的邮件'); await page.waitForTimeout(400); await shot('light-edit.png');
	await done('甲'); await done('丙'); await page.waitForTimeout(500);
	assert.ok(!(await asked()).some(item => item.name === '#快乙' || item.name === '#快戊'), 'a message being edited is not sent');
	await editor.press('Enter'); await done('戊'); await waiting(0); await idle();
	assert.deepEqual((await asked()).map(({ name, model, image }) => [name, model, image]), [['#慢甲', 'model-one', false], ['#快丙', 'model-two', true], ['#快戊', 'model-one', false]], 'order, model and picture');
	const text = await view().innerText();
	for (const name of ['完成甲', '完成丙', '完成戊', '改过的邮件']) assert.equal(text.split(name).length - 1, 1, name + ' once');
	await shot('light-sent.png');
	console.log('1 order, attachment, model, edit, reorder, delete: ok');

	// 2. Stop keeps them; the rest go out only after Resume.
	await fresh(); await type('#慢停 长任务'); await page.waitForURL(/\/chat\/[^/]+\/[\w-]+/); await type('#快己 第一条'); await type('#快庚 第二条'); await waiting(2);
	await page.getByRole('button', { name: '停止生成' }).click(); await idle(); await page.waitForTimeout(700);
	assert.equal(await page.locator('[data-held="interrupted"]').count(), 2, 'both are paused'); await shot('light-stopped.png');
	await type('#快辛 先问别的'); await done('辛'); await idle(); await page.waitForTimeout(400);
	assert.equal(await rows().count(), 2, 'a new message does not wake them');
	await page.getByRole('button', { name: '继续发送' }).click(); await done('己'); await done('庚'); await waiting(0); await idle();
	console.log('2 stop, then resume: ok');

	// 3. A failed reply keeps them too.
	await fresh(); await type('#慢壬 开始'); await page.waitForURL(/\/chat\/[^/]+\/[\w-]+/); await type('#错癸 会失败'); await type('#快子 后面这条'); await waiting(2);
	await page.locator('[data-held="failed"]').waitFor({ timeout: 25000 }); await idle(); await waiting(1);
	assert.ok(!(await asked()).some(item => item.name === '#快子')); await page.evaluate(() => localStorage.setItem('tora.theme', 'dark')); await page.reload(); await rows().waitFor(); await page.waitForTimeout(800); await shot('dark-failed.png');
	console.log('3 failed reply: ok');

	// 4. Waits for a permission. Another conversation goes on at the same time.
	await fresh(); await page.locator('#tour-permission-mode').click(); await page.getByText('请求批准', { exact: true }).first().click(); await type('#权丑 建一个文件夹'); await page.waitForURL(/\/chat\/[^/]+\/[\w-]+/); await page.waitForFunction(() => /queue-fixture/.test(document.body.innerText));
	await type('#快寅 然后告诉我结果'); await waiting(1); await page.waitForTimeout(600); await shot('dark-permission.png');
	assert.ok(!(await asked()).some(item => item.name === '#快寅'), 'nothing is sent while a permission is open');
	const parked = page.url();
	await fresh(); await type('#慢卯 另一个对话'); await page.waitForURL(/\/chat\/[^/]+\/[\w-]+/); await type('#快辰 它的下一条'); await waiting(1);
	const other = page.url();
	await page.goto(parked); await waiting(1); assert.ok((await rows().innerText()).includes('快寅'), 'each conversation has its own queue');
	for (let i = 0; i < 60 && !(await asked()).some(item => item.name === '#快辰'); i++) await page.waitForTimeout(200);
	assert.ok((await asked()).some(item => item.name === '#快辰'), 'the other queue went on by itself');
	assert.ok(!(await asked()).some(item => item.name === '#快寅'));
	await page.getByText('仅允许一次', { exact: true }).click();
	await done('寅'); await waiting(0);
	await page.goto(other); await done('辰'); assert.equal((await view().innerText()).split('它的下一条').length - 1, 1);
	console.log('4 permission, two conversations: ok');

	// 5. A restart keeps them, paused. Shown in English and Traditional Chinese.
	await idle(); await type('#慢巳 重启前'); await type('#快午 重启后再决定'); await waiting(1); const kept = new URL(page.url()).pathname;
	await close(); await open(); await page.evaluate(() => localStorage.setItem('tora_language_preference', 'en')); await page.goto(base + kept);
	await page.locator('[data-held="restart"]').waitFor(); await page.waitForTimeout(1200); await shot('light-restart-en.png');
	assert.deepEqual(await asked(), [], 'nothing goes out by itself after a restart');
	await page.evaluate(() => { localStorage.setItem('tora_language_preference', 'zh-TW'); localStorage.setItem('tora.theme', 'dark'); }); await page.reload(); await rows().waitFor(); await page.waitForTimeout(800); await shot('dark-restart-tw.png');
	await rows().getByRole('button', { name: '立即傳送' }).click(); await done('午'); await waiting(0);
	console.log('5 restart, send now: ok');
	assert.deepEqual(errors, []);
} catch (error) {
	if (shots) for (const window of app.windows()) await window.screenshot({ path: join(shots, 'failed.png'), timeout: 8000 }).catch(() => {});
	console.log('page errors', errors.slice(0, 5), 'asked', JSON.stringify(await app.evaluate(() => globalThis.__asked).catch(() => null))); throw error;
} finally {
	await close();
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
