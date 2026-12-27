// Where the features of Desktop 1.1.12 meet, in the real app with a stand-in model: a queue next to branching and
// asking again, a queue in a temporary chat, a review sent while a reply runs, formulas while they are written, and Word
// files when an answer is asked for again, in the review and in a temporary chat.
// Isolated data folder, invisible window. Usage: node scripts/test-desktop-1112-electron.mjs   (needs packages/desktop/frontend/dist)
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { shots, walkthrough } from './lib/walkthrough-electron.mjs';

// 件 = makes a Word file, 慢 = about 5 s, 式 = the text with formulas, in small pieces; anything else answers at once.
const { open, close, home, errors } = walkthrough(`globalThis.__asked = [];
function reply(init) {
  const body = JSON.parse(String(init.body)), user = body.messages.findLast(m => m.role === 'user'), said = JSON.stringify(user.content);
  const name = (said.match(/#[慢快式件][^\\s"<\\\\]*/g) || ['#快题']).at(-1), encoder = new TextEncoder();
  if (body.tools?.length) globalThis.__asked.push({ name, said });
  const steps = body.messages.slice(body.messages.lastIndexOf(user) + 1).filter(m => m.role === 'tool').length;
  if (name[1] === '件' && body.tools?.length && steps < 2) {
    const call = steps ? ['Word', { action: 'create', path: name.slice(2) + '.docx', title: '季度总结', content: '# 结论\\n\\n第 ' + (globalThis.__made = (globalThis.__made || 0) + 1) + ' 稿。' }] : ['ToolSearch', { query: 'Word' }];
    return new Response([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-' + Date.now(), type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }].map(v => 'data: ' + JSON.stringify(v) + '\\n\\n').join('') + 'data: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  const formulas = require('node:fs').readFileSync(require('node:path').join(__dirname, 'formulas.md'), 'utf8');
  const parts = name[1] === '式' ? formulas.match(/[^]{1,3}/g) : name[1] === '慢' ? Array.from({ length: 50 }, (_, i) => i ? '还在继续。' : '回答' + name.slice(2) + '：') : ['回答' + name.slice(2) + '。'];
  return new Response(new ReadableStream({ async start(controller) {
    let open = true; init.signal?.addEventListener('abort', () => { if (open) { open = false; try { controller.error(new DOMException('aborted', 'AbortError')); } catch {} } });
    const send = value => open && controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\\n\\n'));
    for (const content of [...parts, ' 完成' + name.slice(2)]) { if (!open) return; send({ choices: [{ index: 0, delta: { content } }] }); await new Promise(r => setTimeout(r, name[1] === '式' ? 15 : 100)); }
    if (!open) return; send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3 } }); controller.enqueue(encoder.encode('data: [DONE]\\n\\n')); open = false; controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
}`);
writeFileSync(join(home, 'formulas.md'), String.raw`二次方程 \(ax^2+bx+c=0\) 的判别式是 $\Delta=b^2-4ac$，所以：

\[
x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}
\]

- 求和 \[\sum_{i=1}^{n} i=\frac{n(n+1)}{2}\]
- 套餐从 $5 涨到 $8，变量写作 ${'`$PATH`'}

| 式 | 价格 |
| --- | --- |
| $|x|$ | $5 |

${'```sh'}
echo $x$ \(y\)
${'```'}
`);
const project = join(home, 'project'), git = (...args) => execFileSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@fixture.invalid', ...args]);
mkdirSync(project); git('init', '-q'); writeFileSync(join(project, 'cart.js'), 'export const total = 1;\nexport const rate = 2;\n'); git('add', '.'); git('commit', '-qm', 'first');
writeFileSync(join(project, 'cart.js'), 'export const total = 1;\nexport const rate = 0.9;\n');
const onDisk = text => readdirSync(join(home, 'tora'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).filter(path => readFileSync(path).includes(text));

let app, page, base;
try {
	({ app, page, base } = await open());
	const input = page.locator('#tour-chat-textarea'), rows = page.getByTestId('queued-message'), view = page.locator('[data-slot="message-scroller-viewport"]'), messages = page.locator('[data-message-delete]');
	const shot = async name => { if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, name) }); } };
	const asked = () => app.evaluate(() => globalThis.__asked);
	const idle = () => page.waitForFunction(() => !document.querySelector('button[aria-label="停止生成"]') && !document.querySelector('button[aria-label^="停止中"]'));
	const done = name => page.waitForFunction(text => document.querySelector('[data-slot="message-scroller-viewport"]')?.innerText.includes(text), '完成' + name, { timeout: 25000 });
	const waiting = count => page.waitForFunction(count => document.querySelectorAll('[data-testid="queued-message"]').length === count, count);
	const type = async words => { await page.waitForFunction(() => !document.querySelector('#tour-chat-textarea').disabled); await input.fill(words); await input.press('Enter'); await page.waitForFunction(() => document.querySelector('#tour-chat-textarea').value === ''); };
	const started = () => page.waitForURL(/\/chat\/[^/]+\/[\w-]+/);
	const theme = async value => { await page.evaluate(value => localStorage.setItem('tora.theme', value), value); };
	const go = async path => { await page.goto(base + path); await page.waitForTimeout(900); await page.waitForFunction(() => { const b = document.querySelector('#tour-llm-select'); return b && !b.disabled; });
		const trigger = page.locator('#tour-llm-select'); if ((await trigger.innerText()).includes('model-one')) return;
		await trigger.click(); await page.getByTestId('model-picker').getByRole('button', { name: 'model-one', exact: true }).click(); await page.keyboard.press('Escape'); };
	const openMore = async at => { const row = messages.nth(at); await row.hover(); await row.getByRole('button', { name: '更多操作' }).click(); };
	// A question has its actions beside it; a reply has them in the menu at the end of its row.
	const act = async (at, action) => { const row = messages.nth(at), own = row.locator(`[data-message-action="${action}"]`); await row.hover(); if (await own.count()) return own.click(); await openMore(at); await page.locator(`[role="menu"] [data-message-action="${action}"]`).click(); };

	// 1. Branching leaves the queue where it is; asking again does not wake what was paused.
	await go('/chat?new=1'); await type('#快一 先列个提纲'); await started(); await done('一'); await idle();
	await type('#慢二 展开第一节'); await page.getByRole('button', { name: '停止生成' }).waitFor(); await type('#快三 再写结尾'); await waiting(1);
	const original = page.url();
	await act(1, 'branch'); await page.waitForURL(url => url.href !== original); await page.locator('[data-branch-marker]').waitFor(); await page.waitForTimeout(500);
	assert.equal(await rows.count(), 0, 'the branch has no queue'); await shot('1-branch.png');
	await page.goto(original); await waiting(1); await page.getByRole('button', { name: '停止生成' }).click(); await idle(); await page.locator('[data-held="interrupted"]').waitFor();
	await act(3, 'regenerate'); await done('二'); await idle(); await page.waitForTimeout(500);
	assert.equal(await page.locator('[data-held="interrupted"]').count(), 1, 'asking again leaves it paused'); assert.ok(!(await asked()).some(item => item.name === '#快三')); await shot('1-asked-again.png');
	await page.getByRole('button', { name: '继续发送' }).click(); await done('三'); await waiting(0); await idle();
	console.log('1 queue with branch and regenerate: ok');

	// 2. A temporary chat: the queue works, nothing of it is on disk, and there is no way to copy it.
	const agent = new URL(original).pathname.split('/')[2];
	await go(`/chat/${agent}?temporary=1`); await type('#慢四 临时问题'); await page.waitForURL(/\/temp-/); await type('#快五 临时排队'); await waiting(1); await shot('2-temporary.png');
	assert.deepEqual([...onDisk('临时排队'), ...onDisk('临时问题')], []);
	await done('四'); await done('五'); await idle(); await messages.nth(1).hover();
	await openMore(1); assert.equal(await page.locator('[data-message-action="branch"], [data-message-action="edit"]').count(), 0, 'no branch or edit'); await page.keyboard.press('Escape');
	await act(3, 'regenerate'); await page.locator('[data-answer-switcher]').waitFor(); await idle();
	assert.deepEqual([...onDisk('临时排队'), ...onDisk('临时问题')], []);
	await page.getByTestId('temporary-chat-toggle').click(); await page.getByRole('button', { name: '结束并删除' }).click(); await page.waitForURL(url => !url.href.includes('temp-'));
	console.log('2 temporary chat: ok');

	// 3. A review sent while a reply runs waits its turn.
	await theme('dark');
	const chat = await page.evaluate(async ([agent, cwd]) => (await (await fetch('/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent, cwd }) })).json()).session_id, [agent, project]);
	await go(`/chat/${agent}/${chat}`); await type('#慢六 说说这个项目'); await page.getByRole('button', { name: '停止生成' }).waitFor();
	const panel = page.locator('[data-review]'), lines = page.getByTestId('review-lines');
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-panel', { detail: 'diff' })));
	await lines.waitFor(); const row = lines.locator('[data-line]').filter({ hasText: '0.9' }).first();
	await row.hover(); await row.getByRole('button').click(); await lines.getByRole('textbox').fill('折扣写成常量'); await lines.getByRole('textbox').press('Enter');
	await panel.getByRole('button', { name: '检查并发送' }).click(); await shot('3-review-summary.png');
	await panel.getByRole('button', { name: '发送 1 条意见' }).click(); await waiting(1); await shot('3-review-queued.png');
	assert.ok(!(await asked()).some(item => item.said.includes('折扣写成常量')), 'it waits');
	await waiting(0); await idle(); assert.ok((await asked()).some(item => item.said.includes('折扣写成常量')), 'then it is sent');
	assert.equal(await panel.getByText('条意见待发送').count(), 0);
	console.log('3 review while a reply runs: ok');

	// 4. Formulas: complete ones only while it is written, prices and code untouched.
	await theme('light'); await go('/chat?new=1');
	await page.evaluate(() => { window.__leaks = []; const look = () => { const text = document.querySelector('[data-slot="message-scroller-viewport"]')?.cloneNode(true); if (text) { text.querySelectorAll('.katex, pre, code').forEach(node => node.remove()); const found = /\\frac|\\\(|\\\[|\$\$|\\Delta|\\sum/.exec(text.textContent); if (found) window.__leaks.push(text.textContent.slice(Math.max(0, found.index - 20), found.index + 30)); } requestAnimationFrame(look); }; look(); });
	await type('#式七 讲讲判别式'); await done('七'); await idle(); await page.waitForTimeout(700); await shot('4-formulas.png');
	assert.deepEqual((await page.evaluate(() => window.__leaks)).slice(0, 3), [], 'no formula source shows');
	assert.equal(await view.locator('.katex-display').count(), 2); assert.equal(await view.locator('.katex').count(), 5); assert.equal(await view.locator('.katex-error').count(), 0);
	assert.equal(await view.locator('.katex-mathml').first().evaluate(node => getComputedStyle(node).position), 'absolute', 'the formula styles are loaded');
	assert.ok(await page.evaluate(() => document.fonts.check('16px KaTeX_Math')), 'and their fonts');
	const text = await view.innerText(); for (const part of ['从 $5 涨到 $8', '$PATH', 'echo $x$ \\(y\\)']) assert.ok(text.includes(part), part);
	await theme('dark'); await page.reload(); await done('七'); await page.waitForTimeout(600); await shot('4-formulas-dark.png');
	console.log('4 formulas: ok');

	// 5. Word files: asking again makes a second file, the review offers to open them, and those of a temporary chat stay.
	const make = temporary => page.evaluate(async ([agent, cwd, temporary]) => (await (await fetch('/sessions/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: agent, cwd, temporary, permission_mode: 'bypass' }) })).json()).session_id, [agent, project, temporary]);
	const docs = () => readdirSync(project).filter(file => file.endsWith('.docx')).sort(), cards = page.locator('[data-office-file]');
	await theme('light'); await go(`/chat/${agent}/${await make(false)}`); await type('#件总结 写成 Word'); await done('总结'); await idle(); await cards.waitFor();
	assert.deepEqual(docs(), ['总结.docx']); const first = readFileSync(join(project, '总结.docx'));
	await act(1, 'regenerate'); await page.getByTestId('regenerate-dialog').getByRole('button', { name: '重新生成' }).click();
	await page.locator('[data-answer-switcher]').waitFor(); await idle(); await page.getByText('总结 (2).docx').first().waitFor();
	assert.deepEqual(docs(), ['总结 (2).docx', '总结.docx']); assert.ok(first.equals(readFileSync(join(project, '总结.docx'))), 'the first answer keeps its file');
	await page.evaluate(() => window.dispatchEvent(new CustomEvent('tora:open-panel', { detail: 'diff' }))); await panel.getByText('总结.docx').first().click();
	await page.getByTestId('review-office').getByRole('button', { name: '打开' }).waitFor(); await shot('5-office-review.png');
	await go(`/chat/${agent}/${await make(true)}`); await type('#件临时稿 写成 Word'); await done('临时稿'); await idle(); await cards.waitFor(); await page.getByRole('button', { name: '预览' }).first().click(); await page.getByRole('dialog').getByText('季度总结').first().waitFor(); await shot('5-office-temporary.png'); await page.keyboard.press('Escape');
	await page.getByTestId('temporary-chat-toggle').click(); await page.getByText('已保存到文件夹的文件会保留').waitFor(); await shot('5-office-leaving.png'); await page.getByRole('button', { name: '结束并删除' }).click(); await page.waitForURL(url => !url.href.includes('temp-')); await page.waitForTimeout(400);
	assert.ok(docs().includes('临时稿.docx'), 'the file stays'); assert.deepEqual(onDisk('临时稿'), [], 'and nothing else names it');
	console.log('5 Word files: ok');
	assert.deepEqual(errors, []);
} catch (error) {
	if (shots) for (const window of app.windows()) await window.screenshot({ path: join(shots, 'failed.png'), timeout: 8000 }).catch(() => {});
	console.log('page errors', errors.slice(0, 5)); throw error;
} finally {
	await close();
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);
