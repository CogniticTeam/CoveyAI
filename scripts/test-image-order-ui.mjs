// 无头 UI 测试：图片按实际位置出现，不再一律排到最后。
//  1. 输入框里图片在文字上方：发出后气泡、历史记录、发给模型的内容都是图片在前、文字在后；
//  2. 旧记录（当年一律存成「文字、附件」）打开后也按输入框里的样子显示；
//  3. 明确写成「文字—图片—文字」的消息保持原顺序；
//  4. 任务过程里的工具截图留在它所在的那一步，后面的进度文字排在截图之后。
// 模型是本机的假接口，不调用真实模型。先构建前端再运行。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import { startHarness } from './lib/desktop-ui-harness.mjs';


function png(width, height, [r, g, b]) {
	const rows = [];
	for (let y = 0; y < height; y++) {
		const row = Buffer.alloc(1 + width * 3);
		for (let x = 0; x < width; x++) row.set([r, Math.round(g * (0.5 + y / height / 2)), Math.round(b * (0.5 + x / width / 2))], 1 + x * 3);
		rows.push(row);
	}
	const chunk = (type, data) => {
		const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
		return Buffer.concat([length, Buffer.from(type), data, crc]);
	};
	const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const blue = png(320, 200, [40, 130, 240]);
const orange = png(320, 200, [240, 140, 60]);

const requests = [];
const model = createServer((req, res) => {
	let raw = '';
	req.on('data', chunk => { raw += chunk; });
	req.on('end', () => {
		requests.push(JSON.parse(raw || '{}'));
		res.writeHead(200, { 'content-type': 'text/event-stream' });
		res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '图片已收到。' } }] })}\n\n`);
		res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
	});
});
await new Promise((resolve, reject) => { model.on('error', reject); model.listen(0, '127.0.0.1', resolve); });

const now = new Date().toISOString();
const text = (id, value) => ({ id, type: 'text', text: value, created_at: now, finished_at: now });
const data = (id, buffer) => ({ id, type: 'data', name: 'image', source: { type: 'base64', media_type: 'image/png', data: buffer.toString('base64') }, created_at: now });
const step = (id, name, input, output) => [
	{ id, type: 'tool_call', name, input: JSON.stringify(input), state: 'finished', created_at: now, finished_at: now },
	{ id, type: 'tool_result', name, output, state: 'success', metadata: {}, created_at: now, finished_at: now },
];
const finished = (id, content) => Object.assign(assistantMsgShell(id), { content, finished_at: now, finished_reason: 'completed' });

// 按画面从上到下列出文字和图片。
const visualOrder = (locator, words) => locator.evaluate((el, words) => {
	const out = [];
	for (const node of el.querySelectorAll('p, img')) {
		const box = node.getBoundingClientRect();
		if (!box.height) continue;
		if (node.tagName === 'IMG') { out.push([box.top, 'IMG']); continue; }
		const word = words.find(item => node.textContent.includes(item));
		if (word) out.push([box.top, word]);
	}
	return out.sort((a, b) => a[0] - b[0]).map(item => item[1]);
}, words);

const h = await startHarness('image-order');
// core 必须在 startHarness 之后加载，否则会用到真实的 ~/.tora。
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
// 先收集再断言：修复前的版本也能跑完全部场景并截图对比。
const failures = [];
const check = (name, actual, expected) => {
	console.log(name, actual.join(' | '));
	if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}：${actual.join(' | ')}，应为 ${expected.join(' | ')}`);
};
try {
	// 界面登录后会用云端列表覆盖本机模型列表，所以假模型由（被拦截的）云端接口给出。
	const models = [{ id: 'order-vision', provider: 'custom', label: 'Order', model: 'order-vision', baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'test', enabled: true, vision: true }];
	const agent = await h.agent();
	const config = { chat_model_config: { type: 'openai_compatible', credential_id: 'cocode-models', model: 'order-vision', parameters: {} } };

	const legacy = userMsg('旧消息：这张图是什么？');
	legacy.content = [legacy.content[0], data('old-1', blue)];
	const mixed = userMsg('');
	mixed.metadata = { content_order: 'input' };
	mixed.content = [text('m1', '改动之前是这样'), data('m2', blue), text('m3', '改动之后是这样'), data('m4', orange)];
	const reply = finished('order-task', [
		text('p1', '第一步：先打开页面。'),
		...step('c0', 'Bash', { command: 'open page' }, [text('r0', 'ok')]),
		...step('c1', 'BrowserScreenshot', {}, [text('r1', '页面截图'), data('s1', blue)]),
		text('p2', '第二步：页面正常，接着提交表单。'),
		...step('c2', 'BrowserScreenshot', {}, [text('r2', '页面截图'), data('s2', orange)]),
		text('p3', '第三步：表单已提交，最后检查日志。'),
		...step('c3', 'Bash', { command: 'tail log' }, [text('r3', 'ok')]),
		text('end', '结语：流程正常。'),
	]);

	for (const theme of ['light', 'dark']) {
		const sentId = await h.seedSession({ agentId: agent.id, name: `发送图片 ${theme}`, config });
		const historyId = await h.seedSession({ agentId: agent.id, name: `图片顺序 ${theme}`, config, display: [legacy, finished('old-reply', [text('o1', '旧回复')]), mixed, reply] });
		const { page, errors } = await h.openPage({ theme, viewport: { width: 1200, height: 860 } });
		await page.route('https://api.cogniticteam.com/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ models }) }));
		await page.goto(`${h.base}/chat/${agent.id}/${sentId}`, { waitUntil: 'domcontentloaded' });

		// 1. 真实发送。
		await page.waitForFunction(() => document.querySelector('#tour-chat-input input[type="file"]')?.accept.includes('image/*'));
		await page.waitForFunction(() => document.querySelector('#tour-llm-select')?.textContent?.includes('order-vision'));
		await page.locator('#tour-chat-input input[type="file"]').setInputFiles([
			{ name: 'a.png', mimeType: 'image/png', buffer: blue },
			{ name: 'b.png', mimeType: 'image/png', buffer: orange },
		]);
		await page.waitForFunction(() => document.querySelectorAll('#tour-chat-input [data-kind="image"][data-state="done"]').length === 2);
		await page.locator('#tour-chat-input textarea').fill('这两张图有什么区别？');
		await page.locator('#tour-chat-input').getByRole('button', { name: '发送' }).and(page.locator(':enabled')).waitFor();
		await h.shot(page, `composer-${theme}.png`);
		await page.locator('#tour-chat-input textarea').press('Enter');
		const sent = page.locator('[data-role="user"]').filter({ hasText: '这两张图有什么区别？' });
		await sent.locator('p').waitFor(); // Markdown 组件首次使用时才加载
		check(`${theme} 刚发送`, await visualOrder(sent, ['区别']), ['IMG', 'IMG', '区别']);
		await page.getByText('图片已收到。').first().waitFor();
		const body = requests.findLast(item => JSON.stringify(item.messages ?? '').includes('image_url'));
		const user = body.messages.findLast(message => Array.isArray(message.content));
		const wire = user.content.map(part => part.type === 'image_url' ? 'IMG' : part.text.includes('区别') ? '区别' : 'context');
		check(`${theme} 发给模型`, wire.filter(item => item !== 'context'), ['IMG', 'IMG', '区别']);
		const images = user.content.filter(part => part.type === 'image_url').map(part => part.image_url.url.split(',')[1]);
		assert.deepEqual(images, [blue.toString('base64'), orange.toString('base64')], '多张图片保持选择时的先后');
		await page.waitForTimeout(1000);
		await page.reload({ waitUntil: 'domcontentloaded' });
		await sent.waitFor();
		await page.waitForTimeout(500);
		check(`${theme} 重新打开`, await visualOrder(sent, ['区别']), ['IMG', 'IMG', '区别']);
		await h.shot(page, `sent-${theme}.png`);

		// 2–4. 历史记录。
		await page.goto(`${h.base}/chat/${agent.id}/${historyId}`, { waitUntil: 'domcontentloaded' });
		const old = page.locator('[data-role="user"]').filter({ hasText: '旧消息' });
		await old.waitFor();
		check(`${theme} 旧消息`, await visualOrder(old, ['旧消息']), ['IMG', '旧消息']);
		check(`${theme} 图文混排`, await visualOrder(page.locator('[data-role="user"]').filter({ hasText: '改动之前' }), ['之前', '之后']), ['之前', 'IMG', '之后', 'IMG']);
		const task = page.locator('[data-message-id="order-task"]');
		await task.locator('[data-task-process] > button').click();
		await task.getByText('第三步').waitFor();
		await page.waitForTimeout(400);
		check(`${theme} 任务过程`, await visualOrder(task, ['第一步', '第二步', '第三步', '结语']), ['第一步', 'IMG', '第二步', 'IMG', '第三步', '结语']);
		// 没有图片的步骤仍并进同一行汇总，不会每一步都拆出一行。
		check(`${theme} 工具分组`, await task.locator('[data-tool-call-group]').evaluateAll(all => all.map(el => el.dataset.toolCount)), ['2', '1', '1']);
		await page.setViewportSize({ width: 1200, height: 1500 });
		await page.waitForTimeout(400);
		await h.shot(page, `history-${theme}.png`);
		assert.deepEqual(errors, []);
		await page.close();
	}
	assert.deepEqual(failures, []);
	console.log('image order UI: ok');
} finally {
	await h.close();
	model.closeAllConnections();
	model.close();
}
