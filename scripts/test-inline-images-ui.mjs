// 无头 UI 测试：AI 回复里的图片按原位置显示，不被集中到消息底部。
// 覆盖：文字—图片—文字—图片—文字混排（图片数据块、Markdown 图片），图片加载慢与加载失败，
// 打开历史会话。不调用模型。需在沙箱外运行（本地端口）。
import assert from 'node:assert/strict';
import { startHarness } from './lib/desktop-ui-harness.mjs';

// 4×3 的小 PNG（纯色），用作数据块图片。
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAFklEQVR4nGNk+M+ABJgYUAG6ACoAAgsBAsU2gQQAAAAASUVORK5CYII=';
const now = new Date().toISOString();
const text = (id, value) => ({ id, type: 'text', text: value, created_at: now, finished_at: now });
const image = (id, source, name) => ({ id, type: 'data', name, source, created_at: now });

const h = await startHarness('inline-images');
// core 必须在 startHarness 之后加载，否则会用到真实的 ~/.tora。
const { userMsg, assistantMsgShell } = await import('../packages/core/src/asapi/protocol.js');
try {
	const agent = await h.agent();
	const reply = assistantMsgShell('reply-images');
	reply.content = [
		text('t1', '第一段：先看这张示意图。'),
		image('i1', { type: 'base64', media_type: 'image/png', data: PNG }, 'diagram.png'),
		text('t2', '第二段：下面这张图加载得比较慢。'),
		image('i2', { type: 'url', media_type: 'image/png', url: 'https://img.fixture.invalid/slow.png' }, 'slow.png'),
		text('t3', '第三段：这张图地址失效，应显示占位。\n\n![markdown 图](https://img.fixture.invalid/md.png)\n\n第四段：Markdown 图片之后的文字。'),
		image('i3', { type: 'url', media_type: 'image/png', url: 'https://img.fixture.invalid/broken.png' }, 'broken.png'),
		text('t4', '最后一段：结语在所有图片之后。'),
	];
	reply.finished_at = now;
	reply.finished_reason = 'completed';
	const sessionId = await h.seedSession({ agentId: agent.id, name: '图片混排', display: [userMsg('给我看几张图'), reply] });

	for (const locale of ['zh', 'en']) {
		const { page, errors } = await h.openPage({ locale });
		const png = Buffer.from(PNG, 'base64');
		await page.route('https://img.fixture.invalid/slow.png', async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.fulfill({ status: 200, contentType: 'image/png', body: png }); });
		await page.route('https://img.fixture.invalid/md.png', route => route.fulfill({ status: 200, contentType: 'image/png', body: png }));
		await page.route('https://img.fixture.invalid/broken.png', route => route.fulfill({ status: 404, body: '' }));
		await page.goto(`${h.base}/chat/${agent.id}/${sessionId}`, { waitUntil: 'domcontentloaded' });
		const bubble = page.locator('[data-message-id="reply-images"]');
		await bubble.waitFor();

		// 慢图加载期间占位高度固定：记录气泡高度，加载完成后不应变化。
		await page.waitForFunction(() => document.querySelectorAll('[data-message-id="reply-images"] [data-inline-image]').length === 3);
		const figures = () => page.evaluate(() => [...document.querySelectorAll('[data-message-id="reply-images"] [data-inline-image]')].map(el => Math.round(el.getBoundingClientRect().height)));
		const figuresLoading = await figures();
		const states = await page.evaluate(() => [...document.querySelectorAll('[data-message-id="reply-images"] [data-inline-image]')].map(el => el.getAttribute('data-inline-image')));
		await page.waitForFunction(() => {
			const all = [...document.querySelectorAll('[data-message-id="reply-images"] [data-inline-image]')].map(el => el.getAttribute('data-inline-image'));
			return all.length === 3 && !all.includes('loading');
		}, null, { timeout: 10000 });
		const figuresLoaded = await figures();
		assert.deepEqual(figuresLoaded, figuresLoading, `图片框加载前后高度不应变化：${figuresLoading} → ${figuresLoaded}（加载中状态 ${states.join(',')}）`);

		// 顺序：按文档顺序列出文字段落与图片。
		const order = await bubble.evaluate(el => {
			const out = [];
			const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
			for (let node = walker.currentNode; node; node = walker.nextNode()) {
				if (node.matches('[data-inline-image]')) out.push('IMG:' + node.getAttribute('data-inline-image'));
				else if (node.matches('img') && !node.closest('[data-inline-image]')) out.push('MDIMG');
				else if (node.matches('p') && /第.段|最后一段/.test(node.textContent)) out.push(node.textContent.slice(0, 3));
			}
			return out;
		});
		assert.deepEqual(order, ['第一段', 'IMG:done', '第二段', 'IMG:done', '第三段', 'MDIMG', '第四段', 'IMG:error', '最后一'], `图片应留在原位：${order.join(' | ')}`);
		assert.equal(await bubble.locator('[data-slot="attachment"], [data-attachment]').count(), 0, 'AI 回复的图片不应再以附件卡片堆在底部');
		await h.shot(page, `inline-images-${locale}.png`, { fullPage: true });
		assert.deepEqual(errors, []);
		console.log(locale, order.join(' | '), `${figuresLoading}→${figuresLoaded}`);
		await page.close();
	}
	console.log('inline images UI: ok');
} finally {
	await h.close();
}
